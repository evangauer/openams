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

const months =
  "january february march april may june july august september october november december".split(
    " ",
  );
const pad = (n: number) => String(n).padStart(2, "0");

export function datePrefix(input: string) {
  const value = input.trim().toLowerCase();
  const named = /^([a-z]+)\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})$/.exec(value);
  if (named) {
    const m = months.findIndex(
      (name) => name === named[1] || name.slice(0, 3) === named[1],
    );
    if (m >= 0)
      return (
        named[3] + "-" + pad(m + 1) + (named[2] ? "-" + pad(+named[2]) : "")
      );
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(value);
  if (us)
    return (
      (us[3].length === 2 ? "20" : "") +
      us[3] +
      "-" +
      pad(+us[1]) +
      "-" +
      pad(+us[2])
    );
  return /^\d{4}-\d{2}(-\d{2})?$/.test(value) ? value : "";
}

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
