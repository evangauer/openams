import type { AmsBinding, AmsData } from "./index.js";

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
    `Please bind ${b.line} for ${b.applicant} with ${b.carrier}.`,
    `The requested term runs from ${b.effectiveDate} to ${b.expirationDate}.`,
    `The quoted premium is ${usd(b.premiumCents)}.`,
    b.terms,
    b.instructions,
    "Please confirm the effective date and terms in writing and identify any outstanding requirements.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const usd = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    cents / 100,
  );
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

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
  return norm(b.carrier) === norm(p.carrier) || norm(b.line) === norm(p.line);
}

export function issuedComparison(b: AmsBinding, p: Issued) {
  const rows = [
    ["Carrier", b.carrier, p.carrier],
    ["Line", b.line, p.line],
    ["Effective", b.effectiveDate, p.effectiveDate],
    ["Expires", b.expirationDate, p.expirationDate],
    ["Premium", usd(b.premiumCents), usd(p.premiumCents)],
  ];
  const differences = rows.map(([label, chosen, issued]) => ({
    label,
    chosen,
    issued,
    different: norm(chosen) !== norm(issued),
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
