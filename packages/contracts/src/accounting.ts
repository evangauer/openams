import {
  amsBasisPoints,
  type AmsData,
  type AmsLedgerAccount,
  type AmsPaymentKind,
  type AmsRecord,
} from "./index.js";

/**
 * The agency's subledger: what each invoice, return and commission still has to settle,
 * and how money that moved is posted. The API records with these rules and the
 * workspace reports with them, so both reach the same balances.
 */
type Invoice = AmsData<"invoices">;
type Payment = AmsData<"payments">;
type Commission = AmsData<"commissions">;
type Journal = AmsData<"journals">;

export function invoiceTotals(invoice: Pick<Invoice, "lines">) {
  const totals = { premium: 0, tax: 0, fee: 0, total: 0 };
  for (const line of invoice.lines) {
    totals[line.type] += line.amountCents;
    totals.total += line.amountCents;
  }
  return totals;
}
/** Who an agency-bill payment is settled with. */
export const PAYMENT_PARTIES = {
  client: "Client",
  carrier: "Carrier",
  tax: "Tax authority",
  operating: "Operating account",
} as const;
export type PaymentParty = keyof typeof PAYMENT_PARTIES;

/** Each kind of payment: who it settles with, the invoice it belongs on and its effect on trust. */
const KINDS: Record<
  AmsPaymentKind,
  { party: PaymentParty; type: Invoice["type"]; trust: 1 | -1 }
> = {
  receipt: { party: "client", type: "invoice", trust: 1 },
  refund: { party: "client", type: "return", trust: -1 },
  carrier_payment: { party: "carrier", type: "invoice", trust: -1 },
  carrier_return: { party: "carrier", type: "return", trust: 1 },
  tax_payment: { party: "tax", type: "invoice", trust: -1 },
  tax_return: { party: "tax", type: "return", trust: 1 },
  transfer: { party: "operating", type: "invoice", trust: -1 },
  transfer_return: { party: "operating", type: "return", trust: 1 },
};
export const paymentParty = (kind: AmsPaymentKind) => KINDS[kind].party;
/** What a payment adds to trust cash, or takes out of it. A reversal does the opposite. */
export const paymentTrust = (
  payment: Pick<Payment, "kind" | "amountCents" | "reversedPaymentId">,
) =>
  KINDS[payment.kind].trust *
  payment.amountCents *
  (payment.reversedPaymentId ? -1 : 1);
/**
 * The kind of a payment on an invoice or return. A negative amount gives a client back
 * what they overpaid on an invoice; nothing else runs backwards.
 */
export function paymentKind(
  party: PaymentParty,
  type: Invoice["type"] | undefined,
  amountCents: number,
): AmsPaymentKind | null {
  if (amountCents < 0)
    return party === "client" && type !== "return" ? "refund" : null;
  return (Object.keys(KINDS) as AmsPaymentKind[]).find(
    (kind) =>
      KINDS[kind].party === party && KINDS[kind].type === (type ?? "invoice"),
  )!;
}
/** The invoice field that adds up what was settled with each party. */
export const SETTLED = {
  client: "paidCents",
  carrier: "carrierPaidCents",
  tax: "taxPaidCents",
  operating: "transferredCents",
} as const satisfies Record<PaymentParty, keyof Invoice>;
/** The whole amount to settle with each party over the life of a posted invoice. */
export function invoiceOwes(
  invoice: Pick<Invoice, "lines" | "commissionCents">,
): Record<PaymentParty, number> {
  const { premium, tax, fee, total } = invoiceTotals(invoice);
  return {
    client: total,
    carrier: premium - invoice.commissionCents,
    tax,
    operating: invoice.commissionCents + fee,
  };
}
/** What is left to settle with each party. Nothing on a draft or void invoice. */
export function invoiceDue(invoice: Invoice): Record<PaymentParty, number> {
  const owes = invoiceOwes(invoice);
  const due = (party: PaymentParty) =>
    invoice.status === "posted"
      ? owes[party] - (invoice[SETTLED[party]] ?? 0)
      : 0;
  return {
    client: due("client"),
    carrier: due("carrier"),
    tax: due("tax"),
    operating: due("operating"),
  };
}
/** What an invoice or return holds in trust: money in less money out. */
export function invoiceTrust(invoice: Invoice): number {
  const held =
    invoice.paidCents -
    invoice.carrierPaidCents -
    (invoice.taxPaidCents ?? 0) -
    (invoice.transferredCents ?? 0);
  return invoice.type === "return" ? -held : held;
}

export interface TrustPosition {
  policyId: string;
  accountId: string;
  invoices: AmsRecord<"invoices">[];
  /** Money of this policy in the trust account. Below zero, others' money paid for it. */
  held: number;
  /** Left to pay to the carrier, for taxes and to the client. Below zero they owe the agency. */
  carrier: number;
  tax: number;
  client: number;
  /** Commission and fees not moved to operating yet. */
  earned: number;
  /** The part of it that can move without touching what is owed to anyone else. */
  available: number;
}
/**
 * Trust money by policy. An invoice and a later return on the same policy settle
 * against each other, so they are judged together.
 */
