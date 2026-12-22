import assert from "node:assert/strict";
import {
  amsCalendarDate,
  carrierWork,
  type AmsRecord,
  type AmsMember,
  type ChangeResult,
} from "@openams/contracts";
import {
  dueLabel,
  exceptionGroups,
  exceptionRows,
  type WorkRecord,
} from "../src/features/agency/exception-model";
import type { Book } from "../src/features/agency/model";

const dayAt = (at: string) => amsCalendarDate(new Date(at), "America/New_York");
// The spring clock change makes this agency day 23 hours long.
const day = dayAt("2027-03-14T05:00:00Z");
const next = dayAt("2027-03-15T04:00:00Z");
assert.equal(day, "2027-03-14");
assert.equal(dayAt("2027-03-15T03:59:59Z"), day);
assert.equal(next, "2027-03-15");
assert.equal(dueLabel(day, day), "Due today");
assert.equal(dueLabel(day, next), "1 day overdue");
assert.equal(dueLabel("2027-03-13", next), "2 days overdue");

const staff: AmsMember = {
  id: "desk",
  name: "Fixture Desk",
  email: "desk@example.invalid",
  role: "member",
  active: true,
};
const version = "a".repeat(64);
const sha256 = "b".repeat(64);
const row: ChangeResult = {
  fact: {
    number: "FX-702",
    line: "Commercial property",
    carrier: "Evergreen Fixture",
    kind: "endorsement",
    effectiveDate: "2027-03-12",
    reference: "END-11",
    delta: 100,
  },
  policyId: "term",
  accountId: "account",
  policyVersion: version,
  issues: ["Premium difference"],
  status: "exception",
};
const work = {
  id: "work",
  data: carrierWork.parse({
    source: "carrierchanges",
    sourceId: "source",
    row: 0,
    category: "endorsement",
    link: { accountId: "account", policyId: "term" },
    openedOn: "2027-03-13",
    dueDate: day,
    holdDate: null,
    ownerId: staff.id,
    route: "service",
    task: "check_endorsement",
    status: "open",
    instruction: "",
  }),
} as WorkRecord;
function queue(
  date: string,
  members: AmsMember[] = [staff],
  checks: WorkRecord[] = [work],
  change: ChangeResult = row,
) {
  const book: Book = {
    accounts: [
      {
        id: "account",
        data: { name: "Fixture Works" },
      } as AmsRecord<"accounts">,
    ],
    policies: [
      {
        id: "term",
        version,
        data: { status: "active", number: row.fact.number },
      } as AmsRecord<"policies">,
    ],
    carrierchanges: [
      {
        id: "source",
        data: { sha256, rows: [change] },
      } as AmsRecord<"carrierchanges">,
    ],
    carrierwork: checks,
  };
  return exceptionGroups(exceptionRows(book, members, date), date, staff.id);
}

const current = queue(day);
assert.equal(current.today.length, 1);
assert.equal(current.mine.length, 1);
assert.equal(current.escalated.length, 0);
assert.equal(current.open[0].path, "documents/changes/" + sha256 + "/1");
// A change that only waits to be recorded is offered with the others on the Policy
// changes page. It is nobody's exception, unless someone was asked to look into it.
const ready: ChangeResult = { ...row, recordable: true, issues: ["Not recorded yet"] };
assert.equal(queue(day, [staff], [], ready).open.length, 0);
assert.equal(queue(day, [staff], [work], ready).open.length, 1);
assert.equal(
  queue(day, [staff], [], { ...ready, issues: ["Check the premium", "Not recorded yet"] }).open.length,
  1,
);
const late = queue(next);
assert.equal(late.today.length, 0);
assert.equal(late.overdue.length, 1);
assert.deepEqual(late.overdue, late.escalated);
assert.equal(late.escalated[0].owner?.id, staff.id);

for (const team of [
  [],
  [{ ...staff, active: false }],
  [{ ...staff, role: "viewer" as const }],
]) {
  const missing = queue(day, team);
  assert.equal(missing.mine.length, 0);
  assert.equal(missing.escalated[0].status, "Needs owner");
}
const returned: WorkRecord = {
  ...work,
  data: {
    ...work.data,
    status: "review",
    response: {
      type: "help",
      note: "Please verify",
      by: staff.id,
      at: "2027-03-14T15:00:00Z",
    },
  },
};
assert.equal(
  queue(day, [staff], [returned]).escalated[0].status,
  "Help requested",
);

// A match whose policy is gone needs a recheck. Its closed assignment is history only.
// Dismissals remain final and older unresolved reviews must never disappear.
const closed: WorkRecord = {
  ...work,
  data: { ...work.data, status: "closed", outcome: "matched" },
};
const matched: ChangeResult = { ...row, issues: [], status: "matched" };
const done = queue(next, [staff], [closed], matched);
assert.equal(done.open.length, 0);
assert.equal(done.closed.length, 1);
assert.equal(done.escalated.length, 0);
// What was found on the policy stays found when the policy changes later. Every
// endorsement would otherwise reopen each earlier file about the same policy.
const renamed = { ...matched, policyVersion: "e".repeat(64) };
assert.equal(queue(next, [staff], [closed], renamed).open.length, 0);
// A policy that is no longer on the book can't answer for it.
const changed = { ...matched, policyId: "removed" };
const stale = queue(next, [staff], [closed], changed);
assert.equal(stale.escalated[0].status, "Recheck required");
assert.equal(stale.escalated[0].work, undefined);
assert.equal(stale.mine.length + stale.closed.length, 0);
assert.equal(
  queue(day, [staff], [], { ...changed, status: "dismissed" }).open.length,
  0,
);
assert.equal(queue(day, [staff], []).escalated[0].status, "Recheck required");
assert.equal(queue(day, [staff], [], matched).open.length, 0);
console.log(
  "Download exception routing, agency days, stale matches and closed work passed.",
);
