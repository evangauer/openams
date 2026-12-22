import assert from "node:assert/strict";
import {
  entriesFrom,
  invoicePosting,
  movementPosting,
  type AmsData,
  type AmsKind,
  type AmsLedgerAccount,
} from "@openams/contracts";
import {
  accountTotals,
  bookEntries,
  dayAfter,
  earlierExports,
  entryDebits,
  entryNumber,
  monthAround,
  openWork,
} from "../src/features/agency/ledger-model";
import {
  nameProblem,
  plain,
  quickBooksFiles,
} from "../src/features/agency/quickbooks-export";
import type { AmsRecord, Book } from "../src/features/agency/model";

const made = <K extends AmsKind>(kind: K, id: string, data: unknown) =>
  ({ kind, id, version: "0", archivedAt: null, data }) as AmsRecord<K>;
const journal = (
  id: string,
  date: string,
  description: string,
  amounts: Partial<Record<AmsLedgerAccount, number>>,
  more: Partial<AmsData<"journals">> = {},
) =>
  made("journals", id, {
    date,
    description,
    entries: entriesFrom(amounts),
    ...more,
  });
const sale = {
  type: "invoice" as const,
  commissionCents: 120_000,
  lines: [
    { type: "premium" as const, description: "Premium", amountCents: 1_000_000 },
    { type: "tax" as const, description: "Tax", amountCents: 30_000 },
    { type: "fee" as const, description: "Fee", amountCents: 15_000 },
  ],
};
const received = (cents: number) => ({ operating_cash: cents, commission_income: -cents });
const statement = (id: string, reference: string) =>
  made("statements", id, {
    reference,
    carrier: "Example Mutual",
    sourceSha256: "a".repeat(64),
    statementDate: "2026-11-28",
    rows: [{ status: "posted" }, { status: "matched" }],
  });
const book: Book = {
  statements: [statement("s1", "NOV (1 of 2)"), statement("s2", "NOV (2 of 2)")],
  invoices: [
    made("invoices", "d1", { status: "draft", issueDate: "2026-11-30" }),
    made("invoices", "d2", { status: "draft", issueDate: "2026-12-01" }),
  ],
  producerpay: [],
  journals: [
    journal("j0", "2026-10-31", "Client payment · CHK-0", { trust_cash: 100, accounts_receivable: -100 }),
    journal("j1", "2026-11-02", "Posted invoice “INV-1” · Café", invoicePosting(sale)),
    journal(
      "j2",
      "2026-11-20",
      "Client payment · CHK-1",
      movementPosting([{ kind: "receipt", amountCents: 1_045_000, reversedPaymentId: null }]),
    ),
    // One carrier deposit, posted row by row from a file that took two statements.
    journal("r1", "2026-11-28", "Row", received(50_000), { movementId: "s1" }),
    journal("r2", "2026-11-28", "Row", received(6_000), { movementId: "s1" }),
    journal("r3", "2026-11-28", "Row", received(-2_000), { movementId: "s2" }),
    // Nothing moved in the end.
    journal("z1", "2026-11-29", "Row", received(700), { movementId: "s1" }),
    journal("z2", "2026-11-29", "Row", received(-700), { movementId: "s1" }),
    journal("p1", "2026-11-30", "Producer commission", { producer_expense: 50_400, producer_payable: -50_400 }),
    journal("n1", "2026-12-01", "Next month", received(900)),
  ],
};
const period = ["2026-11-01", "2026-11-30"] as const;
const entries = bookEntries(book, ...period);
assert.deepEqual(
  entries.map((entry) => [entry.date, entry.journals.length, entry.amounts.operating_cash ?? 0]),
  [
    ["2026-11-02", 1, 0],
    ["2026-11-20", 1, 0],
    ["2026-11-28", 3, 54_000],
    ["2026-11-30", 1, 0],
  ],
);
assert.match(entries[2].memo, /^Carrier commission statement NOV/);
assert.equal(entryDebits(entries), 1_045_000 * 2 + 54_000 + 50_400);

// Balances carry over from one period to the next.
const totals = accountTotals(book, ...period);
const trust = totals.find((row) => row.account === "trust_cash")!;
assert.deepEqual([trust.opening, trust.change, trust.closing], [100, 1_045_000, 1_045_100]);
assert.equal(totals.reduce((sum, row) => sum + row.closing, 0), 0);
assert.ok(!totals.some((row) => row.account === "commission_receivable"));