export function trustPositions(
  invoices: AmsRecord<"invoices">[],
): TrustPosition[] {
  const positions = new Map<string, TrustPosition>();
  for (const invoice of invoices) {
    if (invoice.data.status !== "posted" || invoice.archivedAt) continue;
    const { data } = invoice;
    const position = positions.get(data.policyId) ?? {
      policyId: data.policyId,
      accountId: data.accountId,
      invoices: [],
      held: 0,
      carrier: 0,
      tax: 0,
      client: 0,
      earned: 0,
      available: 0,
    };
    const due = invoiceDue(data);
    const way = data.type === "return" ? -1 : 1;
    position.invoices.push(invoice);
    position.held += invoiceTrust(data);
    position.carrier += way * due.carrier;
    position.tax += way * due.tax;
    // An invoice is owed by the client; a return is owed to them.
    position.client -= way * due.client;
    position.earned += way * due.operating;
    positions.set(data.policyId, position);
  }
  for (const position of positions.values()) {
    const spare =
      position.held -
      Math.max(0, position.carrier) -
      Math.max(0, position.tax) -
      Math.max(0, position.client);
    position.available =
      position.earned < 0
        ? position.earned
        : Math.max(0, Math.min(spare, position.earned));
  }
  return [...positions.values()];
}
/**
 * One transfer of earned commission and fees from trust to operating, split over the
 * invoices it comes from. Returns give back what was moved before, so the parts net to
 * the amount the bank sees: below zero, it goes back to trust. Empty when nothing moves.
 */
export function earnedTransfer(positions: TrustPosition[]) {
  const parts: { invoice: AmsRecord<"invoices">; amountCents: number }[] = [];
  let total = 0;
  for (const position of positions) {
    if (!position.available) continue;
    const returned = position.invoices.filter(
      (invoice) =>
        invoice.data.type === "return" && invoiceDue(invoice.data).operating > 0,
    );
    let left = position.available;
    for (const invoice of returned) {
      const amountCents = invoiceDue(invoice.data).operating;
      parts.push({ invoice, amountCents });
      left += amountCents;
    }
    for (const invoice of position.invoices) {
      if (invoice.data.type === "return" || left <= 0) continue;
      const amountCents = Math.min(left, invoiceDue(invoice.data).operating);
      if (amountCents <= 0) continue;
      parts.push({ invoice, amountCents });
      left -= amountCents;
    }
    total += position.available;
  }
  return { parts, total };
}

type Entry = Journal["entries"][number];
export const debit = (
  ledgerAccount: AmsLedgerAccount,
  amount: number,
): Entry => ({ ledgerAccount, debitCents: amount, creditCents: 0 });
export const credit = (
  ledgerAccount: AmsLedgerAccount,
  amount: number,
): Entry => ({ ledgerAccount, debitCents: 0, creditCents: amount });
/** Net debits, or credits when negative, as entries. Accounts that net to nothing drop out. */
export function entriesFrom(
  amounts: Partial<Record<AmsLedgerAccount, number>>,
): Entry[] {
  return (Object.entries(amounts) as [AmsLedgerAccount, number][])
    .filter(([, amount]) => amount)
    .map(([account, amount]) =>
      amount > 0 ? debit(account, amount) : credit(account, -amount),
    );
}
export const reverseEntries = (entries: Entry[]): Entry[] =>
  entries.map((entry) => ({
    ...entry,
    debitCents: entry.creditCents,
    creditCents: entry.debitCents,
  }));
/** What posting an invoice or return does to each account: net debits. */
export function invoicePosting(
  invoice: Pick<Invoice, "lines" | "commissionCents" | "type">,
): Partial<Record<AmsLedgerAccount, number>> {
  const { premium, tax, fee, total } = invoiceTotals(invoice);
  const way = invoice.type === "return" ? -1 : 1;
  return {
    accounts_receivable: way * total,
    carrier_payable: -way * (premium - invoice.commissionCents),
    tax_payable: -way * tax,
    fee_income: -way * fee,
    commission_income: -way * invoice.commissionCents,
  };
}
const OTHER_SIDE: Record<PaymentParty, AmsLedgerAccount> = {
  client: "accounts_receivable",
  carrier: "carrier_payable",
  tax: "tax_payable",
  operating: "operating_cash",
};
/** What one bank movement does to each account, however many invoices it settles. */
export function movementPosting(
  payments: Pick<Payment, "kind" | "amountCents" | "reversedPaymentId">[],
): Partial<Record<AmsLedgerAccount, number>> {
  const amounts: Partial<Record<AmsLedgerAccount, number>> = {};
  for (const payment of payments) {
    const trust = paymentTrust(payment);
    const other = OTHER_SIDE[paymentParty(payment.kind)];
    amounts.trust_cash = (amounts.trust_cash ?? 0) + trust;
    amounts[other] = (amounts[other] ?? 0) - trust;
  }
  return amounts;
}
/** The amount the carrier still has to pay, or take back, on an expected commission. */
export const commissionRemaining = (
  commission: Pick<
    Commission,
    "expectedCents" | "differenceCents" | "receivedCents"
  >,
) =>
  commission.expectedCents +
  (commission.differenceCents ?? 0) -
  commission.receivedCents;
