import type { AmsCommand, AmsRecord } from "./index.js";
import {
  isTerm,
  type ChangeFact,
  type ChangeResult,
  type DownloadRules,
} from "./carrier-changes.js";
import { samePolicyNumber } from "./policy-identity.js";

type Policy = AmsRecord<"policies">;

/** What recording a checked change would do to its policy. */
export interface RecordingPlan {
  kind: ChangeFact["kind"];
  term: Policy;
  /** The term premium before and after, in cents. */
  from: number;
  to: number;
}
/**
 * Null unless the latest check found the policy, found nothing recorded for the change
 * and nothing in doubt, and the policy hasn't changed since.
 */
export function recordingPlan(
  row: ChangeResult,
  term: Policy | null | undefined,
): RecordingPlan | null {
  const { fact } = row;
  if (
    !row.recordable ||
    row.status !== "exception" ||
    !term ||
    term.archivedAt ||
    term.version !== row.policyVersion
  )
    return null;
  const from = term.data.premiumCents;
  return {
    kind: fact.kind,
    term,
    from,
    to: isTerm(fact.kind)
      ? (fact.premium ?? from)
      : fact.kind === "endorsement"
        ? from + (fact.delta ?? 0)
        : from,
  };
}
/** A number the carrier only wrote differently stays as the agency has it. */
export const renewalNumber = ({ term }: Pick<RecordingPlan, "term">, fact: ChangeFact) =>
  samePolicyNumber(term.data.number, fact.number)
    ? term.data.number
    : fact.number;

/** What a cancellation in the file gives back, when it can be a return on this term. */
export const returnedPremium = (
  { term }: Pick<RecordingPlan, "term">,
  { kind, delta }: ChangeFact,
) =>
  kind === "cancellation" && delta !== null && delta < 0 && -delta <= term.data.premiumCents
    ? -delta
    : 0;

/** The one ordinary policy save that records a change. */
export function recordingCommand(
  plan: RecordingPlan,
  fact: ChangeFact,
  /** For a renewal: the agency's renewal rate, when its directory has one. */
  commissionBps: number | null = null,
): Pick<
  AmsCommand,
  "kind" | "action" | "recordId" | "expectedVersion" | "data"
> {
  const { term } = plan;
  const { effectiveDate, reference: sourceReference } = fact;
  const on = {
    kind: "policies" as const,
    recordId: term.id,
    expectedVersion: term.version,
  };
  switch (fact.kind) {
    case "renewal":
      return {
        ...on,
        action: "policy.renew",
        data: {
          number: renewalNumber(plan, fact),
          effectiveDate,
          expirationDate: fact.expirationDate,
          premiumCents: fact.premium,
          ...(commissionBps !== null && { commissionBps }),
          issued: { sourceReference },
        },
      };
    // The draft already holds the term. Recording issuance is the whole change.
    case "new_business":
      return { ...on, action: "policy.issue", data: { sourceReference } };
    case "reinstatement":
      return {
        ...on,
        action: "policy.reinstate",
        data: { effectiveDate, sourceReference },
      };
    case "cancellation":
      return {
        ...on,
        action: "policy.cancel",
        data: {
          effectiveDate,
          sourceReference,
          ...(returnedPremium(plan, fact) && {
            returnPremiumCents: returnedPremium(plan, fact),
          }),
        },
      };
    case "endorsement":
      return {
        ...on,
        action: "policy.endorse",
        data: {
          effectiveDate,
          sourceReference,
          premiumDeltaCents: fact.delta,
        },
      };
  }
}

/** Where a change came from, for the policy's history. */
export const recordingSource = (
  file: string,
  row: Pick<ChangeResult, "line">,
  index: number,
) => `Carrier file ${file}, row ${row.line ?? index + 1}`;
/**
 * Whether a checked change only waits to be recorded: it agrees with its policy and the
 * one thing to say about it is that it isn't there yet. Any other remark, such as an
 * amount that can't be right, is for a person to look into.
 */
export const readyToRecord = (row: ChangeResult) =>
  !!row.recordable && row.status === "exception" && row.issues.length === 1;
/** Whether the agency's rules record this row without asking. */
export const recordedByRule = (
  row: ChangeResult,
  rules: DownloadRules | undefined,
) => rules?.[row.fact.kind] === "record" && readyToRecord(row);