/** What a file does to each account, by the name in the file. */
function readOnline(text: string) {
  const [header, ...rows] = text
    .trimEnd()
    .split("\r\n")
    .map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((cell) => cell[1].replaceAll('""', '"')));
  assert.deepEqual(header, [
    "Journal No.",
    "Journal Date",
    "Account Name",
    "Debits",
    "Credits",
    "Journal/Description",
  ]);
  return rows.map(([number, date, account, debit, credit, memo]) => ({
    number,
    date,
    account,
    memo,
    cents: Math.round(Number(debit || 0) * 100) - Math.round(Number(credit || 0) * 100),
  }));
}
function readDesktop(text: string) {
  const [trns, spl, end, ...lines] = text.trimEnd().split("\r\n").map((line) => line.split("\t"));
  assert.deepEqual(trns.slice(1), spl.slice(1));
  assert.deepEqual([trns[0], spl[0], end[0]], ["!TRNS", "!SPL", "!ENDTRNS"]);
  const rows = [];
  let open = 0;
  for (const cells of lines) {
    if (cells[0] === "ENDTRNS") {
      assert.ok(open > 1, "A transaction needs two sides.");
      open = 0;
      continue;
    }
    // One TRNS first, then its splits.
    assert.equal(cells[0], open ? "SPL" : "TRNS");
    assert.equal(cells.length, trns.length);
    assert.equal(cells[1], "GENERAL JOURNAL");
    open += 1;
    rows.push({
      number: cells[5],
      date: cells[2],
      account: cells[3],
      memo: cells[6],
      cents: Math.round(Number(cells[4]) * 100),
    });
  }
  assert.equal(open, 0);
  return rows;
}
type Row = ReturnType<typeof readOnline>[number];
const by = (rows: Row[], key: "number" | "account") => {
  const sums = new Map<string, number>();
  for (const row of rows) sums.set(row[key], (sums.get(row[key]) ?? 0) + row.cents);
  return sums;
};
const names = { operating_cash: "Bank:Fictional Checking" };
const [online] = quickBooksFiles("quickbooks_online", entries, names, ...period);
const [desktop] = quickBooksFiles("quickbooks_desktop", entries, names, ...period);
assert.equal(online.name, "openams-journal-2026-11-01-to-2026-11-30.csv");
assert.equal(desktop.name, "openams-journal-2026-11-01-to-2026-11-30.iif");
for (const rows of [readOnline(online.text), readDesktop(desktop.text)]) {
  // Every entry balances, and each account changes by what the ledger says.
  const numbers = by(rows, "number");
  assert.equal(numbers.size, entries.length);
  assert.ok([...numbers.values()].every((cents) => cents === 0));
  assert.ok([...numbers.keys()].every((number) => /^AM[0-9A-Z]{9}$/.test(number)));
  const accounts = by(rows, "account");
  assert.deepEqual(
    [
      accounts.get("Bank:Fictional Checking"),
      accounts.get("Premium trust account"),
      accounts.get("Client premiums receivable"),
      accounts.get("Premiums payable to carriers"),
      accounts.get("Premium taxes payable"),
      accounts.get("Commission income"),
      accounts.get("Agency fee income"),
      accounts.get("Producer commissions"),
      accounts.get("Producer commissions payable"),
    ],
    [54_000, 1_045_000, 0, -880_000, -30_000, -174_000, -15_000, 50_400, -50_400],
  );
  for (const row of totals.filter((one) => one.change))
    assert.ok([...accounts.values()].includes(row.change), row.account);
  assert.equal(rows[0].date, "11/02/2026");
}
assert.ok(readOnline(online.text)[0].memo === 'Posted invoice "INV-1" - Cafe');
assert.ok(!/[^\t\r\n -~]/.test(desktop.text) && !desktop.text.includes('"'));
assert.ok(!online.text.startsWith("﻿"));
assert.equal(plain("Two\nlines\tand · more"), "Two lines and - more");

// A long month is split between entries, never inside one.
const many: Book = {
  journals: Array.from({ length: 1_400 }, (_, index) =>
    journal(`m${index}`, "2026-11-10", `Posted invoice ${index}`, {
      ...invoicePosting(sale),
    }),
  ),
};
const long = bookEntries(many, ...period);
const files = quickBooksFiles("quickbooks_online", long, {}, ...period);
assert.equal(files.length, 8);
assert.equal(files[0].name, "openams-journal-2026-11-01-to-2026-11-30-1-of-8.csv");
assert.equal(files.reduce((sum, file) => sum + file.entries, 0), 1_400);
for (const file of files) {
  const rows = readOnline(file.text);
  assert.ok(rows.length + 1 < 1_000);
  assert.ok([...by(rows, "number").values()].every((cents) => cents === 0));
}
assert.equal(new Set(long.map((entry) => entry.number)).size, 1_400);
assert.equal(quickBooksFiles("quickbooks_desktop", long, {}, ...period).length, 1);
assert.deepEqual(quickBooksFiles("quickbooks_online", [], {}, ...period), []);
// The number stays the same from one export to the next.
assert.equal(entryNumber("j1"), entries[0].number);
assert.equal(entryNumber("j1"), "AM69Z1E5OFK");

// An export says so when its days changed afterwards.
const log = {
  format: "quickbooks_online" as const,
  from: "2026-11-01",
  through: "2026-11-30",
  entries: entries.length,
  debitCents: entryDebits(entries),
  by: "pat",
  at: "2026-12-02T12:00:00.000Z",
};
assert.deepEqual(earlierExports(book, [log], "2026-12-01", "2026-12-31"), []);
assert.equal(earlierExports(book, [log], "2026-11-15", "2026-12-31")[0].changed, false);
const later: Book = {
  ...book,
  journals: [...book.journals!, journal("late", "2026-11-30", "Late", received(100))],
};
assert.equal(earlierExports(later, [log], ...period)[0].changed, true);

assert.deepEqual(monthAround("2026-12-22", -1), { from: "2026-11-01", through: "2026-11-30" });
assert.deepEqual(monthAround("2027-01-31", 1), { from: "2027-02-01", through: "2027-02-28" });
assert.deepEqual(monthAround("2027-01-05", -1), { from: "2026-12-01", through: "2026-12-31" });
assert.equal(dayAfter("2026-12-31"), "2027-01-01");
assert.equal(dayAfter("2026-03-01", -1), "2026-02-28");
assert.deepEqual(openWork(book, "2026-11-30"), { drafts: 1, rows: 2, unpaid: 0 });

const wordy = { trust_cash: "A premium trust account name that runs on" };
assert.equal(nameProblem("quickbooks_online", wordy, ["trust_cash"]), "");
assert.match(nameProblem("quickbooks_desktop", wordy, ["trust_cash"]), /31 characters/);
assert.equal(nameProblem("quickbooks_desktop", wordy, ["operating_cash"]), "");
assert.equal(
  nameProblem("quickbooks_desktop", { trust_cash: "Bank accounts of the agency:Premium trust" }, ["trust_cash"]),
  "",
);
console.log("quickbooks export checks passed");
