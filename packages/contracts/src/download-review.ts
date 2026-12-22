import { carrierKey } from "./carriers.js";
import type { AmsBinding, AmsDownloadFacts, AmsRecord } from "./index.js";
import { sameLine } from "./policy-identity.js";
type Term = AmsRecord<"policies">;
type Link = NonNullable<AmsBinding["download"]>;
const fields = [
  ["carrier", "Carrier"],
  ["line", "Line"],
  ["effectiveDate", "Effective"],
  ["expirationDate", "Expires"],
  ["premiumCents", "Premium"],
  ["taxCents", "Taxes"],
  ["feeCents", "Fees"],
] as const;

// Keep cents numeric and missing amounts distinct from a verified zero. A
// selected quote does not separately itemize taxes or fees.
export function compareDownload(
  b: AmsBinding,
  p: Term["data"],
  facts: AmsDownloadFacts,
) {
  const rows = fields.map(([key, label]) => {
    const selected = key === "taxCents" || key === "feeCents" ? null : b[key];
    const recorded = p[key];
    const reported = facts[key];
    const missing = reported === null || reported === "";
    const same = (a: string | number, b: string | number) =>
      typeof a === "string" && typeof b === "string"
        ? key === "line"
          ? sameLine(a, b)
          : key === "carrier"
            ? carrierKey(a) === carrierKey(b)
            : a === b
        : a === b;
    const termDifference = !missing && !same(recorded, reported);
    const proposalDifference = !missing && !same(selected ?? 0, reported);
    return {
      key,
      label,
      selected,
      recorded,
      reported,
      missing,
      termDifference,
      proposalDifference,
    };
  });
  const missing: string[] = rows
    .filter((row) => row.missing)
    .map((r) => r.label);
  const differences: string[] = rows
    .filter((row) => row.termDifference || row.proposalDifference)
    .map((r) => r.label);
  if (facts.coverage === "unchecked") missing.push("Coverage");
  if (facts.coverage === "different") differences.push("Coverage");
  if (b.confirmation?.assessment.status === "review")
    differences.push("Confirmation");
  const mustCorrect = rows.some((r) => r.termDifference);
  const delta =
    facts.premiumCents === null ? null : facts.premiumCents - b.premiumCents;
  return { rows, missing, differences, mustCorrect, delta };
}

// The separate issuance command advances a reviewed draft exactly once.
// Subsequent changes to an issued policy require a new review.
export function downloadCurrent(link: Link, policy: Term | undefined | null) {
  if (!policy || policy.archivedAt || policy.id !== link.policyId) return false;
  return (
    policy.version === link.policyVersion ||
    (link.policyStatus === "draft" &&
      policy.data.status === "active" &&
      policy.revision === link.policyRevision + 1)
  );
}
