import { amsPolicyStatusAt } from "@openams/contracts";
import type { AmsRecord, Book } from "./model";

export type Term = AmsRecord<"policies">["data"];
export type DateView = {
  field: "expirationDate" | "effectiveDate";
  from: string;
  to: string;
  sort: "default" | "asc" | "desc";
};
export const initialDates: DateView = {
  field: "expirationDate",
  from: "",
  to: "",
  sort: "default",
};

export { datePrefix, parseDateSearch } from "../date-search";

// Match both bounds on one term, then show the nearest upcoming match.
export function accountTerms(
  book: Book,
  day: string,
  view: DateView,
  prefix: string,
) {
  const owners = new Map<string, string>();
  for (const a of (book.accounts || []) as AmsRecord<"accounts">[])
    for (const id of a.data.consolidatedAccountIds || []) owners.set(id, a.id);
  const result = new Map<string, Term>();
  for (const { data: p, archivedAt } of (book.policies ||
    []) as AmsRecord<"policies">[]) {
    if (
      archivedAt ||
      p.status === "cancelled" ||
      amsPolicyStatusAt(p, day) === "cancelled"
    )
      continue;
    if (
      prefix &&
      !p.expirationDate.startsWith(prefix) &&
      !p.effectiveDate.startsWith(prefix)
    )
      continue;
    const date = p[view.field];
    if ((view.from && date < view.from) || (view.to && date > view.to))
      continue;
    const id = owners.get(p.accountId) || p.accountId;
    const current = result.get(id);
    if (
      !current ||
      (p.expirationDate >= day
        ? current.expirationDate < day ||
          p.expirationDate < current.expirationDate
        : current.expirationDate < day &&
          p.expirationDate > current.expirationDate)
    )
      result.set(id, p);
  }
  return result;
}

export function orderAccounts(
  records: AmsRecord[],
  terms: Map<string, Term>,
  view: DateView,
  prefix: string,
) {
  const rows =
    prefix || view.from || view.to
      ? records.filter((r) => terms.has(r.id))
      : records;
  if (view.sort === "default") return rows;
  return [...rows].sort((a, b) => {
    const x = terms.get(a.id)?.[view.field],
      y = terms.get(b.id)?.[view.field];
    if (!x || !y) return Number(Boolean(y)) - Number(Boolean(x));
    return x.localeCompare(y) * (view.sort === "asc" ? 1 : -1);
  });
}
