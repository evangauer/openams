import assert from "node:assert/strict";
import {
  AmsInvoiceSchema,
  AmsPaymentSchema,
  AmsJournalSchema,
} from "@openams/contracts";
import { agencyBill, billCsv } from "../src/features/agency/agency-bill-model";
import type { Book, AmsRecord } from "../src/features/agency/model";

const day = "2026-12-21";
const refs = { accountId: "client", policyId: "policy" };
const invoice = {
  kind: "invoices",
  id: "invoice",
  data: AmsInvoiceSchema.parse({
    ...refs,
    number: "DEMO-1",
    issueDate: "2026-12-02",
    dueDate: "2026-12-20",
    status: "posted",
    commissionCents: 900,
    paidCents: 3000,
    carrierPaidCents: 2000,
    lines: [
      { type: "premium", description: "Premium", amountCents: 9000 },
      { type: "fee", description: "Fee", amountCents: 200 },
      { type: "tax", description: "Tax", amountCents: 500 },
    ],
  }),
} as AmsRecord<"invoices">;
function payment(
  id: string,
  kind: string,
  amountCents: number,
  reversedPaymentId: string | null = null,
) {
  return {
    kind: "payments",
    id,
    data: AmsPaymentSchema.parse({
      accountId: "client",
      invoiceId: "invoice",
      reference: id,
      date: day,
      method: "other",
      kind,
      amountCents,
      reversedPaymentId,
    }),
  } as AmsRecord<"payments">;
}
function journal(
  sourceId: string,
  values: Record<string, number>,
  reversalOf: string | null = null,
  sourceKind = sourceId === "invoice" ? "invoices" : "payments",
) {
  return {
    kind: "journals",
    id: "j-" + sourceId + (reversalOf || ""),
    data: AmsJournalSchema.parse({
      ...refs,
      sourceId,
      sourceKind,
      date: day,
      description: "Fictional posting",
      reversalOf,
      entries: Object.entries(values).map(([ledgerAccount, n]) => ({
        ledgerAccount,
        debitCents: Math.max(n, 0),
        creditCents: Math.max(-n, 0),
      })),
    }),
  } as AmsRecord<"journals">;
}
const lines = {
  accounts_receivable: 9700,
  carrier_payable: -8100,
  commission_income: -900,
  tax_payable: -500,
  fee_income: -200,
};
const post = journal("invoice", lines);
const receipt = payment("receipt", "receipt", 3000);
const payout = payment("payout", "carrier_payment", 2000);
const cash = journal("receipt", {
  trust_cash: 3000,
  accounts_receivable: -3000,
});
const remittance = journal("payout", {
  trust_cash: -2000,
  carrier_payable: 2000,
});
const book: Book = {
  accounts: [
    {
      id: "client",
      data: { name: "Fictional Studio" },
    } as AmsRecord<"accounts">,
  ],
  policies: [
    {
      id: "policy",
      data: {
        number: "TERM-1",
        carrier: "Example Mutual",
        billing: "agency",
        accountId: "client",
      },
    } as AmsRecord<"policies">,
  ],
  invoices: [invoice],
  payments: [receipt, payout],
  journals: [post, cash, remittance],
};
for (const role of ["member", "viewer"] as const)
  assert.equal(agencyBill(book, role, day), null);
assert.equal(agencyBill({ ...book, journals: undefined }, "admin", day), null);
const report = (updates: Book = {}) =>
  agencyBill({ ...book, ...updates }, "accountant", day)!;
const rows = report().rows;
for (const role of ["admin", "manager"] as const)
  assert.deepEqual(agencyBill(book, role, day)?.rows, rows);
assert.deepEqual(rows[0].issues, []);
assert.deepEqual(
  [rows[0].client, rows[0].carrier, rows[0].overdue],
  [6700, 6100, true],
);
assert.equal(
  agencyBill(book, "manager", invoice.data.dueDate)?.rows[0].overdue,
  false,
);
assert.equal(billCsv(rows, day)[1][9], 6700);
assert.deepEqual(
  report({ journals: [post, cash, cash, remittance] }).rows[0].issues,
  ["Check payment journal"],
);
assert.deepEqual(
  report({
    journals: [
      journal("invoice", { ...lines, fee_income: -500, tax_payable: -200 }),
      cash,
      remittance,
    ],
  }).rows[0].issues,
  ["Check invoice journal"],
);
assert.deepEqual(report({ payments: [payout] }).rows[0].issues, [
  "Check receipts",
]);
assert.equal(report({ invoices: [] }).unmatched.length, 5);
assert.equal(
  report({
    journals: [
      post,
      cash,
      remittance,
      journal(
        "direct",
        { operating_cash: 50, commission_receivable: -50 },
        null,
        "commissions",
      ),
    ],
  }).unmatched.length,
  0,
);
const reverse = (p: typeof receipt) => ({
  ...p,
  data: { ...p.data, status: "reversed" as const },
});
const voided: Book = {
  invoices: [
    {
      ...invoice,
      data: {
        ...invoice.data,
        status: "void",
        paidCents: 0,
        carrierPaidCents: 0,
      },
    },
  ],
  payments: [
    reverse(receipt),
    reverse(payout),
    payment("undo-in", "receipt", 3000, "receipt"),
    payment("undo-out", "carrier_payment", 2000, "payout"),
  ],
  journals: [
    post,
    cash,
    remittance,
    journal(
      "undo-in",
      { trust_cash: -3000, accounts_receivable: 3000 },
      "receipt",
    ),
    journal("undo-out", { trust_cash: 2000, carrier_payable: -2000 }, "payout"),
    journal(
      "invoice",
      Object.fromEntries(Object.entries(lines).map(([k, n]) => [k, -n])),
      "invoice",
    ),
  ],
};
const after = report(voided).rows[0];
assert.deepEqual(
  [after.issues, after.client, after.carrier, after.overdue],
  [[], 0, 0, false],
);
assert.deepEqual(
  report({
    ...voided,
    journals: voided.journals!.filter(
      (j) => j !== post && j.id !== "j-invoiceinvoice",
    ),
  }).rows[0].issues,
  ["Check invoice journal"],
);
assert.ok(
  report({
    ...voided,
    payments: voided.payments!.slice(1),
  }).rows[0].issues.includes("Check reversal link"),
);
assert.equal(
  report({
    invoices: [
      {
        ...invoice,
        data: {
          ...invoice.data,
          status: "draft",
          paidCents: 0,
          carrierPaidCents: 0,
        },
      },
    ],
    payments: [],
    journals: [],
  }).rows.length,
  0,
);
console.log(
  "Agency-bill report passed for roles, balances, due dates, journals, voids, reversals, source gaps and export.",
);
