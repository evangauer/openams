import {
  carrierIndex,
  changeFiles,
  changeLimit,
  findCarrier,
  isTerm,
  pairedHeader,
  pairedTermHeader,
  parseChanges,
  policyNumberKey,
  readyToRecord,
  recordingPlan,
  recordingSource,
  type AmsRecord,
  type ChangeFact,
  type ChangeKind,
  type ChangeResult,
} from "@openams/contracts";
import type { Al3Preview } from "@openams/contracts/al3-preview";
import type { AmsCommand, Book } from "./model";
export type Batch = AmsRecord<"carrierchanges">;
export type SourceRow = Al3Preview["rows"][number];
export const states = {
  matched: "Matched",
  exception: "Needs review",
  scheduled: "Scheduled",
  held: "On hold",
  duplicate: "Duplicate",
  dismissed: "Closed",
  stale: "Recheck",
};
export const changePath = (sha256?: string) =>
  "documents/changes" + (sha256 ? "/" + sha256 : "");
export function changeRows(book: Book, batches: Batch[], historical = false) {
  const terms = new Map(
    ((book.policies || []) as AmsRecord<"policies">[]).map((p) => [p.id, p]),
  );
  const schedules = new Map(
    ((book.policychanges || []) as AmsRecord<"policychanges">[]).map((p) => [
      p.id,
      p,
    ]),
  );
  const accounts = new Map(
    [
      ...(book.archivedAccounts || []),
      ...((book.accounts || []) as AmsRecord<"accounts">[]),
    ].map((p) => [p.id, p]),
  );
  // Terms that follow another, to notice a renewal saved since the last check.
  const followers = new Map<string, AmsRecord<"policies">[]>();
  for (const p of terms.values()) {
    const prior = !p.archivedAt && p.data?.previousPolicyId;
    if (prior) followers.set(prior, [...(followers.get(prior) || []), p]);
  }
  // A policy added since the check under a number the file reported as new.
  const numbers = new Set(
    [...terms.values()]
      .filter((p) => !p.archivedAt)
      .map((p) => policyNumberKey(p.data?.number ?? "")),
  );
  const renewed = (row: ChangeResult) => {
    if (row.fact.kind !== "renewal" || !row.policyId) return false;
    const known = row.recorded?.termId;
    return (followers.get(row.policyId) || []).some(
      (p) =>
        p.id !== known ||
        (p.data.status === "draft") !== (row.recorded?.status === "draft"),
    );
  };
  return batches.flatMap((batch) =>
    batch.data.rows.map((row, index) => {
      const term = row.policyId ? terms.get(row.policyId) : undefined;
      const id = row.recorded?.scheduleId;
      const schedule = id ? schedules.get(id) : undefined;
      const account = row.accountId ? accounts.get(row.accountId) : undefined;
      const primary = account?.data.consolidation
        ? accounts.get(account.data.consolidation.targetId)
        : account;
      const stale =
        !historical &&
        (row.policyId
          ? !primary ||
            !!primary.archivedAt ||
            !term ||
            !!term.archivedAt ||
            // A change found on its policy stays found, whatever happens to it later.
            (row.status !== "matched" &&
              (term.version !== row.policyVersion ||
                renewed(row) ||
                (!!id && schedule?.data.status !== row.recorded?.status)))
          : !!row.creatable && numbers.has(policyNumberKey(row.fact.number)));
      const state =
        stale && row.status !== "held" && row.status !== "dismissed"
          ? ("stale" as const)
          : row.status;
      const due = row.review?.followUpOn;
      return {
        key: batch.id + "-" + index,
        batch,
        index,
        row,
        term,
        schedule,
        account: primary,
        state,
        stale,
        due,
      };
    }),
  );
}
export type Entry = ReturnType<typeof changeRows>[number];
export const attention = (entry: Entry) =>
  !["dismissed", "matched"].includes(entry.state);
/** Changes that decide whether coverage is in force come first. */
export const inForce = (fact: { kind: string }) =>
  fact.kind === "cancellation" || fact.kind === "reinstatement";
export function prioritize(a: Entry, b: Entry) {
  return (
    Number(attention(b)) - Number(attention(a)) ||
    (a.due || "9999").localeCompare(b.due || "9999") ||
    Number(inForce(b.row.fact)) - Number(inForce(a.row.fact)) ||
    b.batch.updatedAt.localeCompare(a.batch.updatedAt) ||
    a.index - b.index
  );
}
export function summary(row: ChangeResult) {
  if (row.status === "held" && !row.issues.length)
    return "Fields match. Resolve the hold after review.";
  if (row.status === "dismissed") return "Closed with a reason";
  if (row.recordable && row.status === "exception")
    return row.fact.kind === "new_business"
      ? "The policy is a draft that agrees with the file. Review and record issuance."
      : "Not on the policy yet. Review and record it.";
  if (row.issues.length) return row.issues[0];
  return inForce(row.fact)
    ? "Date and reference match"
    : isTerm(row.fact.kind)
      ? "Number, dates and term premium match"
      : "Date, reference and premium change match";
}
/** The amount a row is about: a renewal's term premium, otherwise the change. */
export const amount = (fact: ChangeFact) =>
  isTerm(fact.kind) ? (fact.premium ?? null) : fact.delta;

