import { z } from "zod";
import {
  AmsId,
  AmsLossReasonSchema,
  AmsOpportunityFollowUpSchema,
  opportunityDueDate,
  type AmsData,
  type AmsOpportunityFollowUp,
  type AmsRecord,
} from "@openams/contracts";
import { AmsError } from "./repository.js";

export const closeOpportunity = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("won"), policyId: AmsId }).strict(),
  z
    .object({
      stage: z.literal("lost"),
      followUp: AmsOpportunityFollowUpSchema,
      // Optional so earlier callers keep working. Reports show the gap.
      lossReason: AmsLossReasonSchema.nullable().default(null),
    })
    .strict(),
]);

export const rescheduleOpportunity = z
  .object({
    taskVersion: z.string().regex(/^[a-f0-9]{64}$/),
    ownerId: AmsId,
    followUp: AmsOpportunityFollowUpSchema,
  })
  .strict();

export function checkOpportunityEdit(
  data: AmsData<"opportunities">,
  previous: AmsRecord<"opportunities"> | undefined,
  today: string,
) {
  if (data.markets.some((m) => m.submittedOn && m.submittedOn > today))
    throw new AmsError(
      422,
      "future_submission",
      "Use a planned market until the submission has actually happened.",
    );
  if (
    previous?.data.markets.some(
      (m) =>
        m.submittedOn &&
        !data.markets.some((row) => row.id === m.id && row.submittedOn),
    )
  )
    throw new AmsError(
      422,
      "submission_history",
      "Keep submitted markets on the record. Mark a submission withdrawn to retire it.",
    );
}

/** An open opportunity whose policy can be recorded without the bind steps. */
export function checkSale(
  deal: AmsData<"opportunities">,
  marketId: string | null,
) {
  if (deal.closedAt)
    throw new AmsError(
      409,
      "opportunity_closed",
      "This opportunity already has an outcome.",
    );
  if (deal.binding || deal.renewal)
    throw new AmsError(
      409,
      "binding_state",
      "Record the issued policy in Proposal to bind, where this choice is tracked.",
    );
  if (
    marketId &&
    !deal.markets.some((m) => m.id === marketId && m.status === "quoted")
  )
    throw new AmsError(422, "quote_required", "Choose a current quote.");
}

export function followUpChanges(
  opportunity: AmsData<"opportunities">,
  plan: AmsOpportunityFollowUp,
  today: string,
  ownerId: string,
) {
  if (plan.mode === "expiration" && plan.nextExpiration <= today)
    throw new AmsError(
      422,
      "expiration_required",
      "Confirm a future expiration or choose a manual review date.",
    );
  const dueDate = opportunityDueDate(plan, today);
  if (!dueDate) return null;
  if (dueDate < today)
    throw new AmsError(
      422,
      "past_follow_up",
      "Choose today or a future review date.",
    );
  return {
    ownerId,
    dueDate,
    title:
      `Review ${opportunity.title} · ${opportunity.line} (${opportunity.targetYear})`.slice(
        0,
        500,
      ),
    description:
      "Review the linked lost opportunity and its current follow-up plan before taking action.",
  };
}
