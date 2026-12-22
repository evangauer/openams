import { z } from "zod";
import {
  AmsDate,
  AmsId,
  AmsProducerPaySchema,
  AmsSignedCents,
  PRODUCER_LINES,
  producerShare,
  type AmsData,
  type AmsRecord,
} from "@openams/contracts";
import { opposite, type Amounts, type Ledger } from "./ledger.js";
import { AmsError, type AmsTransaction } from "./repository.js";
import { parseAms } from "./service.js";

type Pay = AmsRecord<"producerpay">;
type Source = AmsRecord<"commissions"> | AmsRecord<"invoices">;
export interface ProducerPay extends Ledger {
  tx: AmsTransaction;
  accounting: () => Promise<AmsRecord<"accounting"> | null>;
  members: { id: string; name: string }[];
}

/** Owed to the producer: an expense now, paid out later. */
const owing = (cents: number): Amounts => ({
  producer_expense: cents,
  producer_payable: -cents,
});
const paidOut = (cents: number): Amounts => ({
  producer_payable: cents,
  operating_cash: -cents,
});
const label = (source: Source, policy: AmsRecord<"policies">) =>
  `${policy.data.number} · ${
    source.kind === "commissions"
      ? (source as AmsRecord<"commissions">).data.transaction.replaceAll(
          "_",
          " ",
        )
      : `${(source as AmsRecord<"invoices">).data.type === "return" ? "return" : "invoice"} ${(source as AmsRecord<"invoices">).data.number}`
  }`.slice(0, 500);

type Line = Pick<AmsData<"producerpay">["lines"][number], "kind" | "recordId">;
/** Reads a statement's transactions together, so a long one doesn't wait on each. */
const readLines = <L extends Line>(ctx: ProducerPay, lines: L[]) =>
  Promise.all(
    lines.map(async (line) => {
      const source = (await ctx.requireRecord(
        line.kind,
        line.recordId,
      )) as Source;
      const [policy] = await Promise.all([
        ctx.requireRecord("policies", source.data.policyId),
        // Saving checks its account too.
        ctx.tx.get("accounts", source.data.accountId),
      ]);
      return { line, source, policy };
    }),
  );
/** Settles what a producer is owed on chosen transactions, as one statement. */
export async function approvePay(ctx: ProducerPay, data: unknown) {
  const { lines, ...input } = parseAms(
    AmsProducerPaySchema.pick({
      producerId: true,
      number: true,
      through: true,
      date: true,
      notes: true,
    })
      .extend({
        lines: z
          .array(
            z
              .object({
                kind: z.enum(["commissions", "invoices"]),
                recordId: AmsId,
                version: z.string().regex(/^[a-f0-9]{64}$/),
                amountCents: AmsSignedCents.refine((cents) => cents !== 0),
              })
              .strict(),
          )
          .min(1)
          .max(PRODUCER_LINES),
      })
      .strict(),
    data,
  );
  if (input.date > ctx.today || input.through > ctx.today)
    throw new AmsError(
      422,
      "future_transaction",
      "Date the statement today or earlier.",
    );
  if (
    new Set(lines.map((line) => `${line.kind}/${line.recordId}`)).size !==
    lines.length
  )
    throw new AmsError(
      422,
      "duplicate_reference",
      "Put each transaction on the statement once.",
    );
  const settings = (await ctx.accounting())?.data;
  const kept: AmsData<"producerpay">["lines"] = [];
  for (const { line, source, policy } of await readLines(ctx, lines)) {
    const share = producerShare(source, policy, settings);
    if (source.version !== line.version)
      throw new AmsError(
        409,
        "stale_record",
        `${label(source, policy)} changed. Refresh and review the statement again.`,
      );
    if (share.producerId !== input.producerId)
      throw new AmsError(
        422,
        "wrong_producer",
        `${label(source, policy)} belongs to another producer.`,
      );
    if (
      Math.sign(line.amountCents) !== Math.sign(share.owedCents) ||
      Math.abs(line.amountCents) > Math.abs(share.owedCents)
    )
      throw new AmsError(
        422,
        "nothing_owed",
        `${label(source, policy)} doesn't owe the producer that much.`,
      );
    kept.push({
      kind: line.kind,
      recordId: source.id,
      accountId: source.data.accountId,
      policyId: policy.id,
      description: label(source, policy),
      commissionCents: share.commissionCents,
      shareBps: share.shareBps,
      amountCents: line.amountCents,
      ...(share.fixed && { fixed: true as const }),
    });
    // The share it was paid at stays, whatever happens to the producer's rate.
    await ctx.save(
      source.kind,
      {
        ...source.data,
        producerId: share.producerId,
        producerShareBps: share.shareBps,
        producerShareFixed: true,
        producerPaidCents:
          (source.data.producerPaidCents ?? 0) + line.amountCents,
      },
      source,
    );
  }
  const totalCents = kept.reduce((sum, line) => sum + line.amountCents, 0);
  if (totalCents <= 0)
    throw new AmsError(
      422,
      "nothing_to_pay",
      "This comes to nothing to pay. What the producer owes back is taken off their next commission.",
    );
  const statement = await ctx.save("producerpay", {
    ...input,
    producerName:
      ctx.members.find((member) => member.id === input.producerId)?.name ??
      "Former producer",
    lines: kept,
    totalCents,
  });
  await ctx.tx.unique(
    `producerpay:${statement.data.number.toLowerCase()}`,
    statement.id,
  );
  await ctx.journal({
    date: input.date,
    description: `Producer commission · ${statement.data.producerName} · ${input.number}`,
    source: statement,
    amounts: owing(totalCents),
  });
}

