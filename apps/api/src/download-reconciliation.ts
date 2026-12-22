import {
  bindingBlockers,
  compareDownload,
  downloadCurrent,
  outstandingRequirements,
  relatedTerm,
  samePolicyNumber,
  type AmsBinding,
  type AmsData,
  type AmsDownloadReviewInput,
  type AmsRecord,
} from "@openams/contracts";
import { AmsError, digest, type AmsTransaction } from "./repository.js";
import { requireRenewalReview } from "./renewal-marketing.js";

type Term = AmsRecord<"policies">;
type Deal = AmsRecord<"opportunities">;
type Context = {
  tx: AmsTransaction;
  today: string;
  by: string;
  at: string;
  sameAccount: (a: string, b: string) => Promise<boolean>;
};

const reviewId = (policyId: string) =>
  "download_" + digest(policyId).slice(0, 40);
function conflict(message: string): never {
  throw new AmsError(409, "download_state", message);
}
function invalid(message: string): never {
  throw new AmsError(422, "download_details", message);
}

export async function reviewDownload(
  ctx: Context,
  deal: Deal,
  input: AmsDownloadReviewInput,
  number: string,
  applicant: string,
) {
  const { tx, today, at, by } = ctx;
  const d = deal.data,
    b = d.binding;
  if (
    deal.archivedAt ||
    d.closedAt ||
    !b?.confirmation ||
    b.reconciliation ||
    b.stopped
  )
    conflict("Choose an open placement with written carrier confirmation.");
  const id = reviewId(input.policyId);
  const [p, previous] = await Promise.all([
    tx.get("policies", input.policyId),
    tx.get("downloadreviews", id),
  ]);
  if (
    !p ||
    p.archivedAt ||
    !(await ctx.sameAccount(p.data.accountId, d.accountId))
  )
    invalid("Select the corresponding term on this account.");
  if (p.version !== input.policyVersion)
    conflict("The policy changed. Refresh and compare the latest version.");
  const old = previous?.data;
  const current = old && old.status !== "released";
  const sameSource =
    old &&
    old.sha256 === input.sha256 &&
    old.message === input.message &&
    old.transaction === input.transaction;
  if (
    (b.download && b.download.reviewId !== id) ||
    (current && old.opportunityId !== deal.id)
  )
    conflict(
      "A different policy or proposal already has a review. Check the existing link.",
    );
  const position =
    `carrier-download:${input.sha256}:${input.message}:${input.transaction}` as const;
  if (input.status === "released") {
    if (!current || !b.download || !sameSource || !input.resolution)
      invalid("Give the reason for withdrawing the current download review.");
    // Withdraw a mistaken draft selection atomically. An issued term may
    // already have relied on this transaction and keeps its reservation.
    if (p.data.status === "draft")
      await tx.releaseDraftDownload(position, p.id);
    const { download: _, ...binding } = b;
    // The evidence stays on the original review revision. Do not replace it with
    // a different transcription when withdrawing an incorrect association.
    const review: AmsData<"downloadreviews"> = {
      ...old,
      status: "released",
      followUpOn: null,
      resolution: input.resolution,
    };
    return { id, previous, review, binding, assignment: undefined };
  }
  if (
    !samePolicyNumber(p.data.number, number) ||
    !["draft", "active"].includes(p.data.status) ||
    !relatedTerm(b, p.data) ||
    b.applicant !== applicant
  )
    invalid(
      "Verify the original number, applicant, carrier and line against the selected policy.",
    );
  if (d.renewal) {
    if (
      input.kind !== "renewal" ||
      p.data.previousPolicyId !== d.renewal.policyId ||
      p.data.effectiveDate < d.expirationDate!
    )
      invalid("Choose the renewal replacement linked to the expiring term.");
    await requireRenewalReview(tx, d);
  } else if (input.kind !== "new_business" || p.data.previousPolicyId)
    invalid("Choose a new-business term for this proposal.");
  if (
    input.facts.effectiveDate &&
    input.facts.expirationDate &&
    input.facts.expirationDate <= input.facts.effectiveDate
  )
    invalid(
      "Check the dates on the original. Expiration must follow the effective date.",
    );
  const result = compareDownload(b, p.data, input.facts);
  if (input.status === "held") {
    if (!input.followUpOn || input.followUpOn < today)
      invalid("Set a follow-up today or later.");
  } else {
    if (input.followUpOn || result.missing.length || result.mustCorrect)
      invalid(
        "Complete the comparison and correct policy differences before clearing the review.",
      );
    if (
      (result.differences.length || (current && old.status === "held")) &&
      !input.resolution
    )
      invalid("Explain how each difference or prior hold was resolved.");
  }
  if (current && !sameSource && !input.resolution)
    invalid(
      "Explain why a different transaction supersedes the prior evidence.",
    );
  // Replacing evidence never implicitly releases the prior transaction.
  try {
    await tx.unique(position, p.id);
  } catch (error) {
    if (error instanceof AmsError && error.code === "duplicate_record")
      conflict(
        "This download transaction was already linked to another policy.",
      );
    throw error;
  }
  const policyStatus = p.data.status === "draft" ? "draft" : "active";
  const link: NonNullable<AmsBinding["download"]> = {
    reviewId: id,
    policyId: p.id,
    policyRevision: p.revision,
    policyVersion: p.version,
    policyStatus,
    status: input.status,
    followUpOn: input.followUpOn,
    at,
    by,
  };
  const review: AmsData<"downloadreviews"> = {
    ...input,
    accountId: d.accountId,
    opportunityId: deal.id,
    opportunityVersion: deal.version,
    policyRevision: p.revision,
    policyStatus,
    quoteRevision: b.quoteRevision,
    number,
    differences: result.differences,
  };
  // A manager may hold an incomplete comparison. Delegate a policy check
  // only when the proposal, selected term and reported identity all agree.
  const verified = result.rows
    .filter(({ key }) => key === "carrier" || key === "line")
    .every((r) => !r.missing && !r.termDifference && !r.proposalDifference);
  const assignment = {
    policyId: verified ? p.id : undefined,
    producerId: d.producerId,
    replaced:
      !!current && (!sameSource || digest(old.facts) !== digest(input.facts)),
  };
  return {
    id,
    previous,
    review,
    binding: { ...b, download: link },
    assignment,
  };
}

