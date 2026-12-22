import assert from "node:assert/strict";
import {
  parseChanges,
  pairedTermHeader,
  recordingCommand,
  type AmsRecord,
  type ChangeResult,
} from "@openams/contracts";
import {
  amount,
  attention,
  changeRows,
  defaultNote,
  entryCsv,
  outdated,
  pairedTemplate,
  prioritize,
  directoryRate,
  readyCount,
  readyGroups,
  recordingRequests,
  recordPlan,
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
// One template covers endorsements, cancellations and renewals.
assert.equal(
  template,
  pairedTermHeader + "\r\n0002,,,,,,,,,," + sha256 + ",1,3\r\n",
);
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
// A renewal entry carries the new term's end and full premium, never a change.
form.set("kind", "renewal");
form.set("date", "2027-01-01");
form.set("amount", "25");
assert.throws(() => entryCsv(sha256, source, form));
form.set("end", "2028-01-01");
form.set("premium", "1100.5");
form.set("prior", "0001");
const [renewed] = parseChanges(entryCsv(sha256, source, form));
assert.deepEqual(
  [renewed.kind, renewed.delta, renewed.expirationDate, renewed.premium],
  ["renewal", null, "2028-01-01", 110050],
);
assert.equal(renewed.priorNumber, "0001");
assert.deepEqual(renewed.source, { sha256, message: 1, transaction: 3 });
assert.equal(amount(renewed), 110050);
assert.equal(amount(fact), -302);
form.set("prior", "=1");
assert.throws(() => entryCsv(sha256, source, form));
form.set("prior", "");
form.set("kind", "cancellation");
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
  // What was found on the policy stays found, whatever happens to the policy later.
  ["matched", "stale"],
);
for (const policies of [
  [],
  [{ id: "term", version, archivedAt: "2026-05-01T00:00:00.000Z" } as AmsRecord<"policies">],
])
  // A policy that was taken off the book no longer speaks for it.
  assert.equal(changeRows({ ...book, policies }, [revised])[0].state, "stale");
assert.deepEqual(
  changeRows(book, [revised], true).map((r) => r.state),
  ["matched", "scheduled"],
);
assert.equal(changeRows({}, [batch(held)])[0].stale, true);
assert.equal(changeRows({}, [batch(held)])[0].state, "held");
console.log(
  "Carrier change templates, signed amounts, review priority and historical snapshots passed.",
);

// Recording a row uses the ordinary policy commands, and only while the last
// check still describes the policy.
const issuedTerm = {
  id: "term",
  kind: "policies",
  version,
  data: { number: "0002", premiumCents: 100000, status: "active" },
} as AmsRecord<"policies">;
const live: Book = { ...book, policies: [issuedTerm] };
const offered = (extra: Partial<ChangeResult>): ChangeResult => ({
  ...match,
  status: "exception",
  recordable: true,
  issues: ["Nothing recorded"],
  ...extra,
});
const entryFor = (row: ChangeResult, source = live) =>
  changeRows(source, [batch(row)])[0];