/**
 * What recording a row would do to its policy. Null unless the latest check
 * found the policy, found nothing recorded for the change, and the policy has
 * not changed since.
 */
export function recordPlan(entry: Entry, day: string) {
  const plan = entry.stale ? null : recordingPlan(entry.row, entry.term);
  return (
    plan && {
      ...plan,
      // A future endorsement is saved as scheduled, as it is by hand.
      scheduled:
        plan.kind === "endorsement" && entry.row.fact.effectiveDate > day,
    }
  );
}
export type RecordPlan = NonNullable<ReturnType<typeof recordPlan>>;
/** The note saved with a change unless the reviewer writes another. */
export const defaultNote = ({ batch, row, index }: Entry) =>
  recordingSource(batch.data.name, row, index) +
  // The history of a cancelled policy says why. The file doesn't.
  (row.fact.kind === "cancellation" ? ". The file gives no reason." : "");

export const kindOrder: ChangeKind[] = [
  "cancellation",
  "reinstatement",
  "renewal",
  "new_business",
  "endorsement",
];
export const kindNames: Record<ChangeKind, string> = {
  cancellation: "Cancellations",
  reinstatement: "Reinstatements",
  renewal: "Renewals",
  new_business: "New business",
  endorsement: "Endorsements",
};
export type Ready = { entry: Entry; plan: RecordPlan; steep: boolean };
/**
 * Changes that only wait to be recorded, by type. One with a remark, such as a
 * reinstatement premium its record has no place for, is left out and reviewed by itself.
 * Large premium increases come first in their type.
 */
export function readyGroups(entries: Entry[], day: string, thresholdBps: number) {
  const groups = new Map<ChangeKind, Ready[]>();
  for (const entry of entries) {
    if (!readyToRecord(entry.row)) continue;
    const plan = recordPlan(entry, day);
    if (!plan) continue;
    const steep =
      plan.to > plan.from &&
      (plan.to - plan.from) * 10_000 >= plan.from * thresholdBps;
    groups.set(plan.kind, [...(groups.get(plan.kind) ?? []), { entry, plan, steep }]);
  }
  return kindOrder.flatMap((kind) => {
    const rows = groups.get(kind);
    return rows
      ? [
          {
            kind,
            rows: rows.sort(
              (a, b) =>
                Number(b.steep) - Number(a.steep) ||
                (b.steep ? b.plan.to - b.plan.from - (a.plan.to - a.plan.from) : 0) ||
                a.entry.row.fact.number.localeCompare(b.entry.row.fact.number),
            ),
          },
        ]
      : [];
  });
}
/** How many changes only wait to be recorded. */
export const readyCount = (entries: Entry[], day: string) =>
  readyGroups(entries, day, Infinity).reduce((sum, { rows }) => sum + rows.length, 0);
