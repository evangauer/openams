import type { AmsRecord } from "./index.js";
import { policyNumberKey, sharedNumber } from "./policy-identity.js";

/*
 * Which policy a document from a carrier belongs to. The document says it with a policy
 * number and the dates of a term. Anything less is a suggestion for a person to check.
 */

/** What a document's name and text say about where it belongs. */
export interface DocumentFacts {
  /** Possible policy numbers as they are compared, the likeliest first. */
  numbers: string[];
  /** The calendar dates it mentions. */
  dates: string[];
  category: FiledCategory;
  /** False when the file has no text to read, as in a scan. */
  read: boolean;
}
export const filedCategories = [
  "policy",
  "endorsement",
  "billing",
  "correspondence",
  "certificate",
  "claims",
  "other",
] as const;
export type FiledCategory = (typeof filedCategories)[number];
export const isPdf = (name: string) => /\.pdf$/i.test(name);

/** Enough for a long policy form. More would only be stray numbers. */
const MOST_NUMBERS = 120;
const MOST_DATES = 60;
/** Text that says which policy a document is about comes early in it. */
const TEXT = 60_000;

const word = /^[A-Za-z0-9][A-Za-z0-9./\\_#‑–-]*$/;
/** A word that could start a number written in parts, such as the BOP of "BOP 12 345". */
const prefix = /^[A-Z]{1,5}$/;
const numeric = /\d/;

/**
 * A word without the marks around it. Carrier files come from outside, and a pattern that
 * looks for marks at the end of a word takes many seconds on a long run of them.
 */
function bare(text: string) {
  let start = 0,
    end = text.length;
  while (start < end && "#.*\"'-".includes(text[start])) start++;
  while (end > start && ".*\"'-".includes(text[end - 1])) end--;
  return text.slice(start, end);
}
/** Every run of up to four words on a line that could be one policy number. */
function numbersIn(line: string) {
  const words = line
    .split(/[\s,;:()[\]|]+/)
    // An amount is never a policy number.
    .map((part) => (/[$%]|^\d*\.\d\d$/.test(part) ? "" : bare(part)));
  const keys: string[] = [];
  const add = (text: string) => {
    const key = policyNumberKey(text);
    if (
      key.length >= 5 &&
      key.length <= 30 &&
      (key.match(/\d/g)?.length ?? 0) >= 3 &&
      !keys.includes(key)
    )
      keys.push(key);
  };
  for (let start = 0; start < words.length; start++) {
    let text = "";
    for (let end = start; end < Math.min(words.length, start + 4); end++) {
      const part = words[end];
      if (!word.test(part) || !(numeric.test(part) || prefix.test(part))) break;
      text += part;
      add(text);
      // Carriers often print the number of the term after the policy number.
      const base = /^(.+)[-/ ]\d{1,2}$/.exec(text)?.[1];
      if (base) add(base);
    }
  }
  return keys;
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
function datesIn(text: string) {
  const dates = new Set<string>();
  const add = (year: number, month: number, day: number) => {
    const full = year < 100 ? 2000 + year : year;
    const date = new Date(Date.UTC(full, month - 1, day));
    if (
      full >= 1990 &&
      full < 2100 &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day &&
      dates.size < MOST_DATES
    )
      dates.add(date.toISOString().slice(0, 10));
  };
  for (const [, m, d, y] of text.matchAll(
    /(?<![\d/-])(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?![\d/-])/g,
  ))
    add(+y, +m, +d);
  for (const [, y, m, d] of text.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g))
    add(+y, +m, +d);
  for (const [, m, d, y] of text.matchAll(
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi,
  ))
    add(+y, MONTHS.indexOf(m.toLowerCase()) + 1, +d);
  return [...dates];
}

const CATEGORIES: [FiledCategory, RegExp][] = [
  ["endorsement", /endorsements?\b|policy change|amended declaration/i],
  ["billing", /\binvoice|\bbill(?:ing)?\b|premium (?:notice|due)|amount due|payment (?:notice|due)/i],
  ["policy", /declarations?\b|\bdec(?:s| page)?\b|renewal (?:policy|certificate)|policy (?:packet|jacket|booklet)|\bpolicy issued/i],
  ["certificate", /certificate of (?:liability )?insurance/i],
  ["claims", /\bclaims?\b|loss run/i],
  ["correspondence", /\bcancel|non-?renew|reinstat|\bnotice\b|\bletter\b|\bdear\b/i],
];
/** By the first thing it calls itself, in its name and then in its text. */
function categoryOf(name: string, text: string): FiledCategory {
  for (const part of [name.replace(/[_-]+/g, " "), text.slice(0, 5_000)]) {
    const [first] = CATEGORIES.flatMap(([category, pattern]) => {
      const at = part.search(pattern);
      return at < 0 ? [] : [{ category, at }];
    }).sort((a, b) => a.at - b.at);
    if (first) return first.category;
  }
  return "other";
}

export function documentFacts(name: string, text: string): DocumentFacts {
  const stem = name.replace(/\.pdf$/i, "");
  const lines = text.slice(0, TEXT).split(/[\n\f\r]+/);
  const labelled = lines.filter(
    (line, index) =>
      /\bpolicy\b/i.test(line) || /\bpolicy\b/i.test(lines[index - 1] ?? ""),
  );
  const numbers = new Set<string>();
  for (const line of [
    stem.replace(/_+/g, " "),
    stem.replace(/[_-]+/g, " "),
    ...labelled,
    ...lines,
  ]) {
    for (const key of numbersIn(line))
      if (numbers.size < MOST_NUMBERS) numbers.add(key);
    if (numbers.size >= MOST_NUMBERS) break;
  }
  return {
    numbers: [...numbers],
    dates: datesIn(text.slice(0, TEXT)),
    category: categoryOf(stem, text),
    read: !!text.trim(),
  };
}

type Term = Pick<AmsRecord<"policies">, "id" | "archivedAt" | "data">;
export interface DocumentMatch<T extends Term = Term> {
  /** The terms it may belong to, the likeliest first. */
  terms: T[];
  /** The document itself names the first term: its policy number and both its dates. */
  sure: boolean;
  why: string;
}
/** The policy term a document belongs to. `find` gives the terms with a number. */
export function matchDocument<T extends Term>(
  facts: DocumentFacts,
  find: (key: string) => readonly T[],
  received: string,
): DocumentMatch<T> {
  const groups = facts.numbers
    .map((key) => find(key).filter((term) => !term.archivedAt))
    .filter((terms) => terms.length);
  if (!groups.length)
    return {
      terms: [],
      sure: false,
      why: facts.read
        ? "No policy number in this document is in your records."
        : "This file has no text to read. Open it to see which policy it is for.",
    };
  const day = received.slice(0, 10);
  const current = ({ data }: T) =>
    data.effectiveDate <= day && day < data.expirationDate ? 1 : 0;
  const dated = (term: T) =>
    facts.dates.includes(term.data.effectiveDate) &&
    facts.dates.includes(term.data.expirationDate)
      ? 1
      : 0;
  const terms = groups.flatMap((group) =>
    [...group].sort(
      (a, b) =>
        dated(b) - dated(a) ||
        current(b) - current(a) ||
        b.data.effectiveDate.localeCompare(a.data.effectiveDate),
    ),
  );
  const unsure = (why: string) => ({ terms, sure: false, why });
  if (groups.length > 1)
    return unsure(`This document names ${groups.length} of your policies.`);
  if (sharedNumber(terms))
    return unsure("More than one account, line or carrier uses this policy number.");
  const matching = terms.filter(dated).length;
  if (matching > 1) return unsure("This document has the dates of more than one term.");
  if (!matching)
    return unsure(
      "The policy number matches. The document doesn't give the dates of a term in your records.",
    );
  return { terms, sure: true, why: "The policy number and term dates match." };
}