/** Premium an agency-billed term comes to once a cancellation gave some back. */
export const policyBilled = (
  policy: Pick<
    AmsData<"policies">,
    "premiumCents" | "returnPremiumCents" | "status"
  >,
) =>
  policy.premiumCents -
  (policy.status === "cancelled" ? (policy.returnPremiumCents ?? 0) : 0);

type StatementRow = AmsData<"statements">["rows"][number];
/** What differs between a statement row and the transaction it is matched to. */
export function statementRowDifferences(
  row: Pick<
    StatementRow,
    "transaction" | "transactionDate" | "premiumCents" | "commissionCents"
  >,
  commission: Pick<
    Commission,
    "transaction" | "transactionDate" | "premiumCents" | "expectedCents"
  >,
) {
  const differs: string[] = [];
  const missing: string[] = [];
  for (const [name, stated, expected] of [
    ["transaction type", row.transaction, commission.transaction],
    ["transaction date", row.transactionDate, commission.transactionDate],
    ["premium", row.premiumCents, commission.premiumCents],
  ] as const)
    if (stated == null) missing.push(name);
    else if (stated !== expected) differs.push(name);
  // Commission paid as the premium comes in shows part of the premium at the same rate.
  const part =
    row.premiumCents != null &&
    commission.premiumCents !== 0 &&
    Math.sign(row.premiumCents) === Math.sign(commission.premiumCents) &&
    Math.abs(row.premiumCents) < Math.abs(commission.premiumCents) &&
    Math.abs(
      Math.round(
        (row.premiumCents * commission.expectedCents) / commission.premiumCents,
      ) - row.commissionCents,
    ) <= 1;
  return {
    missing,
    // It is dated when it was paid.
    differs: part
      ? differs.filter((name) => name === "transaction type")
      : differs,
  };
}

/** The producer's rate for a term that starts on a day, or nothing when none is set. */
export function producerRate(
  settings: Pick<AmsData<"accounting">, "producers"> | undefined,
  producerId: string | null,
  date: string,
) {
  return settings?.producers
    .filter(
      (rate) =>
        rate.producerId === producerId && (!rate.from || rate.from <= date),
    )
    .sort((a, b) => (a.from ?? "").localeCompare(b.from ?? ""))
    .at(-1);
}
export interface ProducerShare {
  producerId: string | null;
  shareBps: number;
  /** Set on the transaction itself, not taken from the producer's rate. */
  fixed: boolean;
  /** Commission the agency has received. Below zero it was given back. */
  commissionCents: number;
  /** The producer's share of it, and what no statement has paid yet. */
  earnedCents: number;
  owedCents: number;
}
/**
 * What a producer earned on a direct-bill commission or an agency-bill invoice. It is
 * earned as the carrier pays the agency, and on an invoice once the client has settled
 * it in full. The share is taken of the whole amount, so installments never add up to
 * a cent more or less. The whole term earns the rate it started at, so what a
 * cancellation takes back is what the sale paid.
 */
export function producerShare(
  source: AmsRecord<"commissions"> | AmsRecord<"invoices">,
  policy: AmsRecord<"policies"> | undefined,
  settings: Pick<AmsData<"accounting">, "producers"> | undefined,
): ProducerShare {
  let producerId: string | null, commissionCents: number, date: string;
  let renewal = !!policy?.data.previousPolicyId;
  if (source.kind === "commissions") {
    const { data } = source as AmsRecord<"commissions">;
    ({ producerId, transactionDate: date, receivedCents: commissionCents } = data);
    renewal ||= data.transaction === "renewal";
  } else {
    const { data } = source as AmsRecord<"invoices">;
    // Older invoices don't name a producer. Their policy does.
    producerId =
      data.producerId ??
      (data.producerShareFixed ? null : policy?.data.producerId) ??
      null;
    date = data.issueDate;
    commissionCents =
      data.status === "posted" && invoiceDue(data).client <= 0
        ? (data.type === "return" ? -1 : 1) * data.commissionCents || 0
        : 0;
  }
  const { producerShareBps, producerShareFixed, producerPaidCents } =
    source.data;
  const rate = producerRate(
    settings,
    producerId,
    policy?.data.effectiveDate ?? date,
  );
  const fixed = !!producerShareFixed || producerShareBps > 0;
  const shareBps = !producerId
    ? 0
    : fixed
      ? producerShareBps
      : ((renewal ? rate?.renewalShareBps : rate?.newShareBps) ?? 0);
  const earnedCents = amsBasisPoints(commissionCents, shareBps) || 0;
  return {
    producerId,
    shareBps,
    fixed,
    commissionCents,
    earnedCents,
    owedCents: earnedCents - (producerPaidCents ?? 0),
  };
}