const endorsement = entryFor(offered({}));
assert.match(summary(endorsement.row), /Not on the policy yet/);
const plan = recordPlan(endorsement, "2026-06-01")!;
assert.deepEqual(
  [plan.kind, plan.from, plan.to, plan.scheduled],
  ["endorsement", 100000, 99698, false],
);
// A future date is saved as scheduled, as it would be by hand.
assert.equal(recordPlan(endorsement, "2026-01-01")!.scheduled, true);
assert.deepEqual(recordingCommand(plan, fact), {
  kind: "policies",
  recordId: "term",
  expectedVersion: version,
  action: "policy.endorse",
  data: {
    effectiveDate: "2026-02-01",
    sourceReference: "E-12",
    premiumDeltaCents: -302,
  },
});
const cancelling = entryFor(offered({ fact: cancel }));
const cancelPlan = recordPlan(cancelling, "2026-06-01")!;
assert.deepEqual([cancelPlan.from, cancelPlan.to], [100000, 100000]);
const cancelCommand = recordingCommand(cancelPlan, cancel);
assert.equal(cancelCommand.action, "policy.cancel");
assert.deepEqual(cancelCommand.data, {
  effectiveDate: "2026-02-01",
  sourceReference: "E-12",
});
const reinstate = { ...cancel, kind: "reinstatement" as const };
const reinstating = entryFor(offered({ fact: reinstate }));
const reinstatePlan = recordPlan(reinstating, "2026-06-01")!;
assert.deepEqual([reinstatePlan.from, reinstatePlan.to], [100000, 100000]);
const reinstateCommand = recordingCommand(reinstatePlan, reinstate);
assert.equal(reinstateCommand.action, "policy.reinstate");
assert.deepEqual(reinstateCommand.data, {
  effectiveDate: "2026-02-01",
  sourceReference: "E-12",
});
assert.equal(readingLabel(reinstate), "Reinstatement");
// Whether coverage is in force sorts ahead of other changes of the same age.
assert.ok(
  prioritize(entryFor(offered({ fact: reinstate })), endorsement) < 0,
);
const renewing = entryFor(offered({ fact: renewed }));
const renewPlan = recordPlan(renewing, "2026-06-01")!;
assert.deepEqual([renewPlan.from, renewPlan.to], [100000, 110050]);
const renewCommand = recordingCommand(renewPlan, renewed);
assert.equal(renewCommand.action, "policy.renew");
assert.deepEqual(renewCommand.data, {
  number: "0002",
  effectiveDate: "2027-01-01",
  expirationDate: "2028-01-01",
  premiumCents: 110050,
  // The new term is saved as issued in the same step.
  issued: { sourceReference: "E-12" },
});
// The directory's renewal rate replaces the expiring term's. The agency's own way of
// writing a number stays when the carrier only spaced it differently.
const rates = {
  carriers: [
    { id: "c", kind: "carriers", archivedAt: null, data: { name: "Evergreen Fixture", aliases: ["EVG Ins."], newCommissionBps: 1500, renewalCommissionBps: 1000 } },
  ],
} as unknown as Book;
assert.equal(directoryRate(rates, "evg ins", "renewalCommissionBps"), 1000);
assert.equal(directoryRate(rates, "Another Fixture", "renewalCommissionBps"), null);
const rated = recordingCommand(renewPlan, { ...renewed, number: "00-02" }, 1000);
assert.deepEqual([rated.data!.number, rated.data!.commissionBps], ["0002", 1000]);
const draftTerm = {
  id: "next",
  kind: "policies",
  version: "e".repeat(64),
  data: { number: "0002", previousPolicyId: "term", status: "draft" },
} as AmsRecord<"policies">;
// No offer once the policy moved, a renewal term appeared, the row is held or
// closed, the check did not offer it, or the view is historical.
const moved = { ...issuedTerm, version: "f".repeat(64) };
for (const entry of [
  entryFor(offered({}), { ...live, policies: [moved] }),
  entryFor(offered({ fact: renewed }), { ...live, policies: [issuedTerm, draftTerm] }),
  entryFor(offered({ status: "held" })),
  entryFor(offered({ status: "dismissed" })),
  entryFor(offered({ recordable: undefined })),
  entryFor(offered({}), {}),
])
  assert.equal(recordPlan(entry, "2026-06-01"), null);
// A saved draft the check already knows about is not a surprise.
const known = offered({
  fact: renewed,
  recordable: undefined,
  recorded: {
    kind: "renewal",
    status: "draft",
    effectiveDate: "2027-01-01",
    reference: "",
    delta: null,
    termId: "next",
  },
});
assert.equal(
  entryFor(known, { ...live, policies: [issuedTerm, draftTerm] }).stale,
  false,
);
// Once that draft is issued, the row asks for a recheck.
assert.equal(
  entryFor(known, {
    ...live,
    policies: [
      issuedTerm,
      { ...draftTerm, data: { ...draftTerm.data, status: "active" } },
    ],
  }).stale,
  true,
);
console.log("Carrier change queue, renewal entry and record-on-policy checks passed.");

// A night's changes are reviewed together: what stands out first, coverage that ends
// only when someone ticks it, and anything with a remark by itself.
const night = (name: string, createdAt: string, ...rows: ChangeResult[]) =>
  ({ ...batch(...rows), id: name, createdAt, data: { name, sha256, rows } }) as Batch;
const change = (delta: number, reference: string) =>
  offered({ fact: { ...fact, delta, reference } });
