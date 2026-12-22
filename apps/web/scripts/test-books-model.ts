import assert from "node:assert/strict";
import {
  AmsAccountSchema,
  AmsInvoiceSchema,
  AmsPolicySchema,
  earnedTransfer,
  type AmsData,
} from "@openams/contracts";
import {
  applyAmount,
  draftFor,
  nextInvoiceNumber,
  openItems,
  openPayees,
  paymentParts,
  toBill,
  transferSets,
  trustAfter,
  trustSummary,
} from "../src/features/agency/books-model";
import type { AmsRecord, Book } from "../src/features/agency/model";

const made = (id: string, createdAt = "2026-12-01T12:00:00.000Z") => ({
  id,
  version: id.padEnd(64, "0"),
  createdAt,
  archivedAt: null,
});
const account = (id: string, name: string) =>
  ({
    ...made(id),
    kind: "accounts",
    data: AmsAccountSchema.parse({ name, type: "business" }),
  }) as AmsRecord<"accounts">;
const policy = (
  id: string,
  more: Partial<AmsData<"policies">> = {},
  createdAt?: string,
) =>
  ({
    ...made(id, createdAt),
    kind: "policies",
    data: AmsPolicySchema.parse({
      accountId: "north",
      number: `DEMO-${id}`,
      line: "General liability",
      carrier: "Example Mutual",
      effectiveDate: "2026-12-01",
      expirationDate: "2027-12-01",
      status: "active",
      billing: "agency",
      premiumCents: 1_000_000,
      taxCents: 30_000,
      feeCents: 15_000,
      commissionBps: 1200,
      ...more,
    }),
  }) as AmsRecord<"policies">;
const invoice = (
  id: string,
  more: Partial<AmsData<"invoices">> = {},
  premium = 1_000_000,
  tax = 30_000,
  fee = 15_000,
) =>
  ({
    ...made(id),
    kind: "invoices",
    data: AmsInvoiceSchema.parse({
      accountId: "north",
      policyId: "one",
      number: id,
      issueDate: "2026-12-01",
      dueDate: "2026-12-10",
      status: "posted",
      commissionCents: Math.round(premium * 0.12),
      lines: [
        { type: "premium", description: "Premium", amountCents: premium },
        ...(tax ? [{ type: "tax", description: "Tax", amountCents: tax }] : []),
        ...(fee ? [{ type: "fee", description: "Fee", amountCents: fee }] : []),
      ],
      ...more,
    }),
  }) as AmsRecord<"invoices">;
const accounts = [
  account("north", "Fictional North"),
  account("south", "Fictional South"),
];
const book = (parts: Partial<Book>): Book => ({
  accounts,
  policies: [policy("one"), policy("two", { accountId: "south" })],
  ...parts,
});

// Open balances run the way money usually does; a return runs back.
const first = invoice("INV-1001");
const back = invoice("INV-1002", { type: "return" }, 400_000, 0, 0);
const other = invoice("INV-1003", {
  accountId: "south",
  policyId: "two",
  dueDate: "2026-12-05",
});
const open = book({ invoices: [first, back, other] });
const clients = openItems(open, "client");
assert.deepEqual(
  clients.map((item) => [item.invoice.id, item.due]),
  [
    ["INV-1003", 1_045_000],
    ["INV-1001", 1_045_000],
    ["INV-1002", -400_000],
  ],
);
assert.deepEqual(
  openPayees(clients).map((payee) => [payee.name, payee.due, payee.count]),
  [
    ["Fictional North", 645_000, 2],
    ["Fictional South", 1_045_000, 1],
  ],
);
assert.deepEqual(
  openPayees(openItems(open, "carrier")).map((payee) => [payee.name, payee.due]),
  [["Example Mutual", 880_000 * 2 - 352_000]],
);
// An MGA is paid in place of its carrier.
assert.deepEqual(
  openPayees(
    openItems(
      book({
        policies: [policy("one", { mga: "Sample MGA" })],
        invoices: [first],
      }),
      "carrier",
    ),
  ).map((payee) => payee.name),
  ["Sample MGA"],
);
// The exact net settles everything; anything else goes to the oldest invoices.
const north = clients.filter((item) => item.payee.id === "north");
assert.deepEqual(applyAmount(north, 645_000), {
  applied: { "INV-1001": 1_045_000, "INV-1002": -400_000 },
  left: 0,
});
assert.deepEqual(applyAmount(north, 500_000), {
  applied: { "INV-1001": 500_000 },
  left: 0,
});
assert.deepEqual(applyAmount(clients, 2_100_000), {
  applied: { "INV-1003": 1_045_000, "INV-1001": 1_045_000 },
  left: 10_000,
});
assert.deepEqual(applyAmount(north, 0), { applied: {}, left: 0 });
// A return's part is sent in its own direction.
assert.deepEqual(
  paymentParts(north, applyAmount(north, 645_000).applied).map((part) => [
    part.invoiceId,
    part.amountCents,
  ]),
  [
    ["INV-1001", 1_045_000],
    ["INV-1002", 400_000],
  ],
);

