import { z } from "zod";
import {
  AmsDate,
  AmsId,
  AmsPaymentSchema,
  AmsSignedCents,
  PAYMENT_PARTIES,
  SETTLED,
  invoiceDue,
  invoicePosting,
  invoiceTotals,
  movementPosting,
  paymentKind,
  paymentParty,
  paymentTrust,
  type AmsData,
  type AmsRecord,
  type PaymentParty,
} from "@openams/contracts";
import { AmsError, type AmsTransaction } from "./repository.js";
import { opposite, type Ledger } from "./ledger.js";
import { parseAms } from "./service.js";

type Invoice = AmsRecord<"invoices">;
type Payment = AmsRecord<"payments">;
export interface AgencyBill extends Ledger {
  tx: AmsTransaction;
  /** The account a merged one belongs to, and otherwise the account itself. */
  canonicalAccount: (
    id: string,
    includeArchived?: boolean,
  ) => Promise<AmsRecord<"accounts">>;
  /** The command's id: the parts of one bank movement are numbered from it. */
  commandId: string;
  createId: () => string;
}

const noun = (invoice: Invoice) =>
  invoice.data.type === "return" ? "return" : "invoice";
const settled = (invoice: Invoice, party: PaymentParty) =>
  invoice.data[SETTLED[party]] ?? 0;
const untouched = (invoice: Invoice) =>
  (Object.keys(SETTLED) as PaymentParty[]).every(
    (party) => !settled(invoice, party),
  );
const whichDate = z.object({ date: AmsDate.optional() }).strict();

export async function postInvoice(
  ctx: AgencyBill,
  invoice: Invoice,
  input: unknown,
) {
  const { date = ctx.today } = parseAms(whichDate, input);
  const policy = await ctx.requireRecord("policies", invoice.data.policyId);
  if (policy.data.billing !== "agency")
    throw new AmsError(
      422,
      "agency_bill_required",
      "Agency invoices require an agency-billed policy.",
    );
  const totals = invoiceTotals(invoice.data);
  if (totals.total <= 0)
    throw new AmsError(
      422,
      "empty_invoice",
      "A posted invoice must have a positive balance.",
    );
  if (totals.premium < invoice.data.commissionCents)
    throw new AmsError(
      422,
      "invalid_commission",
      "Commission cannot exceed the premium portion.",
    );
  if (invoice.data.status !== "draft")
    throw new AmsError(
      409,
      "already_posted",
      "Only a draft invoice can be posted.",
    );
  if (date > ctx.today)
    throw new AmsError(
      422,
      "future_transaction",
      "Post the invoice with a date no later than today.",
    );
  const posted = await ctx.save(
    "invoices",
    {
      ...invoice.data,
      status: "posted",
      postingDate: date,
      postedAt: ctx.now,
    },
    invoice,
  );
  await ctx.journal({
    date,
    description: `Posted ${noun(invoice)} ${invoice.data.number}`,
    source: posted,
    amounts: invoicePosting(invoice.data),
  });
}

export async function voidInvoice(
  ctx: AgencyBill,
  invoice: Invoice,
  input: unknown,
) {
  const { date = ctx.today } = parseAms(whichDate, input);
  // A draft never reached the books. It is put away, and nothing is posted.
  if (invoice.data.status === "draft") {
    ctx.reason();
    await ctx.save("invoices", invoice.data, invoice, { archivedAt: ctx.now });
    return;
  }
  if (invoice.data.status !== "posted" || !untouched(invoice))
    throw new AmsError(
      409,
      "reverse_payments_first",
      "Reverse receipts, carrier, tax and transfer payments before voiding the posted invoice.",
    );
  if (invoice.data.producerPaidCents)
    throw new AmsError(
      409,
      "producer_statement_first",
      "Its commission is on a producer statement. Void that statement first.",
    );
  ctx.reason();
  if (date > ctx.today || (invoice.data.postingDate ?? date) > date)
    throw new AmsError(
      422,
      "invalid_reversal_date",
      "Void it on or after its posting date and no later than today.",
    );
  const voided = await ctx.save(
    "invoices",
    { ...invoice.data, status: "void" },
    invoice,
  );
  await ctx.journal({
    date,
    description: `Voided ${noun(invoice)} ${invoice.data.number}`,
    source: voided,
    amounts: opposite(invoicePosting(invoice.data)),
    reversalOf: invoice.id,
  });
}

