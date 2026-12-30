import { recordTitle, type AmsKind, type AmsRecord } from "./model";

/** Work that is due: what is next comes first, and what is finished comes last. */
const DUE: ReadonlySet<AmsKind> = new Set([
  "tasks",
  "renewals",
  "services",
  "claims",
  "opportunities",
  "policies",
  "policychanges",
]);
const NAMED: ReadonlySet<AmsKind> = new Set([
  "accounts",
  "contacts",
  "carriers",
  "exposures",
  "certificateholders",
  "certificatetemplates",
]);
const FINISHED = new Set([
  "done",
  "completed",
  "renewed",
  "partial",
  "won",
  "lost",
  "expired",
  "cancelled",
  "nonrenewed",
  "voided",
  "applied",
  "withdrawn",
  "closed",
  "archived",
]);
const names = new Intl.Collator("en-US", { numeric: true });

/** The day open work is due: a task, a service request, or a claim's next follow-up. */
export function workDue(record: AmsRecord): string | null {
  const d = record.data as Record<string, unknown>;
  const [day, finished] =
    record.kind === "tasks"
      ? [d.dueDate, "done"]
      : record.kind === "services"
        ? [d.dueDate, "completed"]
        : record.kind === "claims"
          ? [d.followUpDate, "closed"]
          : [];
  return day && !record.archivedAt && d.status !== finished ? String(day) : null;
}

/** The date a list shows for a record. */
export function listDate(record: AmsRecord): string {
  const d = record.data as Record<string, unknown>;
  return String(
    workDue(record) ||
      d.dueDate ||
      d.expirationDate ||
      d.dateOfLoss ||
      d.requestedDate ||
      d.transactionDate ||
      d.statementDate ||
      d.date ||
      (record.kind === "notes"
        ? d.occurredAt
        : record.kind === "correspondence"
          ? d.messageAt || record.createdAt
          : record.kind === "documents"
            ? record.createdAt
            : record.updatedAt),
  );
}

/**
 * The order a list opens in: names from A to Z, work by its date, and anything else
 * newest first. Records of one kind only.
 */
export function inListOrder(
  records: AmsRecord[],
  statusOf: (record: AmsRecord) => string,
): AmsRecord[] {
  const kind = records[0]?.kind;
  if (!kind) return records;
  const rows = records.map((record) => ({
    record,
    title: recordTitle(record),
    date: listDate(record),
    finished: DUE.has(kind) && FINISHED.has(statusOf(record)),
  }));
  const byTitle = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    names.compare(a.title, b.title);
  const byDate = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
  return rows
    .sort((a, b) =>
      NAMED.has(kind)
        ? byTitle(a, b)
        : Number(a.finished) - Number(b.finished) ||
          (DUE.has(kind) && !a.finished ? byDate(a, b) : byDate(b, a)) ||
          byTitle(a, b),
    )
    .map(({ record }) => record);
}