/** The chosen rows by file, oldest file first, as they are sent. */
export function recordingRequests(chosen: Entry[]) {
  const files = new Map<string, { batch: Batch; rows: { index: number; note: string }[] }>();
  for (const entry of chosen) {
    const file = files.get(entry.batch.id) ?? { batch: entry.batch, rows: [] };
    file.rows.push({ index: entry.index, note: defaultNote(entry) });
    files.set(entry.batch.id, file);
  }
  return [...files.values()].sort(
    (a, b) =>
      a.batch.createdAt.localeCompare(b.batch.createdAt) ||
      a.batch.data.name.localeCompare(b.batch.data.name, "en", { numeric: true }),
  );
}
/** Files with a change whose policy moved on since the check. Oldest first. */
export const outdated = (entries: Entry[]) =>
  [
    ...new Map(
      entries
        .filter((entry) => entry.state === "stale")
        .map(({ batch }) => [batch.id, batch]),
    ).values(),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

/** The agency's own commission rate with a carrier, or null when none is set. */
export function directoryRate(
  book: Book,
  carrier: string,
  kind: "newCommissionBps" | "renewalCommissionBps",
) {
  const entry = findCarrier(
    carrierIndex((book.carriers || []) as AmsRecord<"carriers">[]),
    carrier,
  );
  return entry?.data[kind] ?? null;
}
/**
 * True when the check found no policy under a new-business number and none has
 * appeared since, so a reviewer may add it to an account they choose.
 */
export const canCreate = (entry: Entry) =>
  !!entry.row.creatable && entry.row.status === "exception" && !entry.stale;
/** The policy a person would otherwise type from the declarations page. */
export function addCommand(
  fact: ChangeFact,
  accountId: string,
  id: string,
  note: string,
  /** What the file doesn't carry, as the reviewer entered it. */
  terms: { commissionBps?: number; producerId?: string | null } = {},
): AmsCommand {
  return {
    id,
    kind: "policies",
    action: "policy.add",
    data: {
      accountId,
      number: fact.number,
      carrier: fact.carrier,
      line: fact.line,
      effectiveDate: fact.effectiveDate,
      expirationDate: fact.expirationDate,
      premiumCents: fact.premium,
      sourceReference: fact.reference,
      ...terms,
    },
    reason: note,
  };
}

const encode = (fields: string[]) =>
  fields
    .map((value) =>
      /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value,
    )
    .join(",");
function companion(hash: string, row: SourceRow, fields: string[]) {
  if (!row.number) throw new Error("Select a supported transaction.");
  return encode([
    row.number,
    ...fields,
    hash,
    String(row.message),
    String(row.transaction),
  ]);
}
// The template contains no guessed transaction types, dates, names or prices.
export function pairedTemplate(hash: string, rows: SourceRow[]) {
  const supported = rows.filter((r) => r.number);
  if (!supported.length || supported.length > changeLimit)
    throw new Error(
      `Select one transaction or prepare files of up to ${changeLimit} rows.`,
    );
  return (
    [
      pairedTermHeader,
      ...supported.map((row) =>
        companion(hash, row, Array<string>(9).fill("")),
      ),
    ].join("\r\n") + "\r\n"
  );
}
export function entryCsv(hash: string, row: SourceRow, form: FormData) {
  const get = (name: string) => String(form.get(name) || "").trim();
  const renewal = isTerm(get("kind"));
  const fields = [
    "carrier",
    "line",
    "kind",
    "date",
    "reference",
    // A renewal carries its full premium, never a premium change.
    ...(renewal ? ["", "end", "premium", "prior"] : ["amount"]),
  ].map((name) => (name ? get(name) : ""));
  if (
    [fields[0], fields[1], fields[4], fields[8] ?? ""].some((s) =>
      /^[+=@-]/.test(s),
    )
  )
    throw new Error(
      "Use plain text for the carrier, line, reference and prior number.",
    );
  const csv =
    [renewal ? pairedTermHeader : pairedHeader, companion(hash, row, fields)].join(
      "\r\n",
    ) + "\r\n";
  parseChanges(csv);
  return csv;
}

/** The change files to save from a layout reading. */
export const readingFiles = changeFiles;
/** What reading a download on arrival produced. */
export type Arrival = {
  at: string;
  layout: string;
  changes: number;
  unread: number;
  files: string[];
  /** How many of those files are checked against the policies by now. */
  checked?: number;
  /** A change file too long for one check, saved as shorter ones. */
  split?: boolean;
  problem?: string;
};
const count = (n: number, one: string) => `${n} ${n === 1 ? one : one + "s"}`;
/** One line for the file list. It never says a policy changed. */
export function arrivalSummary(reading: Arrival) {
  if (reading.problem) return "Not read on arrival · " + reading.problem;
  if (!reading.changes && !reading.unread)
    return "Read on arrival · No transactions found";
  const unread = reading.unread
    ? `${count(reading.unread, "transaction")} not read. Check ${reading.unread === 1 ? "it" : "them"} on the original`
    : "";
  // Checked means compared with the policies, not recorded on them.
  const checked =
    !!reading.files.length && reading.checked === reading.files.length;
  if (reading.split)
    return (
      `${count(reading.changes, "change")} split into ${count(reading.files.length, "file")} and ` +
      (checked ? "checked against the policies" : "waiting to be checked")
    );
  return reading.changes
    ? `${count(reading.changes, "change")} read on arrival and ` +
        (checked ? "checked against the policies" : "waiting to be checked") +
        (unread && " · " + unread)
    : "Read on arrival · " + unread;
}
/** One line saying what a transaction's change is. */
export function readingLabel(fact: ChangeFact) {
  return fact.kind === "renewal"
    ? `Renewal to ${fact.expirationDate}`
    : fact.kind === "new_business"
      ? `New policy to ${fact.expirationDate}`
    : fact.kind === "cancellation"
      ? "Cancellation"
      : fact.kind === "reinstatement"
        ? "Reinstatement"
        : "Endorsement";
}
