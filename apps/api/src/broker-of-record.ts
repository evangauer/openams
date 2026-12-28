import {
  brokerPlanOrder,
  brokerWorkflowTitle,
  type AmsRecord,
} from "@openams/contracts";
import { z } from "zod";
import { AmsError, type AmsTransaction } from "./repository.js";

// A generated letter can name the original insured of a consolidated policy.
// Check all three records in the same transaction that files the copy.
const version = z.string().regex(/^[a-f0-9]{64}$/);
export const letterVersions = z.object({
  accountVersion: version,
  policyVersion: version,
  insuredVersion: version,
});
export type LetterVersions = z.infer<typeof letterVersions>;

export async function checkLetterSource(
  tx: AmsTransaction,
  versions: LetterVersions,
  accountId: string,
  policy?: AmsRecord<"policies">,
) {
  if (
    !policy ||
    policy.version !== versions.policyVersion ||
    (await tx.get("accounts", accountId))?.version !==
      versions.accountVersion ||
    (await tx.get("accounts", policy.data.accountId))?.version !==
      versions.insuredVersion
  )
    throw new AmsError(
      409,
      "letter_source_changed",
      "The account or policy changed. Refresh the sheet and review the letter again.",
    );
}

export async function checkBrokerPlan(
  tx: AmsTransaction,
  primary: AmsRecord<"accounts">,
  policy: AmsRecord<"policies">,
  planAccountId: string,
) {
  // Dated sheets cannot be archived. Checking their unique keys also protects
  // against a second editor creating a plan during this save.
  for (const id of brokerPlanOrder(
    policy.data.accountId,
    primary.id,
    primary.data.consolidatedAccountIds,
  )) {
    if (id === planAccountId) return;
    if (await tx.keyOwner(`renewal-sheet:${id}:${policy.data.expirationDate}`))
      throw new AmsError(
        409,
        "broker_plan",
        "Use the policy’s own renewal plan to update this letter.",
      );
  }
}

/** A single workflow owns the policy while any of its steps are still open.
 * The start receipt lists the original step IDs. Check their current records,
 * including when reopening a task from an earlier workflow. */
export async function guardBrokerWorkflow(
  tx: AmsTransaction,
  task: Pick<AmsRecord<"tasks">, "data" | "archivedAt">,
) {
  const { policyId, workflow, status } = task.data;
  if (
    task.archivedAt ||
    status === "done" ||
    !policyId ||
    workflow?.title !== brokerWorkflowTitle
  )
    return;
  const key = `broker-workflow:${policyId}`;
  const owner = await tx.keyOwner(key);
  if (owner === workflow.id) return;
  if (owner) {
    const prior = await tx.receipt(owner);
    if (!prior)
      throw new AmsError(
        409,
        "broker_workflow_missing",
        "Review the previous broker workflow before starting another.",
      );
    for (const step of prior.result.records) {
      if (step.kind !== "tasks") continue;
      const current = await tx.get("tasks", step.id);
      if (
        current &&
        !current.archivedAt &&
        current.data.policyId === policyId &&
        current.data.status !== "done"
      )
        throw new AmsError(
          409,
          "broker_workflow_open",
          "This policy already has an open broker workflow. Refresh the sheet to open its next follow-up.",
        );
    }
    await tx.release(key, owner);
  }
  await tx.unique(key, workflow.id);
}