/** Records that an approved statement was paid. */
export async function payStatement(ctx: ProducerPay, pay: Pay, data: unknown) {
  const { date, method, reference } = parseAms(
    z
      .object({
        date: AmsDate,
        method: AmsProducerPaySchema.shape.method.unwrap().unwrap(),
        reference: AmsProducerPaySchema.shape.reference,
      })
      .strict(),
    data,
  );
  if (pay.data.status !== "approved")
    throw new AmsError(
      409,
      "invalid_state",
      "Only an approved statement that is not paid yet can be paid.",
    );
  if (date < pay.data.date || date > ctx.today)
    throw new AmsError(
      422,
      "invalid_date",
      "Use the day it was paid: on or after the statement date and no later than today.",
    );
  const paid = await ctx.save(
    "producerpay",
    { ...pay.data, status: "paid", paidDate: date, method, reference },
    pay,
  );
  await ctx.journal({
    date,
    description: `Paid ${pay.data.producerName} · ${pay.data.number}`,
    source: paid,
    amounts: paidOut(pay.data.totalCents),
  });
}

/** Takes a statement back, with its payment. Its transactions are owed again. */
export async function voidStatement(ctx: ProducerPay, pay: Pay, data: unknown) {
  const { date = ctx.today } = parseAms(
    z.object({ date: AmsDate.optional() }).strict(),
    data,
  );
  ctx.reason();
  if (pay.data.status === "void")
    throw new AmsError(409, "invalid_state", "This statement is already void.");
  if (date < (pay.data.paidDate ?? pay.data.date) || date > ctx.today)
    throw new AmsError(
      422,
      "invalid_reversal_date",
      "Void it on or after its last posting and no later than today.",
    );
  for (const { line, source } of await readLines(ctx, pay.data.lines)) {
    const { producerShareFixed: _fixed, ...rest } = source.data;
    const producerPaidCents =
      (source.data.producerPaidCents ?? 0) - line.amountCents;
    await ctx.save(
      source.kind,
      {
        ...rest,
        producerPaidCents,
        // Its share follows the producer's rate again, unless another statement paid it.
        ...(line.fixed || producerPaidCents
          ? { producerShareFixed: true }
          : { producerShareBps: 0 }),
      },
      source,
    );
  }
  const wasPaid = pay.data.status === "paid";
  const voided = await ctx.save(
    "producerpay",
    { ...pay.data, status: "void" },
    pay,
  );
  const back = {
    date,
    source: voided,
    reversalOf: pay.id,
  };
  if (wasPaid)
    await ctx.journal({
      ...back,
      description: `Reversed payment to ${pay.data.producerName} · ${pay.data.number}`,
      amounts: opposite(paidOut(pay.data.totalCents)),
    });
  await ctx.journal({
    ...back,
    description: `Voided producer commission · ${pay.data.producerName} · ${pay.data.number}`,
    amounts: opposite(owing(pay.data.totalCents)),
  });
}

/** Says who earns a transaction and at what share, instead of the producer's rate. */
export async function allocate(ctx: ProducerPay, source: Source, data: unknown) {
  const { producerId, producerShareBps } = parseAms(
    z
      .object({
        producerId: AmsId.nullable(),
        producerShareBps: z.number().int().min(0).max(10000),
      })
      .strict(),
    data,
  );
  ctx.reason();
  const policy =
    source.kind === "invoices"
      ? await ctx.requireRecord("policies", source.data.policyId)
      : undefined;
  if (
    source.data.producerPaidCents &&
    producerShare(source, policy, undefined).producerId !== producerId
  )
    throw new AmsError(
      409,
      "producer_statement_first",
      "This producer was already paid for it. Void their statement before giving it to someone else.",
    );
  await ctx.save(
    source.kind,
    { ...source.data, producerId, producerShareBps, producerShareFixed: true },
    source,
  );
}
