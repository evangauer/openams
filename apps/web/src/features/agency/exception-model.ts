import {
  canHandleCarrierWork,
  readyToRecord,
  type AmsMember,
  type AmsRecord,
  type CarrierWork,
} from "@openams/contracts";
import {
  attention,
  changePath,
  changeRows,
  inForce,
  summary,
  type Batch,
} from "./carrier-change-model";
import { downloadIndex, downloadPath } from "./download-model";
import { dateLabel, human, type Book } from "./model";

export type WorkRecord = AmsRecord<"carrierwork">;
export const exceptionPath = "documents/exceptions";
export const routes: Record<CarrierWork["route"], string> = {
  service: "Account service owner",
  producer: "Producer",
  default: "Agency default",
  reviewer: "Reviewing manager",
  manager: "Available manager",
  manual: "Manager assignment",
  unassigned: "No eligible owner",
};
export const categories: Record<CarrierWork["category"], string> = {
  endorsement: "Endorsement",
  cancellation: "Cancellation",
  new_business: "New business",
  renewal: "Renewal",
  reinstatement: "Reinstatement",
};
export function dueLabel(due: string, day: string) {
  if (due === day) return "Due today";
  if (due > day) return dateLabel(due);
  const days = (Date.parse(day) - Date.parse(due)) / 86400000;
  return days + " " + (days === 1 ? "day" : "days") + " overdue";
}
type Source = {
  key: string;
  number: string;
  account: string;
  carrier: string;
  category: CarrierWork["category"];
  issue: string;
  reference: string;
  path: string;
  stale: boolean;
  held: boolean;
  due?: string;
  open: boolean;
  /** Only waits to be recorded with the others, so it is nobody's exception. */
  ready?: boolean;
  download?: {
    opportunityId: string;
    proposal: number;
    reported: number | null;
  };
};

function caseRow(
  source: Source,
  work: WorkRecord | undefined,
  members: Map<string, AmsMember>,
  day: string,
) {
  // A policy edit can invalidate a previously exact match. Surface a recheck
  // without treating the last closed assignment as newly assigned.
  if (source.open && work?.data.status === "closed") work = undefined;
  const data = work?.data;
  const closed = data?.status === "closed";
  const assigned = data?.ownerId ? members.get(data.ownerId) : undefined;
  const owner =
    assigned && data && canHandleCarrierWork(assigned, data)
      ? assigned
      : undefined;
  const needsOwner = !closed && !owner;
  const due = data?.dueDate || source.due;
  const overdue = !closed && !!due && due < day;
  const escalation =
    !closed &&
    (overdue || needsOwner || source.stale || data?.status === "review");
  const status = closed
    ? human(data.outcome || "closed")
    : source.stale
      ? "Recheck required"
      : !data
        ? "Recheck required"
        : !owner
          ? "Needs owner"
          : data.response?.type === "help"
            ? "Help requested"
            : data.status === "review"
              ? "Ready for review"
              : data.status === "working"
                ? "In progress"
                : source.held
                  ? "On hold"
                  : "Assigned";
  return {
    ...source,
    work,
    owner,
    needsOwner,
    due,
    closed,
    overdue,
    escalation,
    status,
  };
}
export type ExceptionRow = ReturnType<typeof caseRow>;

export function exceptionRows(
  book: Book,
  team: AmsMember[],
  day: string,
): ExceptionRow[] {
  const members = new Map(team.map((m) => [m.id, m]));
  const cases = new Map(
    ((book.carrierwork || []) as WorkRecord[]).map((w) => [
      w.data.sourceId + "/" + w.data.row,
      w,
    ]),
  );
  const result: ExceptionRow[] = [];
  function include(source: Source) {
    const work = cases.get(source.key);
    cases.delete(source.key);
    if (!work && !source.open) return;
    if (source.ready && (!work || work.data.status === "closed")) return;
    result.push(caseRow(source, work, members, day));
  }
  for (const entry of changeRows(
    book,
    (book.carrierchanges || []) as Batch[],
  )) {
    const { batch, index, row, account } = entry;
    const { fact } = row;
    const open = attention(entry);
    include({
      key: batch.id + "/" + index,
      category: fact.kind,
      number: fact.number,
      account: account?.data.name || "No unique account",
      carrier: fact.carrier,
      issue:
        entry.stale && open
          ? "Policy records changed. Recheck this file."
          : summary(row),
      reference: fact.reference,
      path: changePath(batch.data.sha256) + "/" + (index + 1),
      stale: entry.stale && open,
      held: row.status === "held",
      due: entry.due || undefined,
      open,
      ready: readyToRecord(row),
    });
  }
  for (const row of downloadIndex(book).rows) {
    const { review, deal, account, policy, state } = row;
    if (!review) continue;
    include({
      key: review.id + "/0",
      category: review.data.kind,
      number: review.data.number,
      account: account.data.name,
      carrier: policy?.data.carrier || row.binding.carrier,
      issue:
        state === "stale"
          ? "The term or applicant changed after clearance."
          : state === "held"
            ? review.data.differences.length
              ? "Check " + review.data.differences.join(", ")
              : "Issuance is on hold."
            : "Issuance review cleared.",
      reference: deal.data.title,
      path: downloadPath(deal.id),
      download: {
        opportunityId: review.data.opportunityId,
        proposal: row.binding.premiumCents,
        reported: review.data.facts.premiumCents,
      },
      held: state === "held",
      stale: state === "stale",
      due: review.data.followUpOn || undefined,
      open: state === "held" || state === "stale",
    });
  }
  // Released reviews are no longer linked to a proposal. Keep a way to
  // inspect their ownership history, and never silently drop orphaned work.
  const reviews = new Map(
    ((book.downloadreviews || []) as AmsRecord<"downloadreviews">[]).map(
      (r) => [r.id, r],
    ),
  );
  for (const [key, work] of cases) {
    const source = reviews.get(work.data.sourceId);
    const closed = work.data.status === "closed";
    result.push(
      caseRow(
        {
          key,
          number: source?.data.number || "Review unavailable",
          account: "Unlinked review",
          carrier: source?.data.facts.carrier || "",
          reference: "",
          category: work.data.category,
          issue: closed
            ? "Review closed. See assignment history."
            : "Check the original review and refresh agency records.",
          path: downloadPath(),
          held: false,
          stale: !closed,
          open: !closed,
        },
        work,
        members,
        day,
      ),
    );
  }
  return result.sort(
    (a, b) =>
      Number(a.closed) - Number(b.closed) ||
      (a.closed
        ? (b.work?.updatedAt || "").localeCompare(a.work?.updatedAt || "")
        : 0) ||
      Number(b.overdue) - Number(a.overdue) ||
      Number(b.escalation) - Number(a.escalation) ||
      (a.due || "").localeCompare(b.due || "") ||
      Number(inForce({ kind: b.category })) -
        Number(inForce({ kind: a.category })) ||
      a.key.localeCompare(b.key),
  );
}

export function exceptionGroups(
  rows: ExceptionRow[],
  day: string,
  userId: string,
) {
  const open = rows.filter((r) => !r.closed);
  return {
    open,
    overdue: open.filter((r) => r.overdue),
    today: open.filter((r) => r.due === day),
    escalated: open.filter((r) => r.escalation),
    mine: open.filter((r) => r.owner?.id === userId),
    closed: rows.filter((r) => r.closed),
  };
}
