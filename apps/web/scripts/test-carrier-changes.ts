import assert from "node:assert/strict";
import {
  parseChanges,
  pairedHeader,
  type AmsRecord,
  type ChangeResult,
} from "@openams/contracts";
import {
  attention,
  changeRows,
  entryCsv,
  pairedTemplate,
  prioritize,
  summary,
  type Batch,
  type SourceRow,
} from "../src/features/agency/carrier-change-model";
import type { Book } from "../src/features/agency/model";

const sha256 = "c".repeat(64);
const source: SourceRow = {
  message: 1,
  transaction: 3,
  number: "0002",
  candidate: null,
  canCompare: false,
  issue: "No matching policy number",
};
const unavailable = {
  ...source,
  transaction: 2,
  number: null,
  issue: "Unsupported layout",
};
const template = pairedTemplate(sha256, [unavailable, source]);
assert.equal(template, pairedHeader + "\r\n0002,,,,,,," + sha256 + ",1,3\r\n");
assert.throws(() => pairedTemplate(sha256, [unavailable]));
assert.throws(() => pairedTemplate(sha256, Array(51).fill(source)));
const form = new FormData();
for (const [name, value] of Object.entries({
  carrier: 'Fixture, "North"',
  line: "Property",
  reference: "E-12",
  date: "2026-02-01",
  kind: "endorsement",
  amount: "-3.02",
}))
  form.set(name, value);
const [fact] = parseChanges(entryCsv(sha256, source, form));
assert.equal(fact.number, "0002");
assert.equal(fact.delta, -302);
assert.equal(fact.carrier, 'Fixture, "North"');
assert.deepEqual(fact.source, { sha256, message: 1, transaction: 3 });
assert.throws(() => entryCsv(sha256, unavailable, form));
form.set("amount", "");
assert.throws(() => entryCsv(sha256, source, form));
form.set("kind", "cancellation");
const [cancel] = parseChanges(entryCsv(sha256, source, form));
assert.equal(cancel.delta, null);
form.set("reference", "=2+1");
assert.throws(() => entryCsv(sha256, source, form));

const version = "d".repeat(64);
const book: Book = {
  accounts: [
    { id: "account", data: { name: "Fixture Works" } } as AmsRecord<"accounts">,
  ],
  policies: [{ id: "term", version } as AmsRecord<"policies">],
  policychanges: [
    {
      id: "schedule",
      data: { status: "applied" },
    } as AmsRecord<"policychanges">,
  ],
};
const match: ChangeResult = {
  fact,
  policyId: "term",
  policyVersion: version,
  accountId: "account",
  status: "matched",
  issues: [],
};
const batch = (...rows: ChangeResult[]) =>
  ({
    id: "review",
    data: { name: "check.changes.csv", sha256, rows },
    updatedAt: "2026-01-02T10:00:00.000Z",
  }) as Batch;
const held: ChangeResult = {
  ...match,
  status: "held",
  review: {
    index: 1,
    type: "hold",
    note: "Review the amount",
    followUpOn: "2026-07-05",
    at: "2026-07-01T10:00:00.000Z",
    by: "reviewer",
  },
};
const queue = changeRows(book, [
  batch(
    match,
    held,
    { ...match, status: "exception", fact: cancel, issues: ["Check record"] },
    { ...match, status: "duplicate", issues: ["Seen before"] },
    { ...held, status: "dismissed", review: undefined },
  ),
]).sort(prioritize);
assert.deepEqual(
  queue.filter(attention).map((entry) => entry.index),
  [1, 2, 3],
);
assert.equal(queue[0].account?.data.name, "Fixture Works");
assert.match(summary(queue[0].row), /Resolve the hold/);
const revised = batch(
  { ...match, policyVersion: "b".repeat(64) },
  {
    ...match,
    status: "scheduled",
    recorded: {
      kind: "endorsement",
      effectiveDate: fact.effectiveDate,
      reference: fact.reference,
      delta: fact.delta,
      status: "scheduled",
      scheduleId: "schedule",
    },
  },
);
assert.deepEqual(
  changeRows(book, [revised]).map((r) => r.state),
  ["stale", "stale"],
);
assert.deepEqual(
  changeRows(book, [revised], true).map((r) => r.state),
  ["matched", "scheduled"],
);
assert.equal(changeRows({}, [batch(held)])[0].stale, true);
assert.equal(changeRows({}, [batch(held)])[0].state, "held");
console.log(
  "Carrier change templates, signed amounts, review priority and historical snapshots passed.",
);
