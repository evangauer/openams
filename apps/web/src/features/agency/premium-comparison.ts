import {
  DEFAULT_RENEWAL_INCREASE_BPS,
  type RenewalOffer,
} from "@openams/contracts";
import { money, type Book, type AmsRecord } from "./model";

type Policy = AmsRecord<"policies">;
type Evidence = Pick<
  RenewalOffer,
  | "effectiveDate"
  | "expirationDate"
  | "coverage"
  | "premiumCents"
  | "policyVersion"
>;
export type Comparison = {
  change: string;
  reason: string;
  flagged: boolean;
  stale: boolean;
};

export function increaseThreshold(book: Book) {
  const agency = book.workspace?.find((w) => w.id === "agency") as
    | AmsRecord<"workspace">
    | undefined;
  return agency?.data.renewalIncreaseBps ?? DEFAULT_RENEWAL_INCREASE_BPS;
}

// Match calendar months across leap years. Short non-monthly terms must
// have the same number of days, with no gap or overlap.
function duration(start: string, end: string) {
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

export function manual(reason: string, stale = false): Comparison {
  return { change: "", reason, flagged: false, stale };
}

export function comparePremium(
  policy: Policy | undefined,
  offer: Evidence,
  threshold: number,
  sourceChanged = false,
): Comparison {
  if (!policy || policy.version !== offer.policyVersion || sourceChanged)
    return manual(
      "The source changed or is unavailable. Check the latest revision.",
      true,
    );
  const p = policy.data;
  if (!["active", "expired", "nonrenewed"].includes(p.status))
    return manual("Check the expiring policy status.");
  if (!p.premiumCents)
    return manual("The expiring premium is missing or zero.");
  if (!offer.premiumCents)
    return manual("The renewal premium is missing or zero.");
  const { effectiveDate, expirationDate } = offer;
  if (!effectiveDate || !expirationDate)
    return manual("Confirm both renewal dates.");
  if (
    effectiveDate !== p.expirationDate ||
    duration(p.effectiveDate, p.expirationDate) !==
      duration(effectiveDate, expirationDate)
  )
    return manual("The renewal dates or term length changed.");
  if (offer.coverage !== "matches")
    return manual(
      offer.coverage === "changed"
        ? "Coverage changed."
        : "Confirm coverage, limits and deductibles.",
    );
  const delta = offer.premiumCents - p.premiumCents;
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  const percent = Number(((Math.abs(delta) * 100) / p.premiumCents).toFixed(2));
  return {
    change: sign + money(Math.abs(delta)) + " (" + sign + percent + "%)",
    reason: "",
    stale: false,
    flagged: delta > 0 && delta * 10000 >= threshold * p.premiumCents,
  };
}

export function replacementEvidence(
  policy: Policy,
  replacement: Policy,
): Evidence {
  const a = policy.data,
    b = replacement.data;
  const coverage = (p: Policy["data"]) =>
    JSON.stringify([
      p.line,
      [...p.exposureIds].sort(),
      p.coverages
        .map((c) =>
          JSON.stringify([
            c.name,
            c.limit,
            c.deductible,
            c.notes,
            ...(c.exposureIds ? [[...c.exposureIds].sort()] : []),
          ]),
        )
        .sort(),
    ]);
  return {
    policyVersion: policy.version,
    effectiveDate: b.effectiveDate,
    expirationDate: b.expirationDate,
    premiumCents: b.premiumCents,
    coverage:
      !a.coverages.length || !b.coverages.length
        ? "unknown"
        : coverage(a) === coverage(b)
          ? "matches"
          : "changed",
  };
}
