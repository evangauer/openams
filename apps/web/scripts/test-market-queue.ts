import assert from "node:assert/strict";
import {
  AmsOpportunitySchema,
  amsCalendarDate,
  availableMarketActions,
  type AmsRecord,
} from "@openams/contracts";
import {
  dueForProducer,
  followUpDraft,
  marketQueue,
} from "../src/features/agency/market-model";
import {
  nextStep,
  type Opportunity,
} from "../src/features/agency/opportunity-model";
import type { Book } from "../src/features/agency/model";

const day = amsCalendarDate(
  new Date("2027-01-11T02:30:00.000Z"),
  "America/New_York",
);
assert.equal(day, "2027-01-10");
const submitted = (id: string, followUpOn?: string) => ({
  id,
  carrier: `Fixture ${id}`,
  status: "submitted",
  reference: `Ref-${id}`,
  terms: "Internal placement note",
  submittedOn: "2027-01-02",
  ...(followUpOn && {
    tracking: {
      activityId: `event_${id}`,
      followUpOn,
      lastContactOn: "2027-01-03",
    },
  }),
});
const data = AmsOpportunitySchema.parse({
  accountId: "source",
  producerId: "producer",
  title: "Internal title",
  targetYear: 2027,
  line: "Auto",
  stage: "quoted",
  notes: "Internal note",
  markets: [
    { id: "plan", carrier: "Plan Fixture", status: "planned" },
    submitted("upcoming", "2027-01-11"),
    submitted("today", day),
    submitted("late", "2027-01-07"),
    submitted("legacy"),
    { ...submitted("quote"), status: "quoted", premiumCents: 123000 },
    { ...submitted("closed"), status: "declined" },
    { ...submitted("retired"), status: "withdrawn" },
  ],
});
const record = {
  id: "deal",
  kind: "opportunities",
  data,
  archivedAt: null,
} as Opportunity;
const account = {
  id: "primary",
  kind: "accounts",
  archivedAt: null,
  data: { name: "Example Studio" },
} as AmsRecord<"accounts">;
const source = {
  ...account,
  id: "source",
  data: { name: "Retained identity", consolidation: { targetId: "primary" } },
} as AmsRecord<"accounts">;
const book: Book = { accounts: [account, source], opportunities: [record] };
const rows = marketQueue(book, day);
assert.deepEqual(
  rows.map((r) => r.market.id),
  ["late", "today", "legacy", "upcoming", "plan"],
);
assert.deepEqual(
  rows.map((r) => r.group),
  ["due", "due", "unscheduled", "upcoming", "planned"],
);
assert.ok(rows.every((r) => r.account === "Example Studio"));
assert.equal(nextStep(data), "Fixture late · follow up Jan 7, 2027");
assert.equal(dueForProducer(rows, "producer").length, 2);
assert.equal(dueForProducer(rows, "other").length, 0);
const reassigned = marketQueue(book, day, [
  { ...record, data: { ...data, producerId: "other" } },
]);
assert.equal(dueForProducer(reassigned, "producer").length, 0);
assert.equal(dueForProducer(reassigned, "other").length, 2);
const closed = {
  ...record,
  data: {
    ...data,
    stage: "lost" as const,
    closedAt: "2027-01-10T18:00:00.000Z",
  },
};
assert.deepEqual(marketQueue(book, day, [closed]), []);
assert.deepEqual(
  marketQueue(
    {
      ...book,
      accounts: [source],
      archivedAccounts: [{ ...account, archivedAt: closed.data.closedAt }],
    },
    day,
  ),
  [],
);
assert.deepEqual(marketQueue({ ...book, accounts: [] }, day), []);
const draft = followUpDraft(rows[0].account, data.line, rows[0].market);
assert.match(draft, /Example Studio/);
assert.match(draft, /Ref-late/);
assert.match(draft, /Jan 2, 2027/);
assert.doesNotMatch(
  draft,
  /Internal|Ref-today|Fixture|1230|quote|Retained identity/,
);
assert.equal(followUpDraft(rows[0].account, data.line, data.markets[0]), "");
assert.equal(followUpDraft(rows[0].account, data.line, data.markets[5]), "");
assert.deepEqual(availableMarketActions("planned"), ["submission"]);
assert.deepEqual(availableMarketActions("quoted"), ["quoted", "withdrawn"]);
assert.deepEqual(availableMarketActions("withdrawn"), []);
console.log("Market queue, assignment, isolation and draft checks passed.");