interface Movement {
  party: PaymentParty;
  date: string;
  method: AmsData<"payments">["method"];
  reference: string;
  notes: string;
  /** The client paid more than they owe, and the rest stays theirs. */
  allowCredit: boolean;
  parts: { invoice: Invoice; amountCents: number }[];
}
/**
 * A client's check, once: the same account, number and amount. References without a
 * digit ("check") say nothing about which check it was.
 */
const checkKey = (
  { method, reference }: Pick<Movement, "method" | "reference">,
  accountId: string,
  cents: number,
) =>
  method === "check" && /\d/.test(reference) && cents > 0
    ? `check:${accountId}:${reference.toLowerCase().replace(/\s+/g, "")}:${cents}`
    : null;

/** One movement of money that has happened, settling one or several invoices. */
async function record(ctx: AgencyBill, input: Movement) {
  if (input.date > ctx.today)
    throw new AmsError(
      422,
      "future_transaction",
      "Record completed receipts and carrier payments using their actual transaction date, no later than today.",
    );
  const { parts, party } = input;
  if (new Set(parts.map((part) => part.invoice.id)).size !== parts.length)
    throw new AmsError(
      422,
      "duplicate_reference",
      "Enter each invoice once in a payment.",
    );
  const planned = parts.map(({ invoice, amountCents }) => {
    const { data } = invoice;
    if (data.status !== "posted")
      throw new AmsError(
        409,
        "invoice_not_posted",
        "Post the invoice before recording money received or paid.",
      );
    const kind = paymentKind(party, data.type, amountCents);
    if (!kind)
      throw new AmsError(
        422,
        "invalid_amount",
        "Enter a positive amount. A return already runs the other way.",
      );
    const due = invoiceDue(data)[party];
    if (amountCents < 0 && amountCents < due)
      throw new AmsError(
        422,
        "no_credit",
        `${data.number} has no overpayment of that size to give back. Post a return for premium the carrier gave back, or reverse a receipt entered in error.`,
      );
    if (
      amountCents > 0 &&
      amountCents > due &&
      !(party === "client" && kind === "receipt" && input.allowCredit)
    )
      throw new AmsError(
        422,
        "overpayment",
        party === "operating"
          ? `${data.number} has less commission and fees left to move.`
          : "This amount exceeds the remaining balance.",
      );
    return { invoice, amountCents, kind };
  });
  const netCents = planned.reduce(
    (sum, { kind, amountCents }) =>
      sum +
      paymentTrust({
        kind,
        amountCents: Math.abs(amountCents),
        reversedPaymentId: null,
      }),
    0,
  );
  const many = planned.length > 1;
  const saved: Payment[] = [];
  for (const [index, { invoice, amountCents, kind }] of planned.entries()) {
    saved.push(
      await ctx.save(
        "payments",
        {
          accountId: invoice.data.accountId,
          invoiceId: invoice.id,
          amountCents: Math.abs(amountCents),
          date: input.date,
          method: input.method,
          reference: input.reference,
          notes: input.notes,
          kind,
          ...(many && {
            movement: {
              id: ctx.commandId,
              part: index + 1,
              parts: planned.length,
              netCents,
            },
          }),
        },
        undefined,
        { id: many ? `${ctx.commandId}-${index + 1}` : ctx.createId() },
      ),
    );
    await ctx.save(
      "invoices",
      {
        ...invoice.data,
        [SETTLED[party]]: settled(invoice, party) + amountCents,
      },
      invoice,
    );
  }
  const check =
    party === "client"
      ? checkKey(input, saved[0].data.accountId, netCents)
      : null;
  if (check) {
    const holder = await ctx.tx.keyOwner(check);
    if (holder && holder !== saved[0].id)
      throw new AmsError(
        409,
        "duplicate_payment",
        `Check ${input.reference} for this amount is already recorded for this client. Reverse the first entry if the check came back, or correct the check number.`,
      );
    await ctx.tx.unique(check, saved[0].id);
  }
  await post(ctx, saved, describe(saved[0], many));
}
const TITLES: Record<AmsData<"payments">["kind"], string> = {
  receipt: "Receipt",
  refund: "Client refund",
  carrier_payment: "Carrier payment",
  carrier_return: "Return from carrier",
  tax_payment: "Tax payment",
  tax_return: "Tax returned",
  transfer: "Commission and fees to operating",
  transfer_return: "Commission and fees back to trust",
};
function describe(payment: Payment, many: boolean) {
  const { kind, reference, movement } = payment.data;
  if (!many) return `${TITLES[kind]} · ${reference}`;
  const party = paymentParty(kind);
  const net = movement!.netCents;
  const title = !net
    ? "Credit applied"
    : party === "operating"
      ? TITLES[net < 0 ? "transfer" : "transfer_return"]
      : TITLES[
          (
            {
              client: ["receipt", "refund"],
              carrier: ["carrier_return", "carrier_payment"],
              tax: ["tax_return", "tax_payment"],
            } as const
          )[party][net > 0 ? 0 : 1]
        ];
  return `${title} · ${reference}`;
}
/** One posting for one movement: what the bank shows, whatever it settled. */
async function post(
  ctx: AgencyBill,
  payments: Payment[],
  description: string,
  reversalOf: string | null = null,
) {
  const same = (values: string[]) =>
    new Set(values).size === 1 ? values[0] : null;
  const invoices = await Promise.all(
    payments.map((payment) =>
      ctx.requireRecord("invoices", payment.data.invoiceId),
    ),
  );
  await ctx.journal({
    date: payments[0].data.date,
    description,
    source: payments[0],
    accountId: same(payments.map((payment) => payment.data.accountId)),
    policyId: same(invoices.map((invoice) => invoice.data.policyId)),
    amounts: movementPosting(payments.map((payment) => payment.data)),
    reversalOf,
  });
}

