import assert from "node:assert/strict";
import {
  AmsAccountSchema,
  AmsAccountingSchema,
  AmsCommissionSchema,
  AmsInvoiceSchema,
  AmsPaymentSchema,
  AmsPolicySchema,
  AmsProducerPaySchema,
  type AmsData,
  type AmsKind,
} from "@openams/contracts";
import {
  balanceCsv,
  lineParts,
  paySets,
  producerBalances,
  producerTotals,
  rateText,
  statementCsv,
  statementNumber,
  type PayLine,
} from "../src/features/agency/producer-model";
import { csvText } from "../src/features/agency/csv-export";
import type { AmsMember, AmsRecord, Book } from "../src/features/agency/model";

const made = <K extends AmsKind>(kind: K, id: string, data: AmsData<K>) =>
  ({
    kind,
    id,
    version: id.padEnd(64, "0"),
    createdAt: "2026-11-02T12:00:00.000Z",
    archivedAt: null,
    data,
  }) as AmsRecord<K>;
const members = [
  { id: "pat", name: "Fictional Pat", active: true },
  { id: "lee", name: "Fictional Lee", active: true },
] as AmsMember[];
const policy = (id: string, more: Partial<AmsData<"policies">> = {}) =>
  made(
    "policies",
    id,
    AmsPolicySchema.parse({
      accountId: "north",
      number: `DEMO-${id}`,
      line: "General liability",
      carrier: "Example Mutual",
      effectiveDate: "2026-11-01",
      expirationDate: "2027-11-01",
      status: "active",
      billing: "agency",
      premiumCents: 1_000_000,
      producerId: "pat",
      ...more,
    }),
  );
const invoice = (id: string, more: Partial<AmsData<"invoices">>, premium: number, fee = 0) =>
  made(
    "invoices",
    id,
    AmsInvoiceSchema.parse({
      accountId: "north",
      policyId: "one",
      number: id,
      issueDate: "2026-11-02",
      dueDate: "2026-11-02",
      status: "posted",
      postingDate: "2026-11-02",
      producerId: "pat",
      lines: [
        { type: "premium", description: "Premium", amountCents: premium },
        ...(fee ? [{ type: "fee", description: "Fee", amountCents: fee }] : []),
      ],
      ...more,
    }),
  );
const payment = (
  id: string,
  invoiceId: string,
  kind: AmsData<"payments">["kind"],
  amountCents: number,
  date: string,
) =>
  made(
    "payments",
    id,
    AmsPaymentSchema.parse({
      accountId: "north",
      invoiceId,
      kind,
      amountCents,
      date,
      method: "check",
      reference: id,
    }),
  );
const commission = (id: string, more: Partial<AmsData<"commissions">>) =>
  made(
    "commissions",
    id,
    AmsCommissionSchema.parse({
      accountId: "north",
      policyId: "two",
      carrier: "Example Mutual",
      transaction: "new_business",
      transactionDate: "2026-11-01",
      premiumCents: 600_000,
      expectedCents: 60_000,
      producerId: "pat",
      ...more,
    }),
  );
const receipt = (commissionId: string, cents: number, date: string) =>
  made("journals", `receipt-${commissionId}-${date}`, {
    date,
    description: "Direct-bill commission",
    accountId: "north",
    policyId: "two",
    sourceKind: "commissions",
    sourceId: commissionId,
    reversalOf: null,
    entries: [
      { ledgerAccount: "operating_cash", debitCents: cents, creditCents: 0 },
      { ledgerAccount: "commission_income", debitCents: 0, creditCents: cents },
    ],
  } as AmsData<"journals">);
const accounting = made(
  "accounting",
  "agency",
  AmsAccountingSchema.parse({
    producers: [{ producerId: "pat", newShareBps: 4_000, renewalShareBps: 2_500 }],
  }),
);
// The fictional month: $1,200 and $480 back on agency bill, $540 on direct bill.
const month: Book = {
  accounts: [
    made(
      "accounts",
      "north",
      AmsAccountSchema.parse({ name: "Fictional North", type: "business" }),
    ),
  ],
  policies: [policy("one"), policy("two", { billing: "direct" })],
  accounting: [accounting],
  invoices: [
    invoice("INV-1", { commissionCents: 120_000, paidCents: 1_015_000 }, 1_000_000, 15_000),
    invoice(
      "RET-1",
      {
        type: "return",
        commissionCents: 48_000,
        paidCents: 400_000,
        issueDate: "2026-11-25",
        postingDate: "2026-11-25",
      },
      400_000,
    ),
  ],
  payments: [
    payment("p1", "INV-1", "receipt", 500_000, "2026-11-05"),
    payment("p2", "INV-1", "receipt", 515_000, "2026-11-20"),
    payment("p3", "RET-1", "refund", 400_000, "2026-11-25"),
  ],
  commissions: [
    commission("c1", { receivedCents: 54_000, differenceCents: -6_000, status: "reconciled" }),
  ],
  journals: [receipt("c1", 54_000, "2026-11-28")],
};
const owed = (book: Book, through: string) =>
  producerBalances(book, members, through).find((one) => one.producerId === "pat");