// Paying a carrier before the client has paid leaves that policy short.
const paid = book({
  invoices: [
    { ...first, data: { ...first.data, paidCents: 1_045_000 } },
    other,
  ],
});
const trust = trustSummary(paid);
assert.deepEqual(
  [trust.held, trust.receivable, trust.carrier, trust.tax, trust.available],
  [1_045_000, 1_045_000, 1_760_000, 60_000, 135_000],
);
const carrier = openItems(paid, "carrier");
const both = trustAfter(
  paid,
  "carrier",
  paymentParts(carrier, applyAmount(carrier, 1_760_000).applied),
);
assert.deepEqual(
  [both.moved, both.balance, both.short],
  [
    -1_760_000,
    -715_000,
    [{ policyId: "two", policy: "DEMO-two", cents: 880_000 }],
  ],
);
// Commission left in trust covers what was paid ahead for another policy first.
const ahead = trustSummary(
  book({
    invoices: [
      { ...first, data: { ...first.data, paidCents: 1_045_000 } },
      { ...other, data: { ...other.data, carrierPaidCents: 100_000 } },
    ],
  }),
);
assert.deepEqual(
  [ahead.available, ahead.movable, ahead.short.map((p) => p.held)],
  [135_000, 35_000, [-100_000]],
);
const funded = carrier.filter((item) => item.invoice.id === "INV-1001");
assert.deepEqual(
  trustAfter(
    paid,
    "carrier",
    paymentParts(funded, applyAmount(funded, 880_000).applied),
  ).short,
  [],
);

// Earned money moves policy by policy, and comes back after a return.
assert.deepEqual(
  transferSets(trust.positions).map((set) => [
    set.total,
    set.parts.map((part) => [part.invoiceId, part.amountCents]),
  ]),
  [[135_000, [["INV-1001", 135_000]]]],
);
const moved = { ...first.data, paidCents: 1_045_000, transferredCents: 135_000 };
const returned = trustSummary(
  book({ invoices: [{ ...first, data: moved }, back] }),
);
assert.equal(returned.available, -48_000);
assert.deepEqual(
  earnedTransfer(returned.positions).parts.map((part) => [
    part.invoice.id,
    part.amountCents,
  ]),
  [["INV-1002", 48_000]],
);
assert.equal(transferSets(returned.positions)[0].total, -48_000);
const many = Array.from({ length: 120 }, (_, index) =>
  invoice(`N-${index}`, { policyId: `p-${index}`, paidCents: 1_045_000 }),
);
assert.deepEqual(
  transferSets(trustSummary(book({ invoices: many })).positions).map(
    (set) => set.parts.length,
  ),
  [50, 50, 20],
);

// Terms whose invoices don't add up, with the invoice or return they need.
const bills = (parts: Partial<Book>) =>
  toBill(book(parts)).map((item) => [
    item.policy.id,
    item.need,
    item.premiumCents,
  ]);
assert.deepEqual(bills({ invoices: [first] }), [["two", "invoice", 1_000_000]]);
assert.deepEqual(
  bills({
    policies: [
      policy("one", {
        status: "cancelled",
        cancellationDate: "2026-12-20",
        returnPremiumCents: 400_000,
      }),
    ],
    invoices: [first],
  }),
  [["one", "return", 400_000]],
);
assert.deepEqual(
  bills({
    policies: [
      policy("one", {
        status: "cancelled",
        cancellationDate: "2026-12-20",
        returnPremiumCents: 400_000,
      }),
    ],
    invoices: [first, back],
  }),
  [],
);
assert.deepEqual(
  bills({
    policies: [
      policy("one", { status: "cancelled", cancellationDate: "2026-12-20" }),
      // Never invoiced here, so there is nothing to give back.
      policy("two", { status: "cancelled", cancellationDate: "2026-12-20" }),
      // Entered months after it began: billed before it came here.
      policy("old", { effectiveDate: "2026-06-01" }),
      policy("draft", { status: "draft" }),
      policy("direct", { billing: "direct" }),
    ],
    invoices: [first],
  }),
  [["one", "unknown", 0]],
);
const [needed] = toBill(book({ policies: [policy("one")] }));
const draft = draftFor(open, needed, "2026-12-22");
assert.deepEqual(
  [draft.number, draft.type, draft.commissionCents, draft.lines],
  [
    "INV-1004",
    "invoice",
    120_000,
    [
      {
        type: "premium",
        description: "General liability premium",
        amountCents: 1_000_000,
      },
      { type: "tax", description: "Taxes", amountCents: 30_000 },
      { type: "fee", description: "Agency fee", amountCents: 15_000 },
    ],
  ],
);
assert.ok(AmsInvoiceSchema.safeParse(draft).success);
// An endorsement bills its own premium, without the first invoice's taxes and fee.
const [more] = toBill(
  book({
    policies: [policy("one", { premiumCents: 1_100_000 })],
    invoices: [first],
  }),
);
assert.deepEqual(
  draftFor(open, more, "2026-12-22").lines!.map((line) => line.amountCents),
  [100_000],
);
assert.equal(nextInvoiceNumber({}), "INV-1001");
assert.equal(
  nextInvoiceNumber({ invoices: [invoice("2026-0099")] }),
  "2026-0100",
);
console.log(
  "PASS books: open balances, applying amounts, trust shortfalls, transfers both ways and what is left to invoice.",
);
