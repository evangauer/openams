import { z } from "zod";
import {
  AmsDate,
  AmsId,
  AmsSignedCents,
  AmsText,
  STATEMENT_SET,
  commissionRemaining,
  samePolicyNumber,
  statementRowDifferences,
  type AmsRecord,
} from "@openams/contracts";
import { carrierInUse } from "./carrier-directory.js";
import { amountsOf, opposite, type Ledger } from "./ledger.js";
import { AmsError, type AmsTransaction } from "./repository.js";
import { parseAms } from "./service.js";

type Commission = AmsRecord<"commissions">;
type Statement = AmsRecord<"statements">;
type Row = Statement["data"]["rows"][number];
export interface DirectBill extends Ledger {
  tx: AmsTransaction;
  commandId: string;
  /** Whether a reason was given, for changes that need one only sometimes. */
  explained: boolean;
}

/** Received commission in the ledger: income earned, or given back. */
const received = (cents: number) => ({
  operating_cash: cents,
  commission_income: -cents,
});
const statusOf = (data: Commission["data"], hasReceipts = true) =>
  hasReceipts && !commissionRemaining(data)
    ? "reconciled"
    : data.receivedCents
      ? "partial"
      : "expected";

async function requireDirect(ctx: DirectBill, commission: Commission) {
  const policy = await ctx.requireRecord(
    "policies",
    commission.data.policyId,
  );
  if (policy.data.billing !== "direct")
    throw new AmsError(
      422,
      "direct_bill_required",
      "Agency-bill commission is recorded through invoice posting.",
    );
  return policy;
}
/** Accepting an amount can't turn earned commission into a debt, or the other way round. */
function checkAccepted(commission: Commission, total: number) {
  const { expectedCents } = commission.data;
  if (total && expectedCents && Math.sign(total) !== Math.sign(expectedCents))
    throw new AmsError(
      422,
      "commission_mismatch",
      "This takes back more than was expected on the transaction. Add it as its own transaction instead.",
    );
}

interface Receipt {
  amountCents: number;
  date: string;
  statementReference: string;
  /** Final, whatever was expected: the difference closes with it. */
  accepted?: boolean;
  why?: string;
  movementId?: string;
  rowId?: string;
}
export async function receiveCommission(
  ctx: DirectBill,
  commission: Commission,
  input: Receipt,
) {
  await requireDirect(ctx, commission);
  if (input.date > ctx.today)
    throw new AmsError(
      422,
      "future_transaction",
      "Record completed receipts using their actual transaction date.",
    );
  const { data } = commission;
  const remaining = commissionRemaining(data);
  const total = data.receivedCents + input.amountCents;
  if (input.accepted) checkAccepted(commission, total);
  else if (
    Math.sign(remaining) !== Math.sign(input.amountCents) ||
    Math.abs(input.amountCents) > Math.abs(remaining)
  )
    throw new AmsError(
      422,
      "commission_mismatch",
      "The receipt must match the sign and remaining expected commission. Accept the carrier's amount, or resolve the difference before posting.",
    );
  const next = {
    ...data,
    receivedCents: total,
    hasReceipts: true,
    statementReference: input.statementReference,
    ...(input.accepted && {
      differenceCents: total - data.expectedCents,
      differenceReason:
        total === data.expectedCents
          ? ""
          : (input.why || `Accepted from ${input.statementReference}`).slice(
              0,
              500,
            ),
    }),
  };
  const posted = await ctx.save(
    "commissions",
    { ...next, status: statusOf(next) },
    commission,
  );
  await ctx.journal({
    date: input.date,
    description:
      `Direct-bill commission · ${input.statementReference}`.slice(0, 500),
    source: posted,
    amounts: received(input.amountCents),
    ...(input.movementId && { movementId: input.movementId }),
    ...(input.rowId && { rowId: input.rowId }),
  });
  return posted;
}
/** Records money received on one expected commission without a statement. */
export async function receive(
  ctx: DirectBill,
  commission: Commission,
  input: unknown,
) {
  const { accepted, ...receipt } = parseAms(
    z
      .object({
        amountCents: AmsSignedCents.refine((value) => value !== 0),
        date: AmsDate,
        statementReference: AmsText,
        accepted: z.boolean().optional(),
      })
      .strict(),
    input,
  );
  await receiveCommission(ctx, commission, {
    ...receipt,
    ...(accepted && { accepted, why: ctx.reason() }),
  });
}
/**
 * Closes the difference between what was expected and what the carrier paid, or opens
 * it again. No money moves: the expected amount stays as it was, with the reason.
 */