const { method, reference, notes } = AmsPaymentSchema.shape;
/** A payment on one invoice, by the kind of payment it was. */
export async function recordPayment(
  ctx: AgencyBill,
  invoice: Invoice,
  input: unknown,
) {
  const { allowCredit, kind, amountCents, ...rest } = parseAms(
    z
      .object({
        kind: AmsPaymentSchema.shape.kind,
        amountCents: AmsPaymentSchema.shape.amountCents,
        date: AmsDate,
        method,
        reference,
        notes,
        allowCredit: z.boolean().default(false),
      })
      .strict(),
    input,
  );
  const party = paymentParty(kind);
  const back = kind === "refund" && invoice.data.type !== "return";
  if (!back && paymentKind(party, invoice.data.type, amountCents) !== kind)
    throw new AmsError(
      422,
      "wrong_payment_kind",
      `This kind of payment does not belong on ${noun(invoice) === "return" ? "a return" : "an invoice"}.`,
    );
  await record(ctx, {
    ...rest,
    party,
    allowCredit,
    parts: [{ invoice, amountCents: back ? -amountCents : amountCents }],
  });
}
/** One bank movement settling several invoices and returns, all of them or none. */
export async function recordPayments(ctx: AgencyBill, input: unknown) {
  const { parts, ...movement } = parseAms(
    z
      .object({
        party: z.enum(
          Object.keys(PAYMENT_PARTIES) as [PaymentParty, ...PaymentParty[]],
        ),
        date: AmsDate,
        method,
        reference,
        notes,
        allowCredit: z.boolean().default(false),
        parts: z
          .array(
            z
              .object({
                invoiceId: AmsId,
                version: z.string().regex(/^[a-f0-9]{64}$/),
                amountCents: AmsSignedCents.refine((cents) => cents !== 0),
              })
              .strict(),
          )
          .min(1)
          .max(50),
      })
      .strict(),
    input,
  );
  const invoices = [];
  for (const part of parts) {
    const invoice = await ctx.requireRecord("invoices", part.invoiceId);
    if (invoice.version !== part.version)
      throw new AmsError(
        409,
        "stale_record",
        `${invoice.data.number} changed. Refresh it and review this payment again.`,
      );
    invoices.push({ invoice, amountCents: part.amountCents });
  }
  // What is held for one client can't pay for another. A carrier is paid for many.
  if (movement.party === "client") {
    const clients = new Set<string>();
    for (const { invoice } of invoices)
      clients.add((await ctx.canonicalAccount(invoice.data.accountId, true)).id);
    if (clients.size > 1)
      throw new AmsError(
        422,
        "one_client",
        "These invoices belong to different clients. Record each client's payment or credit separately.",
      );
  }
  await record(ctx, { ...movement, parts: invoices });
}

