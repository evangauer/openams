import assert from "node:assert/strict";
import {
  AmsCommissionSchema,
  AmsPolicySchema,
  AmsStatementSchema,
  type AmsData,
} from "@openams/contracts";
import {
  parseStatementCsv,
  splitStatement,
} from "../src/features/agency/statement-csv";
import { reviewStatement } from "../src/features/agency/statement-model";
import type { AmsRecord, Book } from "../src/features/agency/model";

const policy = (id: string, more: Partial<AmsData<"policies">> = {}) =>
  ({
    kind: "policies",
    id,
    data: AmsPolicySchema.parse({
      accountId: "client",
      number: `DEMO-${id}`,
      line: "Auto",
      carrier: "Example Mutual",
      effectiveDate: "2026-11-01",
      expirationDate: "2027-11-01",
      status: "active",
      premiumCents: 600_000,
      commissionBps: 1000,
      ...more,
    }),
  }) as AmsRecord<"policies">;
const commission = (
  id: string,
  policyId: string,
  expectedCents: number,
  more: Partial<AmsData<"commissions">> = {},
) =>
  ({
    kind: "commissions",
    id,
    version: id.padEnd(64, "0"),
    data: AmsCommissionSchema.parse({
      accountId: "client",
      policyId,
      carrier: "Example Mutual",
      transaction: "new_business",
      transactionDate: "2026-11-01",
      premiumCents: expectedCents * 10,
      expectedCents,
      ...more,
    }),
  }) as AmsRecord<"commissions">;
type Row = Partial<AmsData<"statements">["rows"][number]>;
const statement = (rows: Row[]) =>
  ({
    kind: "statements",
    id: "statement",
    data: AmsStatementSchema.parse({
      carrier: "EXAMPLE MUTUAL",
      reference: "NOV",
      statementDate: "2026-11-30",
      sourceSha256: "a".repeat(64),
      rows: rows.map((row, index) => ({
        id: `row-${index}`,
        effectiveDate: "2026-11-01",
        transactionDate: "2026-11-01",
        transaction: "new_business",
        premiumCents: 600_000,
        commissionCents: 60_000,
        ...row,
      })),
    }),
  }) as AmsRecord<"statements">;
const book: Book = {
  policies: [
    policy("A"),
    policy("B"),
    policy("agency", { billing: "agency" }),
    policy("done"),
  ],
  commissions: [
    commission("a-new", "A", 60_000),
    commission("b-new", "B", 60_000),
    commission("b-more", "B", 5_000, {
      transaction: "endorsement",
      transactionDate: "2026-11-15",
    }),
    commission("done-new", "done", 60_000, {
      receivedCents: 60_000,
      status: "reconciled",
      hasReceipts: true,
    }),
  ],
};
const fits = (rows: Row[]) =>
  reviewStatement(statement(rows), book).map((item) => [
    item.fit,
    item.best?.commission.id,
  ]);
assert.deepEqual(
  fits([
    { policyNumber: "demo a" },
    // The same money twice is not expected twice.
    { policyNumber: "DEMO-A" },
    {
      policyNumber: "DEMO-B",
      transaction: "endorsement",
      transactionDate: "2026-11-15",
      premiumCents: 50_000,
      commissionCents: 5_000,
    },
    { policyNumber: "DEMO-done" },
    { policyNumber: "DEMO-agency" },
    { policyNumber: "DEMO-Z" },
    { policyNumber: "DEMO-A", effectiveDate: "2025-11-01" },
  ]),
  [
    ["agrees", "a-new"],
    ["new", undefined],
    ["agrees", "b-more"],
    ["new", undefined],
    ["unknown", undefined],
    ["unknown", undefined],
    ["unknown", undefined],
  ],
);
// Nine percent instead of ten: the amount needs a person, whatever else agrees.
const [short] = reviewStatement(
  statement([{ policyNumber: "DEMO-A", commissionCents: 54_000 }]),
  book,
);
assert.deepEqual(
  [short.fit, short.best?.remaining, short.best?.differs],
  ["differs", 60_000, []],
);
// A tenth of the premium at the same rate is an installment, month after month.
assert.deepEqual(
  fits(
    [1, 2].map(() => ({
      policyNumber: "DEMO-A",
      transactionDate: "2026-11-20",
      premiumCents: 60_000,
      commissionCents: 6_000,
    })),
  ),
  [
    ["agrees", "a-new"],
    ["agrees", "a-new"],
  ],
);
// Details left out: the exact amount is offered for review, never as agreeing.
assert.deepEqual(
  fits([
    {
      policyNumber: "DEMO-B",
      transaction: null,
      transactionDate: null,
      premiumCents: null,
      commissionCents: 5_000,
    },
  ]),
  [["incomplete", "b-more"]],
);
// A row matched earlier holds its money, and is not reviewed again.
assert.deepEqual(
  fits([
    {
      policyNumber: "DEMO-A",
      status: "matched",
      commissionId: "a-new",
      commissionVersion: "a".repeat(64),
    },
    { policyNumber: "DEMO-A" },
  ]),
  [
    [undefined, undefined],
    ["new", undefined],
  ],
);
// A long file becomes several statements with a reference each.
const file =
  "policy_number,effective_date,transaction_date,transaction,premium,commission\n" +
  Array.from(
    { length: 450 },
    (_, index) =>
      `DEMO-${index},2026-11-01,2026-11-01,new_business,1000,${index + 1}`,
  ).join("\n");
const parts = splitStatement("NOV", parseStatementCsv(file));
assert.deepEqual(
  parts.map((part) => [part.reference, part.rows.length]),
  [
    ["NOV (1 of 3)", 200],
    ["NOV (2 of 3)", 200],
    ["NOV (3 of 3)", 50],
  ],
);
assert.equal(
  parts.flatMap((part) => part.rows).reduce((s, r) => s + r.commissionCents, 0),
  ((450 * 451) / 2) * 100,
);
assert.deepEqual(splitStatement("NOV", [1])[0].reference, "NOV");
console.log(
  "PASS statement review: agreeing rows, installments, short payments, missing details, repeated money and long files.",
);