export async function settleCommission(
  ctx: DirectBill,
  commission: Commission,
  input: unknown,
) {
  const { accepted } = parseAms(
    z.object({ accepted: z.boolean().default(true) }).strict(),
    input,
  );
  const why = ctx.reason();
  await requireDirect(ctx, commission);
  const { data } = commission;
  if (accepted ? !commissionRemaining(data) : !data.differenceCents)
    throw new AmsError(
      409,
      "no_changes",
      accepted
        ? "Nothing is left open on this commission."
        : "No difference was accepted on this commission.",
    );
  const next = {
    ...data,
    differenceCents: accepted ? data.receivedCents - data.expectedCents : 0,
    differenceReason: accepted ? why.slice(0, 500) : "",
  };
  await ctx.save(
    "commissions",
    { ...next, status: accepted ? "reconciled" : statusOf(next) },
    commission,
  );
}
export async function adjustCommission(
  ctx: DirectBill,
  commission: Commission,
  data: unknown,
) {
  const input = parseAms(
    z
      .object({
        date: AmsDate,
        premiumDeltaCents: AmsSignedCents,
        commissionDeltaCents: AmsSignedCents.refine((value) => value !== 0),
        sourceReference: AmsText,
      })
      .strict(),
    data,
  );
  if (input.date > ctx.today)
    throw new AmsError(
      422,
      "future_transaction",
      "Record an adjustment confirmed by the carrier.",
    );
  await requireDirect(ctx, commission);
  await ctx.save("commissions", {
    accountId: commission.data.accountId,
    policyId: commission.data.policyId,
    carrier: commission.data.carrier,
    transaction: "adjustment",
    transactionDate: input.date,
    premiumCents: input.premiumDeltaCents,
    expectedCents: input.commissionDeltaCents,
    adjustsCommissionId: commission.id,
    sourceReference: input.sourceReference,
    producerId: commission.data.producerId,
    producerShareBps: commission.data.producerShareBps,
    producerShareFixed: commission.data.producerShareFixed,
    notes: ctx.reason(),
  });
}

/** Takes back a posted commission receipt, and opens its statement row again. */
export async function reverseReceipt(
  ctx: DirectBill,
  posting: AmsRecord<"journals">,
  data: unknown,
) {
  const input = parseAms(
    z.object({ date: AmsDate, sourceReference: AmsText }).strict(),
    data,
  );
  const amounts = amountsOf(posting.data);
  const amount = amounts.operating_cash ?? 0;
  if (
    !["commissions", "statements"].includes(posting.data.sourceKind) ||
    posting.data.reversalOf ||
    !amount ||
    amounts.commission_income !== -amount ||
    Object.keys(amounts).length !== 2
  )
    throw new AmsError(
      422,
      "not_commission_receipt",
      "Only an original direct-bill receipt posting can be reversed here.",
    );
  if (input.date < posting.data.date || input.date > ctx.today)
    throw new AmsError(
      422,
      "invalid_reversal_date",
      "The reversal must be on or after the receipt and no later than today.",
    );
  await ctx.tx.unique(`commission-reversal:${posting.id}`, ctx.commandId);
  const { movementId, rowId } = posting.data;
  const statement =
    movementId && rowId ? await ctx.tx.get("statements", movementId) : null;
  let source: AmsRecord | null = statement;
  if (posting.data.sourceKind === "commissions") {
    const commission = await ctx.requireRecord(
      "commissions",
      posting.data.sourceId,
    );
    // An accepted difference was judged with this money in it.
    const next = {
      ...commission.data,
      receivedCents: commission.data.receivedCents - amount,
      differenceCents: 0,
      differenceReason: "",
      hasReceipts: true,
    };
    if (
      next.receivedCents &&
      Math.sign(next.receivedCents) !== Math.sign(next.expectedCents)
    )
      throw new AmsError(
        409,
        "commission_balance_conflict",
        "Review the receipt history before reversing this transaction.",
      );
    source = await ctx.save(
      "commissions",
      { ...next, status: statusOf(next, next.receivedCents !== 0) },
      commission,
    );
  }
  if (statement) {
    const rows = statement.data.rows.map((row) =>
      row.id === rowId && row.status === "posted"
        ? cleared({ ...row, postedAt: null })
        : row,
    );
    await ctx.save(
      "statements",
      {
        ...statement.data,
        rows,
        status: rows.some((row) => row.status === "posted")
          ? "partial"
          : "review",
      },
      statement,
    );
  }
  await ctx.journal({
    date: input.date,
    description:
      `Reversed direct-bill receipt · ${input.sourceReference} · ${ctx.reason()}`.slice(
        0,
        500,
      ),
    source: source!,
    accountId: posting.data.accountId,
    policyId: posting.data.policyId,
    amounts: opposite(amounts),
    reversalOf: posting.id,
  });
}