// A hold belongs to the term as well as the proposal. Enforce it even on
// direct policy commands and when a different opportunity selects the term.
export async function requireDownloadClearance(
  {
    tx,
    canonicalAccount,
  }: {
    tx: AmsTransaction;
    canonicalAccount: (id: string) => Promise<AmsRecord<"accounts">>;
  },
  policy: Term,
  deal?: Deal,
) {
  const evidence = await tx.get("downloadreviews", reviewId(policy.id));
  if (!evidence || evidence.data.status === "released") {
    if (deal?.data.binding?.download)
      conflict("Select the term in the carrier download review.");
    return;
  }
  const review = evidence.data;
  const linked = deal ?? (await tx.get("opportunities", review.opportunityId));
  const b = linked?.data.binding,
    link = b?.download;
  if (
    !linked ||
    linked.archivedAt ||
    linked.id !== review.opportunityId ||
    linked.data.closedAt ||
    !b?.confirmation ||
    b.stopped ||
    !link ||
    review.quoteRevision !== b.quoteRevision ||
    link.reviewId !== evidence.id ||
    link.status !== "cleared" ||
    review.status !== "cleared" ||
    !downloadCurrent(link, policy)
  )
    conflict(
      "A manager must clear the current carrier download for this policy and proposal first.",
    );
  // A policy version alone cannot detect a changed applicant or a split account.
  const account = await canonicalAccount(linked.data.accountId);
  if (
    b.applicant !== (account.data.legalName || account.data.name) ||
    (policy.data.accountId !== linked.data.accountId &&
      (await canonicalAccount(policy.data.accountId)).id !== account.id)
  )
    conflict(
      "The applicant or account changed. Verify the proposal and policy before proceeding.",
    );
  if (!deal) {
    await requireRenewalReview(tx, linked.data);
    if (
      bindingBlockers(b, "issue").length ||
      linked.data.missingInfo ||
      outstandingRequirements(linked.data.preparation, b.marketId).length
    )
      conflict(
        "Resolve the outstanding submission and issuance requirements first.",
      );
  }
}