const files = [
  night("Read-b-10.changes.csv", "2026-06-02T00:00:00.000Z", change(500, "LATE")),
  night(
    "Read-a-10.changes.csv",
    "2026-06-01T00:00:00.000Z",
    offered({ fact: cancel }),
    change(15_000, "STEEP"),
    change(14_999, "SMALL"),
    { ...offered({ fact: { ...cancel, delta: -500 } }), issues: ["Check the premium.", "Nothing recorded"] },
    match,
  ),
  night("Read-a-2.changes.csv", "2026-06-01T00:00:00.000Z", offered({ fact: renewed })),
];
const all = changeRows(live, files);
const ready = readyGroups(all, "2026-06-01", 1500);
assert.deepEqual(
  ready.map(({ kind, rows }) => [kind, rows.map(({ entry, steep }) => [entry.row.fact.reference, steep])]),
  [
    ["cancellation", [["E-12", false]]],
    ["renewal", [["E-12", false]]],
    ["endorsement", [["STEEP", true], ["LATE", false], ["SMALL", false]]],
  ],
);
assert.equal(readyCount(all, "2026-06-01"), 5);
// Sent by file, oldest first, each with where it came from.
assert.deepEqual(
  recordingRequests(ready.flatMap(({ rows }) => rows.map(({ entry }) => entry))).map(
    ({ batch, rows }) => [batch.id, rows.map(({ index }) => index)],
  ),
  [
    ["Read-a-2.changes.csv", [0]],
    ["Read-a-10.changes.csv", [0, 1, 2]],
    ["Read-b-10.changes.csv", [0]],
  ],
);
assert.equal(defaultNote(all[2]), "Carrier file Read-a-10.changes.csv, row 2");
assert.equal(
  defaultNote(all[1]),
  "Carrier file Read-a-10.changes.csv, row 1. The file gives no reason.",
);
// Once the policy moves on, the rest is checked again before it is offered.
const later = changeRows({ ...live, policies: [{ ...issuedTerm, version: "f".repeat(64) }] }, files);
assert.equal(readyCount(later, "2026-06-01"), 0);
assert.deepEqual(outdated(later).map(({ id }) => id).sort(), files.map(({ id }) => id).sort());
console.log("A night of changes is grouped, flagged and sent file by file.");

// A layout reading is saved as change files of at most 50 rows, in file order,
// and only transactions that read completely are included.
import { readFileSync } from "node:fs";
import { readChanges, type Al3Layout } from "@openams/contracts";
import {
  readingFiles,
  readingLabel,
} from "../src/features/agency/carrier-change-model";
const example = (name: string) =>
  readFileSync(new URL("../../../docs/examples/" + name, import.meta.url));
const reading = readChanges(
  example("Sample-download.al3"),
  JSON.parse(example("Sample-download.layout.json").toString()) as Al3Layout,
  sha256,
);
const [saved, ...rest] = readingFiles(sha256, reading);
assert.equal(rest.length, 0);
assert.equal(saved.name, "Read-cccccccccc-1.changes.csv");
assert.equal(saved.changes, 3);
const facts = parseChanges(saved.csv);
assert.deepEqual(
  facts.map((f) => [f.kind, f.number, f.source?.transaction]),
  [
    ["renewal", "GL-3310", 1],
    ["endorsement", "GL-3310", 2],
    ["cancellation", "BA-7702", 3],
  ],
);
assert.equal(readingLabel(facts[0]), "Renewal to 2028-02-01");
assert.equal(readingLabel(facts[2]), "Cancellation");
const many = Array.from({ length: 120 }, (_, i) => ({
  ...reading[1],
  transaction: i + 1,
  fact: {
    ...reading[1].fact!,
    reference: "END-" + i,
    source: { sha256, message: 1, transaction: i + 1 },
  },
}));
assert.deepEqual(
  readingFiles(sha256, many).map((file) => [file.name.slice(-13, -12), file.changes]),
  [
    ["1", 50],
    ["2", 50],
    ["3", 20],
  ],
);
assert.deepEqual(readingFiles(sha256, [reading[3]]), []);
console.log("Layout readings save as paired change files within the row limit.");