/** Takes back a whole bank movement: a returned check fails for everything it paid. */
export async function reversePayment(
  ctx: AgencyBill,
  payment: Payment,
  input: unknown,
) {
  if (payment.data.status !== "posted" || payment.data.reversedPaymentId)
    throw new AmsError(
      409,
      "already_reversed",
      "This entry cannot be reversed again.",
    );
  const why = ctx.reason();
  const { date } = parseAms(z.object({ date: AmsDate }).strict(), input);
  if (date < payment.data.date || date > ctx.today)
    throw new AmsError(
      422,
      "invalid_reversal_date",
      "The reversal must be on or after the original payment and no later than today.",
    );
  const { movement } = payment.data;
  const originals = movement
    ? await Promise.all(
        Array.from({ length: movement.parts }, (_, index) =>
          ctx.requireRecord("payments", `${movement.id}-${index + 1}`),
        ),
      )
    : [payment];
  const saved: Payment[] = [];
  for (const [index, original] of originals.entries()) {
    const invoice = await ctx.requireRecord("invoices", original.data.invoiceId);
    const party = paymentParty(original.data.kind);
    // Money given back on an invoice was entered against what the client had paid.
    const back =
      original.data.kind === "refund" && invoice.data.type !== "return";
    const next =
      settled(invoice, party) -
      (back ? -original.data.amountCents : original.data.amountCents);
    if (next < 0)
      throw new AmsError(
        409,
        "reverse_refund_first",
        `Money was given back on ${invoice.data.number} since. Reverse that refund first.`,
      );
    saved.push(
      await ctx.save(
        "payments",
        {
          ...original.data,
          date,
          reference: why.slice(0, 500),
          reversedPaymentId: original.id,
          ...(movement && {
            movement: {
              ...original.data.movement,
              id: ctx.commandId,
              netCents: -movement.netCents,
            },
          }),
        },
        undefined,
        { id: movement ? `${ctx.commandId}-${index + 1}` : ctx.createId() },
      ),
    );
    await ctx.save(
      "payments",
      { ...original.data, status: "reversed" },
      original,
    );
    await ctx.save(
      "invoices",
      { ...invoice.data, [SETTLED[party]]: next },
      invoice,
    );
  }
  const [first] = originals;
  const check =
    paymentParty(first.data.kind) === "client"
      ? checkKey(
          first.data,
          first.data.accountId,
          movement?.netCents ?? paymentTrust(first.data),
        )
      : null;
  // The same check can be put in again.
  if (check) await ctx.tx.release(check, first.id);
  await post(ctx, saved, `Reversal · ${first.data.reference}`, first.id);
}