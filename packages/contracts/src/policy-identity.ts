import { carrierKey } from "./carriers.js";
import {
  amsPolicyStatusAt,
  isRenewalClosed,
  type AmsData,
  type AmsRecord,
} from "./index.js";

/*
 * How a policy number and a line of business are compared. Carriers, exports and
 * people write the same number and the same line in different ways. These rules
 * decide whether two of them agree; the record keeps what was entered.
 */

/** Characters people and carriers add to or leave out of a policy number. */
export const POLICY_NUMBER_SEPARATORS =
  " \t -‐‑–—/\\._,#";
const separators = new Set(POLICY_NUMBER_SEPARATORS);
/**
 * A policy number as compared: letters in capitals, without spaces or separators.
 * Leading zeros count. The SQLite index computes the same thing (`NUMBER_KEY`), so
 * only ASCII letters change case.
 */
export const policyNumberKey = (number: string) =>
  [...number]
    .filter((char) => !separators.has(char))
    .join("")
    .replace(/[a-z]+/g, (letters) => letters.toUpperCase());
/** False for two numbers that are nothing but separators. */
export const samePolicyNumber = (a: string, b: string) =>
  a === b || (policyNumberKey(a) !== "" && policyNumberKey(a) === policyNumberKey(b));

// Match calendar months across leap years. Short non-monthly terms must
// have the same number of days, with no gap or overlap.
export function termDuration(start: string, end: string) {
  const a = new Date(start),
    b = new Date(end);
  if (a.getUTCDate() === b.getUTCDate())
    return (
      "months-" +
      ((b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
        b.getUTCMonth() -
        a.getUTCMonth())
    );
  return "days-" + (b.getTime() - a.getTime()) / 86400000;
}

/** Common lines of business, with other names carriers and agencies use for each. */
export const POLICY_LINES: Record<string, readonly string[]> = {
  "Personal auto": ["Personal automobile", "Private passenger auto", "PPA", "PAP"],
  Homeowners: ["Homeowner", "Home owners", "Home", "HO", "HO3", "HO 3", "HO5", "HO 5"],
  Condo: ["Condominium", "Condo unit owners", "HO6", "HO 6"],
  Renters: ["Renter", "Tenants", "HO4", "HO 4"],
  "Dwelling fire": ["Dwelling", "DP", "DP1", "DP 1", "DP3", "DP 3"],
  "Personal umbrella": ["PUP", "Personal umbrella liability"],
  Flood: ["NFIP", "Flood insurance"],
  Boat: ["Watercraft", "Boatowners", "Boat owners"],
  Motorcycle: ["Cycle"],
  "Recreational vehicle": ["RV", "Motorhome", "Motor home"],
  "Personal inland marine": ["Personal articles", "Personal articles floater", "PAF"],
  "Mobile home": ["Manufactured home"],
  "General liability": ["GL", "CGL", "Commercial general liability"],
  "Commercial property": ["CP", "Commercial fire", "Property"],
  "Business owners": ["BOP", "Businessowners", "Business owner"],
  "Commercial package": ["CPP", "Commercial package policy"],
  "Commercial auto": ["Business auto", "Commercial automobile", "BAP"],
  "Workers compensation": ["WC", "Workers comp", "Work comp", "Workmans compensation"],
  "Commercial umbrella": ["CUP", "Commercial umbrella liability"],
  "Excess liability": ["Commercial excess", "Excess"],
  "Inland marine": ["IM", "Contractors equipment", "Commercial inland marine"],
  "Builders risk": ["Course of construction"],
  "Professional liability": ["E&O", "Errors and omissions"],
  "Directors & officers": ["D&O"],
  "Employment practices": ["EPLI", "EPL", "Employment practices liability"],
  "Management liability": [],
  Cyber: ["Cyber liability"],
  Crime: ["Commercial crime"],
  "Liquor liability": ["LL"],
  "Garage liability": ["Garage"],
  "Surety bond": ["Surety", "Bond"],
  "NY disability & paid family leave": ["DBL", "NY disability", "DBL PFL"],
};
/** Names that don't say which of several lines is meant. */
const GENERAL: Record<string, readonly string[]> = {
  Auto: ["Personal auto", "Commercial auto"],
  Automobile: ["Personal auto", "Commercial auto"],
  "Auto liability": ["Personal auto", "Commercial auto"],
  Umbrella: ["Personal umbrella", "Commercial umbrella"],
  Package: ["Commercial package"],
  "Personal fire": ["Dwelling fire", "Homeowners"],
};
const plain = (line: string) =>
  line
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/ (?:insurance|policy|coverage)$/, "");
const lines = new Map<string, string>(
  Object.entries(POLICY_LINES).flatMap(([name, others]) =>
    [name, ...others].map((other): [string, string] => [plain(other), name]),
  ),
);
const general = new Map(
  Object.entries(GENERAL).map(([name, choices]) => [plain(name), choices]),
);
/** The line's usual name when it is a common one, otherwise the text as compared. */
export const lineKey = (line: string) => lines.get(plain(line)) ?? plain(line);
/** True when two names are the same line, or one is a wider name for the other. */
export function sameLine(a: string, b: string) {
  const [first, second] = [lineKey(a), lineKey(b)];
  return (
    first === second ||
    !!general.get(first)?.includes(second) ||
    !!general.get(second)?.includes(first)
  );
}

