import {
  AmsIssuedPolicySchema,
  carrierIndex,
  DEFAULT_RENEWAL_LEAD_DAYS,
  findCarrier,
  POLICY_LINES,
  renewalOpensOn,
  requestedContents,
  type AmsBinding,
  type AmsIssuedPolicy,
  type AmsPolicyItem,
} from "@openams/contracts";
import { parseRate } from "./carrier-model";
import {
  changedContents,
  finishContents,
  startContents,
  type ContentsDraft,
  type Exposure,
} from "./contents-model";
import { dateLabel, human, type AmsRecord, type Book } from "./model";
import {
  dollarsToCents,
  quotedMarkets,
  type Market,
  type Opportunity,
} from "./opportunity-model";

/** The lines to offer wherever a line of business is typed. */
export const lineNames = Object.keys(POLICY_LINES);

/** The same day a number of months later. A day the month doesn't have becomes its last. */
export function addMonths(date: string, months: number) {
  const [year, month, day] = date.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0));
  last.setUTCDate(Math.min(day, last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}
export const daysAfter = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
/** That many working days later, passing over weekends. Zero is the same day. */
export function workdaysAfter(day: string, count: number) {
  let date = day;
  for (let left = count; left > 0; ) {
    date = daysAfter(date, 1);
    if (new Date(`${date}T00:00:00Z`).getUTCDay() % 6) left--;
  }
  return date;
}
/** That day, or the Friday before when it falls on a weekend. */
export function workdayBy(day: string) {
  let date = day;
  while (new Date(`${date}T00:00:00Z`).getUTCDay() % 6 === 0)
    date = daysAfter(date, -1);
  return date;
}
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
/** 6 for a half-year term. Any other length is taken as a year. */
export const termMonths = (from: string, to: string) =>
  isDate(from) && isDate(to) && addMonths(from, 6) === to ? 6 : 12;

/** An issued policy as a person types it. */
export type IssuedFields = {
  number: string;
  line: string;
  carrier: string;
  mga: string;
  effectiveDate: string;
  expirationDate: string;
  billing: "direct" | "agency";
  premium: string;
  tax: string;
  fee: string;
  rate: string;
  producerId: string;
  notes: string;
  sourceReference: string;
  sourceDocumentId: string;
  contents: ContentsDraft;
};
const dollars = (cents: number | null | undefined) =>
  cents == null ? "" : String(cents / 100);

/** The agency's rate for a carrier, as typed. A renewal with the same carrier has its own. */
export function listedRate(book: Book, carrier: string, renews = "") {
  const index = carrierIndex(
    (book.carriers || []) as AmsRecord<"carriers">[],
  );
  const entry = findCarrier(index, carrier);
  // One carrier may be written several ways.
  const stays = entry && findCarrier(index, renews) === entry;
  return dollars(
    entry?.data[stays ? "renewalCommissionBps" : "newCommissionBps"],
  );
}
const billing = (book: Book) =>
  (book.workspace?.[0] as AmsRecord<"workspace"> | undefined)?.data
    .billingMode === "agency"
    ? ("agency" as const)
    : ("direct" as const);

/** What the opportunity asked the carrier to cover, or the policy it renews. */
export const requestedOn = (book: Book, deal: Opportunity["data"]) =>
  requestedContents(
    deal,
    (book.policies as AmsRecord<"policies">[] | undefined)?.find(
      (policy) => policy.id === deal.renewal?.policyId,
    )?.data,
  );

/** Everything the opportunity and its quote already say about the policy. */
export function saleFields(
  book: Book,
  deal: Opportunity["data"],
  market: Market | undefined,
  day: string,
): IssuedFields {
  const planned = deal.preparation?.effectiveDate || deal.expirationDate || "";
  // An expiration that passed long ago was the earlier policy's, not this one's start.
  const effectiveDate = planned >= addMonths(day, -2) ? planned : day;
  const carrier = market?.carrier || "";
  return {
    number: "",
    line: deal.line,
    carrier,
    mga: "",
    effectiveDate,
    expirationDate: addMonths(effectiveDate, 12),
    billing: billing(book),
    premium: dollars(market?.premiumCents),
    tax: "",
    fee: "",
    rate: listedRate(book, carrier),
    producerId: deal.producerId,
    notes: market?.terms ? `Quote terms: ${market.terms}` : "",
    sourceReference: "",
    sourceDocumentId: "",
    contents: startContents(requestedOn(book, deal)),
  };
}
/** The same from a choice tracked in Proposal to bind. */
export function boundFields(
  book: Book,
  deal: Opportunity["data"],
  binding: AmsBinding,
): IssuedFields {
  return {
    ...saleFields(book, deal, undefined, binding.effectiveDate),
    line: binding.line,
    carrier: binding.carrier,
    effectiveDate: binding.effectiveDate,
    expirationDate: binding.expirationDate,
    premium: dollars(binding.premiumCents),
    rate: listedRate(book, binding.carrier, renews(deal)),
    notes: `Agreed terms: ${binding.terms}`.slice(0, 10_000),
    sourceReference: binding.confirmation?.reference ?? "",
  };
}
/** True when nobody said what to ask for, so a renewal starts from the old policy's limits. */
export const copiesExpiring = (book: Book, deal: Opportunity["data"]) =>
  !!deal.renewal &&
  !deal.preparation?.contents &&
  requestedOn(book, deal).coverages.length > 0;
/** The carrier an opportunity renews away from or stays with. */
export const renews = (deal: Opportunity["data"]) =>
  deal.renewal ? deal.currentCarrier : "";

/** The one quote there is. With several, a person says which was taken. */
export const onlyQuote = (markets: Market[]) => {
  const quotes = quotedMarkets(markets);
  return quotes.length === 1 ? quotes[0] : undefined;
};

/** A new start keeps the term's length, and a new carrier brings its own rate. */
export function changeIssued(
  book: Book,
  fields: IssuedFields,
  patch: Partial<IssuedFields>,
  renewed = "",
): IssuedFields {
  const next = { ...fields, ...patch };
  if (patch.effectiveDate && isDate(patch.effectiveDate))
    next.expirationDate = addMonths(
      patch.effectiveDate,
      termMonths(fields.effectiveDate, fields.expirationDate),
    );
  if (
    patch.carrier !== undefined &&
    fields.rate === listedRate(book, fields.carrier, renewed)
  )
    next.rate = listedRate(book, patch.carrier, renewed);
  return next;
}

/** The policy to save with its new or changed items, or the first thing to fix. */
export function issuedPolicy(
  fields: IssuedFields,
  saved: Exposure[],
): { policy: AmsIssuedPolicy; items?: AmsPolicyItem[] } | { problem: string } {
  const {
    premium,
    tax,
    fee,
    rate,
    producerId,
    sourceDocumentId,
    contents,
    ...rest
  } = fields;
  if (!premium.trim()) return { problem: "Enter the term premium." };
  const commissionBps = parseRate(rate);
  if (Number.isNaN(commissionBps))
    return { problem: "Enter the commission rate as a percent from 0 to 100." };
  const covered = finishContents(contents, saved);
  if ("problem" in covered) return covered;
  const parsed = AmsIssuedPolicySchema.safeParse({
    ...rest,
    ...changedContents(covered.contents, {}),
    premiumCents: dollarsToCents(premium),
    taxCents: dollarsToCents(tax) ?? 0,
    feeCents: dollarsToCents(fee) ?? 0,
    commissionBps: commissionBps ?? 0,
    producerId: producerId || null,
    sourceDocumentId: sourceDocumentId || null,
  });
  if (parsed.success) {
    return rest.expirationDate > rest.effectiveDate
      ? {
          policy: parsed.data,
          ...(covered.items.length && { items: covered.items }),
        }
      : { problem: "The expiration date must follow the effective date." };
  }
  const [issue] = parsed.error.issues;
  return { problem: `${human(issue.path.join(" "))}: ${issue.message}` };
}

/** The day a term's renewal opens by itself. null: the agency opens its own. */
export const renewalDay = (book: Book, expirationDate: string) =>
  renewalOpensOn(
    expirationDate,
    (book.workspace?.[0] as AmsRecord<"workspace"> | undefined)?.data
      .renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS,
  );
/** When a term about to be saved opens its renewal, in words true for this agency. */
export function renewalPlan(book: Book, expirationDate: string, day: string) {
  if (!isDate(expirationDate) || expirationDate <= day) return "";
  const opens = renewalDay(book, expirationDate);
  if (!opens) return "Your agency opens renewals itself.";
  return opens > day
    ? `Its renewal opens on ${dateLabel(opens)}.`
    : "Its renewal opens as soon as this is saved.";
}
