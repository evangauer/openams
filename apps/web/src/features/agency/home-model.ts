import { planPath, sheetWork } from "./renewal-steps";
import { isRenewalClosed } from "@openams/contracts";
import { claimLabel, human, recordTitle, type AmsRecord, type Book } from "./model";
import { dashboardRows, sheetPath } from "./renewal-dashboard-model";
import { marketingPath, renewalCases } from "./renewal-model";

export type HomeWork = {
  /** One record can hold several rows, such as each market on a renewal sheet. */
  key: string;
  record: AmsRecord;
  type: "Task" | "Renewal" | "Service" | "Claim";
  title: string;
  /** What is happening now: the waiting reason or the next step. */
  detail: string;
  due: string;
  ownerId: string | null;
  status: string;
  waiting: boolean;
  /** Where a renewal opens, and which page that is. */
  path?: string;
  opens?: "sheet" | "review";
};

/**
 * Open work for My day. A renewal opens the sheet the Renewals list opens. While
 * a premium review or a download issue is outstanding it opens the review instead,
 * where that work is finished. The review's follow-up task shares its row.
 */
export function homeWork(
  book: Book,
  day: string,
  carrier?: Parameters<typeof renewalCases>[1],
): HomeWork[] {
  const cases = new Map(
    renewalCases(book, carrier).map((c) => [c.record.id, c]),
  );
  // A case can cover several dates. The first one in the list wins.
  const sheets = new Map<string, string>();
  for (const row of dashboardRows(book, day))
    for (const { record } of row.cases)
      if (!sheets.has(record.id))
        sheets.set(record.id, `${sheetPath(row)}?step=${record.id}`);
  const covered = new Set<string>();
  const items: HomeWork[] = [];
  for (const record of (book.renewals || []) as AmsRecord<"renewals">[]) {
    const d = record.data;
    if (record.archivedAt || isRenewalClosed(d.stage)) continue;
    const review = d.premiumReview;
    if (review) covered.add(review.taskId);
    const waitingOn = (d.waitingOn || "").trim();
    const waiting =
      review?.status === "waiting" || d.stage === "waiting" || !!waitingOn;
    const found = cases.get(record.id);
    const issue = found?.attention ?? found?.download;
    const planned = d.followUpDate || d.expirationDate || "";
    // Loss runs due before the next step are the next thing to do.
    const sooner =
      found?.request && found.request.due < planned ? found.request : undefined;
    const step = sooner?.label ?? d.nextAction;
    const sheet =
      issue || (review && review.status !== "reviewed")
        ? undefined
        : sheets.get(record.id);
    items.push({
      key: "renewals/" + record.id,
      record,
      type: "Renewal",
      title: d.title,
      detail: waiting
        ? ["Waiting", waitingOn, step !== waitingOn && step]
            .filter(Boolean)
            .join(" · ")
        : step || "Add a next action",
      due: sooner?.due ?? planned,
      ownerId: d.ownerId ?? null,
      status: waiting
        ? "waiting"
        : review && review.status !== "reviewed"
          ? review.status
          : d.stage || "review",
      waiting,
      ...(found && {
        path: sheet ?? marketingPath(record.id, issue?.id),
        opens: sheet ? "sheet" : "review",
      }),
    });
  }
  for (const work of sheetWork(book, day))
    items.push({
      ...work,
      key: "renewalsheets/" + work.key,
      type: "Renewal",
      waiting: false,
      status: "open",
      path: planPath(book, work.record),
      opens: "sheet",
    });
  for (const record of (book.tasks || []) as AmsRecord<"tasks">[]) {
    const d = record.data;
    if (record.archivedAt || d.status === "done" || covered.has(record.id))
      continue;
    items.push({
      key: "tasks/" + record.id,
      record,
      type: "Task",
      title: recordTitle(record),
      detail: "",
      due: d.dueDate || "",
      ownerId: d.ownerId ?? null,
      status: d.status || "open",
      waiting: d.status === "waiting",
    });
  }
  for (const record of (book.services || []) as AmsRecord<"services">[]) {
    const d = record.data;
    if (record.archivedAt || d.status === "completed") continue;
    items.push({
      key: "services/" + record.id,
      record,
      type: "Service",
      title: recordTitle(record),
      detail: "",
      due: d.dueDate || "",
      ownerId: d.ownerId ?? null,
      status: d.status || "open",
      waiting: d.status === "waiting",
    });
  }
  for (const record of (book.claims || []) as AmsRecord<"claims">[]) {
    const d = record.data;
    if (record.archivedAt || d.status === "closed") continue;
    items.push({
      key: "claims/" + record.id,
      record,
      type: "Claim",
      title: recordTitle(record),
      detail: claimLabel(record),
      due: d.followUpDate || "",
      ownerId: d.ownerId ?? null,
      status: d.status,
      waiting: false,
    });
  }
  return items.sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999"));
}

/** One status word per row. "Needs you" is only for the signed-in owner. */
export function homeStatus(
  item: Pick<HomeWork, "waiting" | "due" | "ownerId" | "status">,
  me: string,
  day: string,
  soon: boolean,
): { label: string; tone?: "off" | "you" | "late" } {
  if (item.waiting) return { label: "Waiting", tone: "off" };
  if (item.due && item.due < day) return { label: "Overdue", tone: "late" };
  if (item.ownerId === me && soon) return { label: "Needs you", tone: "you" };
  return { label: soon ? "Due soon" : human(item.status) };
}