/** A row as it was imported: nothing matched or decided. */
function cleared({ accepted: _a, withoutPolicy: _w, ...row }: Row): Row {
  return {
    ...row,
    commissionId: null,
    commissionVersion: null,
    status: "unmatched",
  };
}
const matchInput = z
  .object({
    rowId: AmsId,
    commissionId: AmsId.nullable().default(null),
    /** The amount is final even if more or less was expected. */
    accepted: z.boolean().default(false),
    /** Differences and gaps between the row and the transaction were looked at. */
    reviewedMissingFields: z.boolean().default(false),
    expectedCommissionVersion: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    /** Nothing was expected for it: add the transaction to this policy term. */
    addToPolicyId: AmsId.optional(),
    /** The policy is not in the agency's records. */
    withoutPolicy: z.boolean().default(false),
  })
  .strict();
type Match = z.infer<typeof matchInput>;

async function matchRow(ctx: DirectBill, statement: Statement, input: Match) {
  const { rows } = statement.data;
  const row = rows.find((item) => item.id === input.rowId);
  if (!row || row.status === "posted")
    throw new AmsError(
      409,
      "statement_row_closed",
      "Choose an unposted statement row.",
    );
  const chosen =
    Number(!!input.commissionId) +
    Number(!!input.addToPolicyId) +
    Number(input.withoutPolicy);
  if (chosen > 1)
    throw new AmsError(
      400,
      "invalid_request",
      "Match a row to one transaction, add one, or record it without a policy.",
    );
  if (!chosen) return cleared(row);
  if (input.withoutPolicy) {
    ctx.reason();
    return {
      ...cleared(row),
      withoutPolicy: true as const,
      status: "matched" as const,
    };
  }
  const commission = input.addToPolicyId
    ? await expectedFromRow(ctx, statement, row, input.addToPolicyId)
    : await ctx.requireRecord("commissions", input.commissionId!);
  const policy = await requireDirect(ctx, commission);
  if (
    !samePolicyNumber(policy.data.number, row.policyNumber) ||
    (await carrierInUse(ctx.tx, policy.data.carrier)) !==
      (await carrierInUse(ctx.tx, statement.data.carrier)) ||
    policy.data.effectiveDate !== row.effectiveDate
  )
    throw new AmsError(
      422,
      "statement_match_mismatch",
      "Match the carrier, policy number and term. Correct the policy, or choose another transaction.",
    );
  if (!input.addToPolicyId) {
    const { differs, missing } = statementRowDifferences(row, commission.data);
    const unreviewed = !input.reviewedMissingFields || !ctx.explained;
    if (differs.length && unreviewed)
      throw new AmsError(
        422,
        "statement_match_mismatch",
        `The statement and the expected transaction have a different ${differs.join(" and ")}. Choose the right transaction, or review the difference and record why they are the same.`,
      );
    if (missing.length && unreviewed)
      throw new AmsError(
        422,
        "statement_review_required",
        "Review the missing statement fields against the selected expected transaction and record the basis for this match.",
      );
    if (
      input.expectedCommissionVersion &&
      input.expectedCommissionVersion !== commission.version
    )
      throw new AmsError(
        409,
        "stale_record",
        "The expected commission changed. Refresh it and review this match again.",
      );
    const waiting = rows.reduce(
      (sum, other) =>
        other.id !== row.id &&
        other.status === "matched" &&
        other.commissionId === commission.id
          ? sum + other.commissionCents
          : sum,
      0,
    );
    const remaining = commissionRemaining(commission.data) - waiting;
    if (input.accepted) {
      ctx.reason();
      checkAccepted(
        commission,
        commission.data.receivedCents + waiting + row.commissionCents,
      );
    } else if (
      Math.sign(remaining) !== Math.sign(row.commissionCents) ||
      Math.abs(row.commissionCents) > Math.abs(remaining)
    )
      throw new AmsError(
        422,
        "commission_mismatch",
        "The statement commission exceeds or conflicts with the remaining expected commission. Accept the carrier's amount as final, or add it as its own transaction.",
      );
    if (
      (missing.length ||
        differs.length ||
        row.commissionCents !== remaining) &&
      !input.expectedCommissionVersion
    )
      throw new AmsError(
        428,
        "version_required",
        "Review the current expected transaction before matching missing fields or a partial receipt.",
      );
  }
  return {
    ...cleared(row),
    commissionId: commission.id,
    commissionVersion: commission.version,
    ...(input.accepted && { accepted: true as const }),
    status: "matched" as const,
  };
}
/** Commission the carrier paid, or took back, that nobody expected. */
async function expectedFromRow(
  ctx: DirectBill,
  statement: Statement,
  row: Row,
  policyId: string,
) {
  const why = ctx.reason();
  const policy = await ctx.requireRecord("policies", policyId);
  return ctx.save("commissions", {
    accountId: policy.data.accountId,
    policyId: policy.id,
    carrier: policy.data.carrier,
    transaction: row.transaction ?? "adjustment",
    transactionDate:
      row.transactionDate ?? row.paidDate ?? statement.data.statementDate,
    premiumCents: row.premiumCents ?? 0,
    expectedCents: row.commissionCents,
    sourceReference: statement.data.reference,
    producerId: policy.data.producerId,
    notes: `Added from carrier statement ${statement.data.reference}. ${why}`,
  });
}
const open = (statement: Statement) => {
  if (statement.data.status === "posted")
    throw new AmsError(
      409,
      "statement_posted",
      "This statement is fully posted. Preserve it and use adjustment transactions for corrections.",
    );
};
/** Matches one row, or several reviewed together. */
export async function matchStatement(
  ctx: DirectBill,
  statement: Statement,
  data: unknown,
) {
  open(statement);
  const matches =
    data && typeof data === "object" && "matches" in data
      ? parseAms(
          z
            .object({ matches: z.array(matchInput).min(1).max(STATEMENT_SET) })
            .strict(),
          data,
        ).matches
      : [parseAms(matchInput, data)];
  if (new Set(matches.map((match) => match.rowId)).size !== matches.length)
    throw new AmsError(422, "duplicate_match", "Match each row once.");
  let current = statement;
  for (const match of matches) {
    const next = await matchRow(ctx, current, match);
    current = {
      ...current,
      data: {
        ...current.data,
        rows: current.data.rows.map((row) =>
          row.id === next.id ? next : row,
        ),
      },
    };
  }
  await ctx.save("statements", current.data, statement);
}
/**
 * Posts matched rows, up to STATEMENT_SET at a time. Rows of one statement reach the
 * bank as one deposit, so their postings carry the statement as their movement.
 */
