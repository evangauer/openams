import { amsCanRead, type AmsRole } from "@openams/contracts";
import type { AmsRecord, Book } from "./model";

type Invoice = AmsRecord<"invoices">;
type Payment = AmsRecord<"payments">;
type Journal = AmsRecord<"journals">;
type Entries = Partial<
  Record<Journal["data"]["entries"][number]["ledgerAccount"], number>
>;

// Compare each source separately so equal and opposite errors cannot cancel
// across invoices or hide a missing posting paired with a missing reversal.
function matchesPosting(j: Journal, expected: Entries) {
  const amounts = { ...expected };
  for (const e of j.data.entries) {
    const net = e.debitCents - e.creditCents;
    if (amounts[e.ledgerAccount] !== net) return false;
    delete amounts[e.ledgerAccount];
  }
  return Object.values(amounts).every((n) => n === 0);
}

export function agencyBill(book: Book, role: AmsRole, day: string) {
  if (
    !amsCanRead(role, "journals") ||
    !book.invoices ||
    !book.journals ||
    !book.payments
  )
    return null;
  const accounts = new Map(
    (
      [
        ...(book.archivedAccounts ?? []),
        ...(book.accounts ?? []),
      ] as AmsRecord<"accounts">[]
    ).map((a) => [a.id, a.data.name]),
  );
  const policies = new Map(
    ((book.policies ?? []) as AmsRecord<"policies">[]).map((p) => [p.id, p]),
  );
  const postings = new Map<string, Journal[]>();
  const payments = new Map<string, Payment[]>();
  const unmatched: (Journal | Payment)[] = [];
  for (const j of book.journals as Journal[]) {
    const d = j.data;
    if (d.sourceKind !== "invoices" && d.sourceKind !== "payments") continue;
    const key = d.sourceKind + "/" + d.sourceId;
    const list = postings.get(key) ?? [];
    list.push(j);
    postings.set(key, list);
  }
  for (const p of book.payments as Payment[]) {
    const list = payments.get(p.data.invoiceId) ?? [];
    list.push(p);
    payments.set(p.data.invoiceId, list);
  }
  function take(source: Invoice | Payment) {
    const key = source.kind + "/" + source.id;
    const entries = postings.get(key) ?? [];
    postings.delete(key);
    return entries;
  }
  const rows = [];
  for (const invoice of book.invoices as Invoice[]) {
    const d = invoice.data;
    const journals = take(invoice);
    const items = payments.get(invoice.id) ?? [];
    payments.delete(invoice.id);
    if (
      d.status === "draft" &&
      !journals.length &&
      !items.length &&
      !d.paidCents &&
      !d.carrierPaidCents
    )
      continue;
    const issues = new Set<string>();
    const policy = policies.get(d.policyId);
    if (
      !policy ||
      policy.data.billing !== "agency" ||
      policy.data.accountId !== d.accountId
    )
      issues.add("Check agency-bill policy");
    const totals = { premium: 0, tax: 0, fee: 0 };
    for (const line of d.lines) totals[line.type] += line.amountCents;
    const gross = totals.premium + totals.tax + totals.fee;
    const net = totals.premium - d.commissionCents;
    const posted = d.status === "posted";
    const client = posted ? gross - d.paidCents : 0;
    const carrier = posted ? net - d.carrierPaidCents : 0;
    const expected: Entries = {
      accounts_receivable: gross,
      carrier_payable: -net,
      tax_payable: -totals.tax,
      fee_income: -totals.fee,
      commission_income: -d.commissionCents,
    };
    const originals = journals.filter((j) => !j.data.reversalOf);
    const voids = journals.filter((j) => j.data.reversalOf === invoice.id);
    if (
      net < 0 ||
      d.status === "draft" ||
      originals.length !== 1 ||
      voids.length !== (posted ? 0 : 1) ||
      journals.length !== originals.length + voids.length ||
      journals.some(
        (j) =>
          j.data.accountId !== d.accountId ||
          j.data.policyId !== d.policyId ||
          !matchesPosting(
            j,
            j.data.reversalOf
              ? Object.fromEntries(
                  Object.entries(expected).map(([key, n]) => [key, -n]),
                )
              : expected,
          ),
      )
    )
      issues.add("Check invoice journal");
    let receipts = 0,
      paid = 0;
    const source = new Map(items.map((p) => [p.id, p.data]));
    const reversed = new Set<string>();
    for (const item of items) {
      const p = item.data;
      const amount = p.reversedPaymentId ? -p.amountCents : p.amountCents;
      if (p.reversedPaymentId) {
        const original = source.get(p.reversedPaymentId);
        if (
          !original ||
          original.reversedPaymentId ||
          original.status !== "reversed" ||
          original.amountCents !== p.amountCents ||
          original.kind !== p.kind ||
          original.date > p.date ||
          reversed.has(p.reversedPaymentId)
        )
          issues.add("Check reversal link");
        reversed.add(p.reversedPaymentId);
      }
      if (p.kind === "receipt") receipts += amount;
      else if (p.kind === "carrier_payment") paid += amount;
      else issues.add("Check payment type");
      const lines = take(item);
      const entry = lines[0]?.data;
      if (
        lines.length !== 1 ||
        p.accountId !== d.accountId ||
        entry.accountId !== p.accountId ||
        entry.date !== p.date ||
        entry.reversalOf !== p.reversedPaymentId ||
        !matchesPosting(
          lines[0],
          p.kind === "receipt"
            ? { accounts_receivable: -amount, trust_cash: amount }
            : { carrier_payable: amount, trust_cash: -amount },
        )
      )
        issues.add("Check payment journal");
    }
    if (
      items.some((p) => (p.data.status === "reversed") !== reversed.has(p.id))
    )
      issues.add("Check reversal link");
    if (
      receipts !== d.paidCents ||
      receipts < 0 ||
      client < 0 ||
      (!posted && receipts)
    )
      issues.add("Check receipts");
    if (
      paid !== d.carrierPaidCents ||
      paid < 0 ||
      carrier < 0 ||
      (!posted && paid)
    )
      issues.add("Check carrier payments");
    rows.push({
      invoice,
      items,
      account: accounts.get(d.accountId) || "Unknown account",
      policy: policy?.data.number,
      carrierName: policy?.data.carrier,
      client,
      carrier,
      receipts,
      paid,
      overdue: client > 0 && d.dueDate < day,
      issues: [...issues],
    });
  }
  for (const list of payments.values()) unmatched.push(...list);
  for (const list of postings.values()) unmatched.push(...list);
  rows.sort(
    (a, b) =>
      Number(!!b.issues.length) - Number(!!a.issues.length) ||
      a.invoice.data.dueDate.localeCompare(b.invoice.data.dueDate),
  );
  return { rows, unmatched };
}
export type BillRow = NonNullable<
  ReturnType<typeof agencyBill>
>["rows"][number];
export function billCsv(rows: BillRow[], day: string) {
  return [
    [
      "As of",
      "Invoice ID",
      "Invoice",
      "Status",
      "Account",
      "Policy",
      "Carrier",
      "Client due date",
      "Client overdue",
      "Client balance (cents)",
      "Carrier payable (cents)",
      "Net receipts (cents)",
      "Net carrier payments (cents)",
      "Checks",
    ],
    ...rows.map((r) => [
      day,
      r.invoice.id,
      r.invoice.data.number,
      r.invoice.data.status,
      r.account,
      r.policy,
      r.carrierName,
      r.invoice.data.dueDate,
      r.overdue ? "yes" : "no",
      r.client,
      r.carrier,
      r.receipts,
      r.paid,
      r.issues.join(" / "),
    ]),
  ];
}
