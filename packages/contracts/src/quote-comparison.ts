import type {
  AmsRecord,
  AmsSubmissionPreview,
  RenewalOffer,
} from "./index.js";
import { usd } from "./binding.js";
import { carrierIndex, sameCarrier } from "./carriers.js";
import { nextTerms } from "./policy-identity.js";

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
/** "6 months". Empty when nobody said. */
export const monthsLong = (months: number | null) =>
  months ? count(months, "month") : "";
/** A term's length when it is a whole number of months. */
export function wholeMonths(start: string, end: string) {
  const [year, month, day] = start.split("-").map(Number);
  const [endYear, endMonth, endDay] = end.split("-").map(Number);
  // A month without that day ends on its last one.
  const last = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  const months = (endYear - year) * 12 + endMonth - month;
  return months > 0 && endDay === Math.min(day, last) ? months : null;
}
/** How long a term is, in words. Two terms are as long as each other when these are equal. */
export const termLength = (start: string | null, end: string | null) =>
  !start || !end || end <= start
    ? ""
    : monthsLong(wholeMonths(start, end)) ||
      count((Date.parse(end) - Date.parse(start)) / 86_400_000, "day");

export const MATCHING_COVERAGE = "Same coverage as your current policy.";

export type RenewalPrice = {
  source: Pick<AmsRecord<"renewals" | "policies">, "kind" | "id" | "version">;
  document?: RenewalOffer["document"];
  /** An offer from a quoted market remains selectable in Proposal to bind. */
  quote?: { marketId: string } & Pick<RenewalOffer, "effectiveDate" | "expirationDate">;
  carrier: string;
  premiumCents: number;
  coverage: RenewalOffer["coverage"];
  /** How long it covers, in words. Empty when the offer has no dates. */
  covers: string;
  /** The policy changed after this price was recorded, so a person has to check it. */
  stale: boolean;
};

/**
 * What the current carrier charges to renew the policy a submission would replace: the
 * next term it has already issued or, without one, the offer on the renewal. `onFile` holds
 * the expiring policy and the others on its account.
 */
export function renewalPrice(
  { data: { renewal: source, markets }, version }: AmsRecord<"opportunities">,
  renewals: readonly AmsRecord<"renewals">[],
  onFile: readonly AmsRecord<"policies">[],
  carriers?: readonly AmsRecord<"carriers">[],
): RenewalPrice | null {
  const policy = source && onFile.find((p) => p.id === source.policyId);
  if (!policy) return null;
  const { carrier } = policy.data;
  const [next, ...more] = nextTerms(policy, onFile).filter(
    (p) => p.data.status === "active",
  );
  if (
    next?.data.premiumCents &&
    !more.length &&
    sameCarrier(carrierIndex(carriers), next.data.carrier, carrier)
  )
    return {
      source: { kind: "policies", id: next.id, version: next.version },
      carrier,
      premiumCents: next.data.premiumCents,
      coverage: "unknown",
      covers: termLength(next.data.effectiveDate, next.data.expirationDate),
      stale: false,
    };
  const renewal = renewals.find((r) => r.id === source.caseId && !r.archivedAt);
  if (!renewal) return null;
  const offer = renewal.data.premiumReview?.offers.find((o) => o.policyId === policy.id);
  if (!offer?.premiumCents) return null;
  const market = offer.quote && markets.find((m) => m.id === offer.quote?.marketId);
  if (offer.quote && (!market || !sameCarrier(carrierIndex(carriers), market.carrier, carrier)))
    return null;
  const { effectiveDate, expirationDate } = offer;
  return {
    source: { kind: "renewals", id: renewal.id, version: renewal.version },
    document: offer.document,
    quote: market && { marketId: market.id, effectiveDate, expirationDate },
    carrier,
    premiumCents: offer.premiumCents,
    coverage: offer.coverage,
    covers: termLength(effectiveDate, expirationDate),
    stale: offer.policyVersion !== policy.version ||
      !!offer.quote && (offer.quote.version !== version || market?.status !== "quoted" ||
        market.premiumCents !== offer.premiumCents),
  };
}

type Option = AmsSubmissionPreview["options"][number];
type View = Pick<
  AmsSubmissionPreview,
  "options" | "currentPremiumCents" | "currentCovers"
>;
/** The same name on the client's page and in its PDF. */
export const optionName = ({ carrier, stay }: Option) =>
  stay ? `Stay with ${carrier}` : carrier;

/** How long every price covers, or nothing when they differ or one is unknown. */
function oneLength({ options, currentPremiumCents, currentCovers }: View) {
  const lengths = new Set(options.map((o) => o.covers));
  if (currentPremiumCents !== null) lengths.add(currentCovers);
  return lengths.size === 1 ? [...lengths][0] : "";
}
/** What the client pays now, and for how long when the prices differ in that. */
export function currentPrice(view: View) {
  if (view.currentPremiumCents === null) return "";
  const length = oneLength(view) ? "" : view.currentCovers;
  return usd(view.currentPremiumCents) + (length && ` for ${length}`);
}
/** What holds for every price, said once under all of them. */
export function priceBasis(view: View) {
  const length = oneLength(view);
  return `${length && `Each price is for ${length}. `}Taxes and fees may be extra.`;
}
/**
 * What a price means to the client: first against staying where they are, then against
 * what they pay now. A price for another length of time is not compared.
 */
export function priceNotes(view: View, option: Option) {
  const notes =
    option.covers && !oneLength(view) ? [`Covers ${option.covers}`] : [];
  const compare = (
    cents: number,
    covers: string,
    [more, less, same]: [string, string, string],
  ) => {
    if (!covers || covers !== option.covers) return;
    const delta = option.premiumCents - cents;
    notes.push(
      delta ? `${usd(Math.abs(delta))} ${delta > 0 ? more : less}` : same,
    );
  };
  const staying = view.options.find((o) => o.stay);
  if (staying && staying !== option)
    compare(staying.premiumCents, staying.covers, [
      "more than staying",
      "less than staying",
      "Same price as staying",
    ]);
  if (view.currentPremiumCents !== null)
    compare(view.currentPremiumCents, view.currentCovers, [
      "above current",
      "below current",
      "Same as current",
    ]);
  return notes;
}