export async function postStatement(
  ctx: DirectBill,
  statement: Statement,
  data: unknown,
) {
  open(statement);
  const { date } = parseAms(
    z.object({ date: AmsDate.optional() }).strict(),
    data,
  );
  // An accepted amount closes its commission, so it goes after any other rows for it.
  const matched = statement.data.rows
    .filter((row) => row.status === "matched")
    .sort((a, b) => Number(!!a.accepted) - Number(!!b.accepted))
    .slice(0, STATEMENT_SET);
  if (!matched.length)
    throw new AmsError(
      422,
      "no_matched_rows",
      "Match and review at least one row before posting. Unmatched rows remain open.",
    );
  const changed = new Map<string, Commission>();
  for (const row of matched) {
    const paid = date ?? row.paidDate ?? statement.data.statementDate;
    if (row.withoutPolicy) {
      if (paid > ctx.today)
        throw new AmsError(
          422,
          "future_transaction",
          "Record completed receipts using their actual transaction date.",
        );
      await ctx.journal({
        date: paid,
        description:
          `Commission without a policy here · ${row.policyNumber} · ${statement.data.reference}`.slice(
            0,
            500,
          ),
        source: statement,
        amounts: received(row.commissionCents),
        movementId: statement.id,
        rowId: row.id,
      });
      continue;
    }
    const id = row.commissionId!;
    const commission =
      changed.get(id) ?? (await ctx.requireRecord("commissions", id));
    if (!changed.has(id) && commission.version !== row.commissionVersion)
      throw new AmsError(
        409,
        "stale_statement_match",
        "An expected commission changed after matching. Review and match that row again before posting.",
      );
    changed.set(
      id,
      await receiveCommission(ctx, commission, {
        amountCents: row.commissionCents,
        date: paid,
        statementReference: statement.data.reference,
        accepted: row.accepted,
        movementId: statement.id,
        rowId: row.id,
      }),
    );
  }
  const posting = new Set(matched.map((row) => row.id));
  const rows = statement.data.rows.map((row) =>
    posting.has(row.id)
      ? { ...row, status: "posted" as const, postedAt: ctx.now }
      : // Another row for the same commission was matched before this one changed it.
        row.status === "matched" && changed.has(row.commissionId ?? "")
        ? {
            ...row,
            commissionVersion: changed.get(row.commissionId!)!.version,
          }
        : row,
  );
  await ctx.save(
    "statements",
    {
      ...statement.data,
      rows,
      status: rows.every((row) => row.status === "posted")
        ? "posted"
        : "partial",
    },
    statement,
  );
}