assert.equal(owed(month, "2026-11-30")?.owedCents, 50_400);
assert.deepEqual(
  owed(month, "2026-11-30")?.lines.map((line) => [line.what, line.amountCents]),
  [
    ["Invoice INV-1", 48_000],
    ["Return RET-1", -19_200],
    ["New business", 21_600],
  ],
);
// Each day owes what had been settled by then, and nothing before a client pays in full.
for (const [day, cents] of [
  ["2026-11-19", undefined],
  ["2026-11-20", 48_000],
  ["2026-11-25", 28_800],
  ["2026-11-28", 50_400],
] as const)
  assert.equal(owed(month, day)?.owedCents, cents, day);
// What was settled then and taken back since is not owed any more.
const bounced: Book = {
  ...month,
  invoices: [invoice("INV-1", { commissionCents: 120_000, paidCents: 500_000 }, 1_000_000, 15_000)],
  payments: [
    ...(month.payments as AmsRecord<"payments">[]).slice(0, 2),
    {
      ...payment("p4", "INV-1", "receipt", 515_000, "2026-12-02"),
      data: {
        ...payment("p4", "INV-1", "receipt", 515_000, "2026-12-02").data,
        reversedPaymentId: "p2",
      },
    },
  ],
  commissions: [],
  journals: [],
};
assert.equal(owed(bounced, "2026-11-30"), undefined);
// Already on a statement: only the rest is owed, at the share it was paid.
const part: Book = {
  ...month,
  invoices: [],
  commissions: [
    commission("c1", {
      receivedCents: 54_000,
      producerPaidCents: 20_000,
      producerShareBps: 4_000,
      producerShareFixed: true,
    }),
  ],
};
assert.equal(owed(part, "2026-11-30")?.owedCents, 1_600);

// Commission nobody is paid for is named, not lost.
const others = producerBalances(
  {
    ...month,
    commissions: [
      commission("c2", { producerId: null, receivedCents: 1_000 }),
      commission("c3", { producerId: "lee", receivedCents: 2_000 }),
      commission("c4", { producerId: "gone", receivedCents: 3_000, producerShareFixed: true }),
    ],
    invoices: [],
    journals: [],
  },
  members,
  "2026-11-30",
);
assert.deepEqual(
  others.map((one) => [one.name, one.owedCents, one.unratedCents]),
  [
    ["Fictional Lee", 0, 2_000],
    ["No producer", 0, 1_000],
  ],
);
assert.equal(rateText(accounting.data, "pat", "2026-11-01"), "40% new · 25% renewal");
assert.equal(rateText(accounting.data, "lee", "2026-11-01"), "");
assert.deepEqual(
  producerTotals(month, members).map(([id, row]) => [id, row.commission, row.share, row.owed]),
  [["pat", 126_000, 50_400, 50_400]],
);

// A long list becomes statements that each come to something.
const lines = Array.from(
  { length: 230 },
  (_, index) =>
    ({
      source: { id: `s${index}`, kind: "commissions" },
      amountCents: index < 30 ? -4_000 : 1_000,
    }) as PayLine,
);
const sets = paySets(lines);
assert.equal(sets.length, 3);
assert.ok(sets.every((set) => set.lines.length <= 100));
assert.equal(
  sets.reduce((sum, set) => sum + set.total, 0),
  80_000,
);
assert.ok(sets.every((set) => set.total > 0), sets.map((set) => set.total).join());
assert.equal(new Set(sets.flatMap((set) => set.lines)).size, 230);

const statement = made(
  "producerpay",
  "st1",
  AmsProducerPaySchema.parse({
    producerId: "pat",
    producerName: "Fictional Pat",
    number: "2026-11 Fictional Pat",
    through: "2026-11-30",
    date: "2026-11-30",
    lines: [
      {
        kind: "invoices",
        recordId: "RET-1",
        accountId: "north",
        policyId: "one",
        description: "A · 1 · return RET-1",
        commissionCents: -48_000,
        shareBps: 4_000,
        amountCents: -19_200,
      },
    ],
    totalCents: 0,
  }),
);
assert.deepEqual(lineParts("A · 1 · return RET-1"), ["A · 1", "return RET-1"]);
assert.equal(statementNumber(month, "Fictional Pat", "2026-11-30"), "2026-11 Fictional Pat");
assert.equal(
  statementNumber({ ...month, producerpay: [statement] }, "Fictional Pat", "2026-11-30"),
  "2026-11 Fictional Pat 2",
);
// Amounts below zero stay numbers in the file. Text that starts like a formula doesn't run.
assert.ok(
  csvText(statementCsv(month, statement)).includes(
    '"Fictional North","A · 1","return RET-1","-480","40%","-192"',
  ),
);
assert.ok(csvText([["=1+1", -5]]).includes(`"'=1+1","-5"`));
assert.equal(balanceCsv(owed(month, "2026-11-30")!, "2026-11-30").at(-1)?.at(-1), 504);
console.log("producer pay checks passed");
