import {
  changeLimit,
  pairedHeader,
  parseChanges,
  type AmsRecord,
  type ChangeResult,
} from "@openams/contracts";
import type { Al3Preview } from "@openams/contracts/al3-preview";
import type { Book } from "./model";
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
        !!row.policyId &&
        (!primary ||
          !!primary.archivedAt ||
          !term ||
          !!term.archivedAt ||
          term.version !== row.policyVersion ||
          (!!id && schedule?.data.status !== row.recorded?.status));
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
export function prioritize(a: Entry, b: Entry) {
  return (
    Number(attention(b)) - Number(attention(a)) ||
    (a.due || "9999").localeCompare(b.due || "9999") ||
    Number(b.row.fact.kind === "cancellation") -
      Number(a.row.fact.kind === "cancellation") ||
    b.batch.updatedAt.localeCompare(a.batch.updatedAt) ||
    a.index - b.index
  );
}
export function summary(row: ChangeResult) {
  if (row.status === "held" && !row.issues.length)
    return "Fields match. Resolve the hold after review.";
  if (row.status === "dismissed") return "Closed with a reason";
  if (row.issues.length) return row.issues[0];
  return row.fact.kind === "cancellation"
    ? "Date and reference match"
    : "Date, reference and premium change match";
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
      pairedHeader,
      ...supported.map((row) =>
        companion(hash, row, Array<string>(6).fill("")),
      ),
    ].join("\r\n") + "\r\n"
  );
}
export function entryCsv(hash: string, row: SourceRow, form: FormData) {
  const get = (name: string) => String(form.get(name) || "").trim();
  const fields = ["carrier", "line", "kind", "date", "reference", "amount"].map(
    get,
  );
  if ([fields[0], fields[1], fields[4]].some((s) => /^[+=@-]/.test(s)))
    throw new Error("Use plain text for the carrier, line and reference.");
  const csv =
    [pairedHeader, companion(hash, row, fields)].join("\r\n") + "\r\n";
  parseChanges(csv);
  return csv;
}
