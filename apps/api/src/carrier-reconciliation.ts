import {
  type AmsActor,
  type AmsRecord,
  type CarrierBatch,
  type ChangeInput,
  type ChangeResult,
  type ChangeFact,
  type UnreadChange,
} from "@openams/contracts";
import { eventKey, matchChanges } from "./change-matching.js";
import {
  AmsError,
  digest,
  type AmsRepository,
  type AmsTransaction,
} from "./repository.js";

export type ChangeFile = {
  sha256: string;
  name: string;
  facts: ChangeFact[];
  /** The row each fact is on, where some rows could not be read. */
  lines?: number[];
  unread?: UnreadChange[];
};
/** Rows whose change has just been recorded on its policy. */
export type RecordedRows = { indexes: ReadonlySet<number>; rule: boolean };
export const changesId = (sha256: string) => "changes_" + digest(sha256);
export async function prepareChanges(
  repository: AmsRepository,
  actor: AmsActor,
  input: ChangeInput,
  file: ChangeFile,
  recorded?: RecordedRows,
) {
  if (file.sha256 !== input.sha256)
    throw new AmsError(
      409,
      "invalid_content",
      "The change file does not match its receipt.",
    );
  const { sequence, results } = await matchChanges(
    repository,
    actor.tenantId,
    file.facts,
  );
  file.lines?.forEach((line, index) => {
    if (line !== index + 1) results[index].line = line;
  });
  return { input, sequence, results, file, recorded };
}
function invalid(message: string): never {
  throw new AmsError(422, "change_decision", message);
}

// The policy write and the subsequent file check must agree on the owner.
export function changeReservation(fact: ChangeFact, policyId: string, sha256: string, index: number) {
  const keys = ["carrier-event:" + digest([policyId, eventKey(fact)])];
  const s = fact.source;
  if (s) keys.push(`carrier-download:${s.sha256}:${s.message}:${s.transaction}`);
  return { owner: `change:${sha256}:${index}`, keys };
}

// Each exact policy event and each paired AL3 transaction have one owner.
// Read both keys before reserving either. Duplicates remain visible exceptions.
async function reserve(
  tx: AmsTransaction,
  row: ChangeResult,
  sha256: string,
  index: number,
  onHold: boolean,
) {
  const { fact, policyId } = row;
  const matched = row.status === "matched";
  if (!policyId || !(matched || (row.status === "exception" && row.recordable))) return;
  const { keys, owner } = changeReservation(fact, policyId, sha256, index);
  for (const key of keys) {
    const existing = await tx.keyOwner(key);
    if (existing && existing !== owner) {
      row.status = "duplicate";
      delete row.recordable;
      row.issues.unshift(
        "The same recorded event or AL3 transaction is already linked. Check the prior review.",
      );
      return;
    }
  }
  if (matched && !onHold) for (const key of keys) await tx.unique(key, owner);
}

export async function reconcileChanges(
  tx: AmsTransaction,
  prepared: Awaited<ReturnType<typeof prepareChanges>>,
  prior: AmsRecord<"carrierchanges"> | null,
  today: string,
  at: string,
  by: string,
): Promise<CarrierBatch> {
  const {
    input: { sha256, decision },
    file: { name, unread },
    sequence,
    results,
    recorded,
  } = prepared;
  if ((await tx.nextSequence()) !== sequence + 1)
    throw new AmsError(
      409,
      "change_snapshot",
      "Records changed during the scan. Recheck this file.",
    );
  if (decision) {
    if (!prior?.data.rows[decision.index])
      invalid("Choose a saved change to review.");
    if (
      decision.type === "hold"
        ? !decision.followUpOn || decision.followUpOn < today
        : decision.followUpOn !== null
    )
      invalid("Set a follow-up today or later only for a hold.");
  }
  // A Firestore transaction may be retried. Leave the prepared snapshot untouched.
  const rows = structuredClone(results);
  for (const [index, row] of rows.entries()) {
    const old = prior?.data.rows[index];
    if (recorded?.indexes.has(index))
      row.recording = { by, at, ...(recorded.rule && { rule: true as const }) };
    else if (old?.recording) row.recording = old.recording;
    // What was recorded from this row stays recorded, whatever happens to the policy
    // later. A cancelled policy that is reinstated is no new question about this file.
    if (
      old?.recording &&
      old.status === "matched" &&
      row.status === "exception" &&
      row.recorded &&
      row.policyId === old.policyId
    ) {
      row.status = "matched";
      row.issues = [];
      row.recorded = old.recorded;
    }
    if (old?.matchedPolicyId) row.matchedPolicyId = old.matchedPolicyId;
    // A policy voided as entered in error no longer speaks for this change.
    if (
      row.matchedPolicyId &&
      row.matchedPolicyId !== row.policyId &&
      (await tx.get("policies", row.matchedPolicyId))?.archivedAt
    )
      delete row.matchedPolicyId;
    if (row.matchedPolicyId && row.matchedPolicyId !== row.policyId) {
      row.status = "exception";
      row.issues.unshift(
        "The previous policy is no longer the unique match. Check the insured and policy history.",
      );
    }
    const action = decision?.index === index ? decision : undefined;
    if (old?.review) row.review = old.review;
    if (action) {
      if (action.type === "reopen" && old?.status !== "dismissed")
        invalid("Only a closed exception can be reopened.");
      if (old?.status === "dismissed" && action.type !== "reopen")
        invalid("Reopen this exception first.");
      if (action.type === "resolve" && old?.status !== "held")
        invalid("Only a held change needs a resolution.");
      if (action.type === "dismiss" && old?.status === "matched")
        invalid("An exact match cannot be dismissed.");
      row.review = { ...action, at, by };
    }
    const onHold =
      action?.type === "hold" || (!action && old?.status === "held");
    if (action?.type === "dismiss" || (!action && old?.status === "dismissed"))
      row.status = "dismissed";
    if (row.policyId) {
      const term = await tx.get("policies", row.policyId);
      if (!term || term.archivedAt || term.version !== row.policyVersion)
        throw new AmsError(
          409,
          "stale_record",
          "The term changed. Recheck the carrier file.",
        );
      const account = await tx.get("accounts", term.data.accountId);
      const primary = account?.data.consolidation
        ? await tx.get("accounts", account.data.consolidation.targetId)
        : account;
      if (
        !primary ||
        primary.archivedAt ||
        primary.data.consolidation ||
        (primary.id !== term.data.accountId &&
          !primary.data.consolidatedAccountIds.includes(term.data.accountId))
      ) {
        if (row.status !== "dismissed") row.status = "exception";
        row.issues.push("Verify the archived or consolidated account.");
      }
    }
    // A held exact result must still flag an existing reservation. It cannot
    // claim a previously unowned event until the hold has been resolved.
    await reserve(tx, row, sha256, index, onHold);
    // A hold must not turn a duplicate into a delegable policy check.
    if (onHold && row.status === "duplicate") row.duplicate = true;
    if (onHold) row.status = "held";
    if (row.status === "matched") row.matchedPolicyId = row.policyId;
    if (action?.type === "resolve" && row.status !== "matched")
      invalid(
        "Reconcile the difference against an exact recorded event before releasing this hold.",
      );
  }
  return { sha256, name, rows, sourceChecked: true, ...(unread?.length && { unread }) };
}