import { arrivalSummary } from "../src/features/agency/carrier-change-model";
const arrived = { at: "2026-12-21T12:00:00.000Z", layout: "Fictional", files: ["f"] };
assert.equal(
  arrivalSummary({ ...arrived, changes: 3, unread: 1 }),
  "3 changes read on arrival and waiting to be checked · 1 transaction not read. Check it on the original",
);
assert.equal(
  arrivalSummary({ ...arrived, changes: 1, unread: 0, checked: 1 }),
  "1 change read on arrival and checked against the policies",
);
// A check that stopped part way leaves the reading waiting.
assert.equal(
  arrivalSummary({ ...arrived, files: ["f", "g"], changes: 60, unread: 0, checked: 1 }),
  "60 changes read on arrival and waiting to be checked",
);
assert.equal(
  arrivalSummary({ ...arrived, split: true, files: ["f", "g"], changes: 60, unread: 0, checked: 2 }),
  "60 changes split into 2 files and checked against the policies",
);
assert.equal(
  arrivalSummary({ ...arrived, files: [], changes: 0, unread: 2 }),
  "Read on arrival · 2 transactions not read. Check them on the original",
);
assert.equal(
  arrivalSummary({ ...arrived, files: [], changes: 0, unread: 0 }),
  "Read on arrival · No transactions found",
);
assert.equal(
  arrivalSummary({ ...arrived, files: [], changes: 0, unread: 0, problem: "Unsupported." }),
  "Not read on arrival · Unsupported.",
);
// The summary describes a reading. It never claims a policy changed.
assert.doesNotMatch(
  arrivalSummary({ ...arrived, changes: 3, unread: 0, checked: 1 }),
  /record|applied|updated/i,
);
console.log("Arrival readings are summarised without claiming a policy change.");

import {
  addCommand,
  canCreate,
} from "../src/features/agency/carrier-change-model";
const added = {
  ...renewed,
  kind: "new_business" as const,
  number: "NB-1",
  effectiveDate: "2026-03-01",
  expirationDate: "2027-03-01",
  priorNumber: undefined,
};
// No policy under the number: the reviewer may add it to an account they pick.
const unknown = entryFor(
  offered({
    fact: added,
    recordable: undefined,
    creatable: true,
    policyId: undefined,
    policyVersion: undefined,
    accountId: undefined,
  }),
);
assert.equal(canCreate(unknown), true);
assert.equal(recordPlan(unknown, "2026-06-01"), null);
const creation = addCommand(added, "account-9", "c7", "Carrier file");
assert.deepEqual(creation, {
  id: "c7",
  kind: "policies",
  action: "policy.add",
  reason: "Carrier file",
  data: {
    accountId: "account-9",
    number: "NB-1",
    carrier: added.carrier,
    line: added.line,
    effectiveDate: "2026-03-01",
    expirationDate: "2027-03-01",
    premiumCents: added.premium,
    sourceReference: "E-12",
  },
});
assert.deepEqual(
  addCommand(added, "account-9", "c7", "", { commissionBps: 1500, producerId: "p" }).data,
  { ...creation.data, commissionBps: 1500, producerId: "p" },
);
// Someone added a policy under that number since the check: recheck first.
const appeared = entryFor(
  offered({
    fact: { ...added, number: "00 02" },
    recordable: undefined,
    creatable: true,
    policyId: undefined,
    policyVersion: undefined,
    accountId: undefined,
  }),
);
assert.equal(appeared.stale, true);
assert.equal(canCreate(appeared), false);
// A draft that agrees with the file is recorded as issued in one command.
const drafted = entryFor(offered({ fact: { ...added, number: "0002" } }));
const draftPlan = recordPlan(drafted, "2026-06-01")!;
const draftCommand = recordingCommand(draftPlan, added);
assert.equal(draftCommand.action, "policy.issue");
assert.deepEqual(draftCommand.data, { sourceReference: added.reference });
assert.equal(readingLabel(added), "New policy to 2027-03-01");
assert.equal(amount(added), added.premium);
console.log("New business is added only to a chosen account or recorded on a matching draft.");

import { actionFields, correctable } from "../src/features/agency/fields";
// Staff complete a policy's details. A manager also corrects what identifies it.
const keys = (role: string) => correctable(role).map((spec) => spec.key);
assert.deepEqual(keys("manager"), actionFields["policy.correct"].map((spec) => spec.key));
assert.deepEqual(keys("member").sort(), ["feeCents", "mga", "notes", "sourceDocumentId", "taxCents"]);
console.log("Policy corrections follow the role.");
