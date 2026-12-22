import {
  SETTLED,
  amsCanRead,
  invoiceDue,
  invoiceOwes,
  invoicePosting,
  movementPosting,
  paymentKind,
  paymentParty,
  type AmsRole,
  type PaymentParty,
} from "@openams/contracts";
import { sameAccount } from "./account-identity-model";
import type { AmsRecord, Book } from "./model";

type Invoice = AmsRecord<"invoices">;
type Payment = AmsRecord<"payments">;
type Journal = AmsRecord<"journals">;
type Entries = Partial<
  Record<Journal["data"]["entries"][number]["ledgerAccount"], number>
>;
const parties = Object.keys(SETTLED) as PaymentParty[];

// Compare each source separately so equal and opposite errors cannot cancel
// across invoices or hide a missing posting paired with a missing reversal.
function matchesPosting(j: Journal, expected: Entries, way: 1 | -1 = 1) {
  const amounts = { ...expected };
  for (const e of j.data.entries) {
    const net = way * (e.debitCents - e.creditCents);
    if (amounts[e.ledgerAccount] !== net) return false;
    delete amounts[e.ledgerAccount];
  }
  return Object.values(amounts).every((n) => !n);
}
/** What a payment settled, in the direction of its invoice or return. */
export function settledBy({ data }: Payment, invoice: Invoice) {
  const back = data.kind === "refund" && invoice.data.type !== "return";
  return (back !== !!data.reversedPaymentId ? -1 : 1) * data.amountCents;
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
  const movements = new Map<string, Payment[]>();
  const unmatched: (Journal | Payment)[] = [];
  const add = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const j of book.journals as Journal[])
    if (["invoices", "payments"].includes(j.data.sourceKind))
      add(postings, `${j.data.sourceKind}/${j.data.sourceId}`, j);
  for (const p of book.payments as Payment[]) {
    add(payments, p.data.invoiceId, p);
    add(movements, p.data.movement?.id ?? p.id, p);
  }
  function take(source: Pick<Invoice | Payment, "kind" | "id">) {
    const key = source.kind + "/" + source.id;
    const entries = postings.get(key) ?? [];
    postings.delete(key);
    return entries;
  }
  // One bank movement has one journal, however many invoices it settled.
  const checked = new Map<string, boolean>();
  function movementMatches(payment: Payment) {
    const { movement } = payment.data;
    const id = movement?.id ?? payment.id;
    const known = checked.get(id);
    if (known !== undefined) return known;
    const parts = movements.get(id)!;
    const journals = take({
      kind: "payments",
      id: movement ? `${movement.id}-1` : payment.id,
    });
    const [first] = [...parts].sort(
      (a, b) => (a.data.movement?.part ?? 1) - (b.data.movement?.part ?? 1),
    );
    const posting = movementPosting(parts.map((part) => part.data));
    const moved = Object.values(posting).some(Boolean);
    const entry = journals[0]?.data;
    const matches =
      parts.length === (movement?.parts ?? 1) &&
      (movement === undefined ||
        movement.netCents === (posting.trust_cash ?? 0)) &&
      // A credit applied to an invoice moves nothing and posts nothing.
      (moved
        ? journals.length === 1 &&
          entry.date === first.data.date &&
          entry.reversalOf === first.data.reversedPaymentId &&
          parts.every(
            (part) =>
              part.data.date === entry.date &&
              (!entry.accountId ||
                sameAccount(book, part.data.accountId, entry.accountId)),
          ) &&
          matchesPosting(journals[0], posting)
        : !journals.length);
    checked.set(id, matches);
    return matches;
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
      !parties.some((party) => d[SETTLED[party]])
    )
      continue;
    const issues = new Set<string>();
    const policy = policies.get(d.policyId);
    if (
      !policy ||
      policy.data.billing !== "agency" ||
      !sameAccount(book, policy.data.accountId, d.accountId)
    )
      issues.add("Check agency-bill policy");
    const posted = d.status === "posted";
    const back = d.type === "return";
    const due = invoiceDue(d);
    const expected = invoicePosting(d);
    const originals = journals.filter((j) => !j.data.reversalOf);
    const voids = journals.filter((j) => j.data.reversalOf === invoice.id);
    if (
      invoiceOwes(d).carrier < 0 ||
      d.status === "draft" ||
      originals.length !== 1 ||
      voids.length !== (posted ? 0 : 1) ||
      journals.length !== originals.length + voids.length ||
      journals.some(
        (j) =>
          !sameAccount(book, j.data.accountId, d.accountId) ||
          j.data.policyId !== d.policyId ||
          !matchesPosting(j, expected, j.data.reversalOf ? -1 : 1),
      )
    )
      issues.add("Check invoice journal");
    const settled = { client: 0, carrier: 0, tax: 0, operating: 0 };
    const source = new Map(items.map((p) => [p.id, p.data]));
    const reversed = new Set<string>();
    for (const item of items) {
      const p = item.data;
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
      const party = paymentParty(p.kind);
      if (p.kind !== "refund" && paymentKind(party, d.type, 1) !== p.kind)
        issues.add("Check payment type");
      settled[party] += settledBy(item, invoice);
      if (
        !movementMatches(item) ||
        !sameAccount(book, p.accountId, d.accountId)
      )
        issues.add("Check payment journal");
    }
    if (
      items.some((p) => (p.data.status === "reversed") !== reversed.has(p.id))
    )
      issues.add("Check reversal link");
    for (const party of parties)
      if (
        settled[party] !== (d[SETTLED[party]] ?? 0) ||
        settled[party] < 0 ||
        // A client may overpay an invoice; nobody else is paid more than they are owed.
        (due[party] < 0 && (party !== "client" || back)) ||
        (!posted && settled[party])
      )
        issues.add(
          {
            client: "Check receipts",
            carrier: "Check carrier payments",
            tax: "Check tax payments",
            operating: "Check transfers to operating",
          }[party],
        );
    // Below zero it runs back: to the client, or from the carrier.
    const net = (cents: number) => (back ? -cents : cents) || 0;
    rows.push({
      invoice,
      items,
      account: accounts.get(d.accountId) || "Unknown account",
      policy: policy?.data.number,
      carrierName: policy?.data.carrier,
      client: net(due.client),
      carrier: net(due.carrier),
      tax: net(due.tax),
      operating: net(due.operating),
      receipts: net(settled.client),
      paid: net(settled.carrier),
      overdue: !back && due.client > 0 && d.dueDate < day,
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
      "Type",
      "Status",
      "Account",
      "Policy",
      "Carrier",
      "Client due date",
      "Client overdue",
      "Client balance (cents)",
      "Carrier payable (cents)",
      "Tax payable (cents)",
      "Commission and fees in trust (cents)",
      "Net receipts (cents)",
      "Net carrier payments (cents)",
      "Checks",
    ],
    ...rows.map((r) => [
      day,
      r.invoice.id,
      r.invoice.data.number,
      r.invoice.data.type ?? "invoice",
      r.invoice.data.status,
      r.account,
      r.policy,
      r.carrierName,
      r.invoice.data.dueDate,
      r.overdue ? "yes" : "no",
      r.client,
      r.carrier,
      r.tax,
      r.operating,
      r.receipts,
      r.paid,
      r.issues.join(" / "),
    ]),
  ];
}
