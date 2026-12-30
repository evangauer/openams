import type { AmsBinding, AmsData } from "./index.js";
import { carrierKey } from "./carriers.js";
import { sameLine } from "./policy-identity.js";

export function bindingPhase(b: AmsBinding) {
  if (b.stopped) return "stopped";
  if (b.reconciliation) return "reconciled";
  if (b.confirmation) return "confirmed";
  if (b.request) return "requested";
  return "selected";
}

export function bindingBlockers(b: AmsBinding, at: "request" | "issue") {
  return b.conditions.filter(
    (c) => c.status === "open" && (at === "issue" || c.dueBefore === "request"),
  );
}

/** Only the chosen option and the producer's outward-facing instructions. */
export function bindingDraft(b: AmsBinding) {
  return [
    `Please bind ${b.line} coverage for ${b.applicant} with ${b.carrier}.`,
    `The requested term runs from ${written(b.effectiveDate)} to ${written(b.expirationDate)}.`,
    `The quoted premium is ${usd(b.premiumCents)}.`,
    b.terms,
    b.instructions,
    "Please confirm the effective date and terms in writing and identify any outstanding requirements.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const written = (date: string) =>
  new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
export const usd = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    cents / 100,
  );
const sameCarrier = (a: string, b: string) => carrierKey(a) === carrierKey(b);
const same = (a: string, b: string) => a === b;

type Issued = Pick<
  AmsData<"policies">,
  | "line"
  | "carrier"
  | "premiumCents"
  | "taxCents"
  | "feeCents"
  | "effectiveDate"
  | "expirationDate"
>;

/** These facts are comparable. Coverage wording always requires a human review. */
export function relatedTerm(b: AmsBinding, p: Issued) {
  return sameCarrier(b.carrier, p.carrier) || sameLine(b.line, p.line);
}

export function issuedComparison(b: AmsBinding, p: Issued) {
  const rows = [
    ["Carrier", b.carrier, p.carrier, sameCarrier],
    ["Line", b.line, p.line, sameLine],
    ["Effective", b.effectiveDate, p.effectiveDate, same],
    ["Expires", b.expirationDate, p.expirationDate, same],
    ["Premium", usd(b.premiumCents), usd(p.premiumCents), same],
  ] as const;
  const differences: {
    label: string;
    chosen: string;
    issued: string;
    different: boolean;
  }[] = rows.map(([label, chosen, issued, agree]) => ({
    label,
    chosen,
    issued,
    different: !agree(chosen, issued),
  }));
  for (const [label, cents] of [
    ["Taxes", p.taxCents],
    ["Fees", p.feeCents],
  ] as const) {
    differences.push({
      label,
      chosen: "Not itemized",
      issued: usd(cents),
      different: cents !== 0,
    });
  }
  return differences;
}

export function needsBindingResolution(b: AmsBinding, p: Issued) {
  return (
    b.confirmation?.assessment.status === "review" ||
    issuedComparison(b, p).some((r) => r.different)
  );
}