/**
 * True when terms that share a number can't all be one insured's policy with one
 * carrier. `carrier` and `account` say when two names or accounts are the same one,
 * for a caller that knows the agency's directory and merged accounts.
 */
export function sharedNumber(
  terms: readonly { data: AmsData<"policies"> }[],
  carrier: (name: string) => string = carrierKey,
  account: (id: string) => string = (id) => id,
) {
  const first = terms[0]?.data;
  // A blank identifier is unknown, not different.
  const conflict = (field: "carrierId" | "carrierNaic") =>
    new Set(terms.map(({ data }) => data[field]).filter(Boolean)).size > 1;
  return (
    terms.some(
      ({ data }) =>
        account(data.accountId) !== account(first.accountId) ||
        carrier(data.carrier) !== carrier(first.carrier) ||
        !sameLine(data.line, first.line),
    ) ||
    conflict("carrierId") ||
    conflict("carrierNaic")
  );
}

type Term = Pick<AmsRecord<"policies">, "id" | "archivedAt" | "data">;
/** Issued and not voided. */
const isTerm = ({ archivedAt, data }: Term) => !archivedAt && data.status !== "draft";
/**
 * True when an issued term could be the next one of another. It is linked to it or, without
 * any link, has the same account, carrier, line and number and begins the day the other ends:
 * a book moved here from another system holds both terms that way. A term cancelled from
 * its first day covered nothing, so it follows nothing.
 */
export function isNextTerm(next: Term, term: Term) {
  const { data } = next;
  if (
    next.id === term.id ||
    !isTerm(next) ||
    (data.cancellationDate && data.cancellationDate <= data.effectiveDate)
  )
    return false;
  if (data.previousPolicyId) return data.previousPolicyId === term.id;
  return (
    data.effectiveDate === term.data.expirationDate &&
    samePolicyNumber(data.number, term.data.number) &&
    // A wider name, such as "Auto", could be either of two policies.
    lineKey(data.line) === lineKey(term.data.line) &&
    !sharedNumber([term, next])
  );
}
/**
 * The next terms of a policy: those linked to it or, without any, the one that can't be the
 * next term of another policy instead. More than one needs a person. No term is ever the
 * next one of two policies. `onFile` holds at least the policies with its number and those
 * linked to it. Nothing but what is on file decides, so the order in which it got there
 * never matters.
 */
export function nextTerms<T extends Term>(term: Term, onFile: readonly T[]): T[] {
  const next = onFile.filter((one) => isNextTerm(one, term));
  const linked = next.filter((one) => one.data.previousPolicyId);
  if (linked.length || !isTerm(term)) return linked;
  // A cancelled policy gives way to one that was not, and has no say about its next term.
  const others = onFile.filter(
    (one) =>
      one.id !== term.id &&
      isTerm(one) &&
      (one.data.status !== "cancelled" || term.data.status === "cancelled"),
  );
  return next.filter((one) => !others.some((other) => isNextTerm(one, other)));
}
/** True when a next term is on file that another policy could have as well, so neither does. */
export const isContested = (term: Term, onFile: readonly Term[]) =>
  !nextTerms(term, onFile).length && onFile.some((one) => isNextTerm(one, term));
/** True when a next term is in force the day a policy ends. One can start late, or lapse then. */
export const takesOver = (next: Term, term: Term) =>
  amsPolicyStatusAt(next.data, term.data.expirationDate) === "active";
/** True when a policy has one next term, and that takes over. Any other one needs a renewal. */
export function isRenewed(term: Term, onFile: readonly Term[]) {
  const [next, ...more] = nextTerms(term, onFile);
  return !!next && !more.length && takesOver(next, term);
}

/** Policies on one renewal end about the same time. */
const MOST_DAYS_APART = 31;
/**
 * True when a renewal is about the end of this policy. One that was closed or archived may
 * have been about a wrong date that was corrected since, or just before. The policy then
 * still needs a renewal for the right one.
 */
export function isRenewalOf(
  { data, archivedAt, updatedAt }: AmsRecord<"renewals">,
  policy: AmsRecord<"policies">,
) {
  if (!data.policyIds.includes(policy.id)) return false;
  const ended = isRenewalClosed(data.stage) ? (data.closedAt ?? updatedAt) : archivedAt;
  const apart =
    Math.abs(Date.parse(data.expirationDate) - Date.parse(policy.data.expirationDate)) / 86_400_000;
  return !ended || !apart || (apart <= MOST_DAYS_APART && policy.updatedAt <= ended);
}

/** Details of an issued policy that anyone who works on policies can complete or correct. */
export const POLICY_DETAIL_FIELDS = [
  "mga",
  "taxCents",
  "feeCents",
  "sourceDocumentId",
  "coverages",
  "exposureIds",
  "interests",
  "forms",
  "notes",
] as const satisfies readonly (keyof AmsData<"policies">)[];
/** What identifies the term or decides money. An administrator or manager corrects these. */
export const POLICY_MANAGED_FIELDS = [
  "accountId",
  "number",
  "line",
  "carrier",
  "carrierId",
  "carrierNaic",
  "effectiveDate",
  "expirationDate",
  "billing",
  "premiumCents",
  "commissionBps",
  "producerId",
  "sourceReference",
] as const satisfies readonly (keyof AmsData<"policies">)[];
