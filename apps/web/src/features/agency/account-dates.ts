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
function monthIndex(input: string) {
  const name = input === "sept" ? "sep" : input;
  return months.findIndex((m) => m === name || m.slice(0, 3) === name);
}
const pad = (n: number) => String(n).padStart(2, "0");

export function parseDateSearch(input: string) {
  const value = input.trim().toLowerCase();
  const plain = { prefix: "", hint: "" };
  const incomplete = {
    prefix: "",
    hint: "Keep typing for a date search, or use the text matches below.",
  };
  const invalid = {
    prefix: "",
    hint: "Not a valid date. Check the month, day and year.",
  };
  function date(year: string, month: number, day?: string) {
    const y = Number(year.length === 2 ? "20" + year : year);
    if (
      y < 1000 ||
      month < 1 ||
      month > 12 ||
      (day && (+day < 1 || +day > new Date(Date.UTC(y, month, 0)).getUTCDate()))
    )
      return invalid;
    return {
      prefix: y + "-" + pad(month) + (day ? "-" + pad(+day) : ""),
      hint: "",
    };
  }
  const named =
    /^([a-z]+)\.?[,]?\s+(?:(\d{1,2})(?:st|nd|rd|th)?,?\s+)?(\d{0,4})$/.exec(
      value,
    );
  if (named) {
    const m = monthIndex(named[1]);
    if (m >= 0)
      return named[3].length === 4 || (named[2] && named[3].length === 2)
        ? date(named[3], m + 1, named[2])
        : incomplete;
  }
  const partialDay = /^([a-z]+)\.?\s+\d{1,2}(?:st|nd|rd|th)?,?$/.exec(value);
  if (partialDay && monthIndex(partialDay[1]) >= 0) return incomplete;
  const iso =
    /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value) ??
    /^(\d{4})-(\d{2})$/.exec(value);
  if (iso) return date(iso[1], +iso[2], iso[3]);
  const us = /^(\d{1,2})([/-])(?:(\d{1,2})\2(\d{2}|\d{4})|(\d{4}))$/.exec(
    value,
  );
  if (us) return date(us[4] || us[5], +us[1], us[3]);
  if (
    /^(?:\d{1,2}[/-]\d{0,3}|\d{1,2}[/-]\d{1,2}[/-]\d{0,3}|\d{4}-\d?(?:\d-\d?)?)$/.test(
      value,
    )
  )
    return incomplete;
  return plain;
}

export function datePrefix(input: string) {
  return parseDateSearch(input).prefix;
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
