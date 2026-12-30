import assert from "node:assert/strict";
import { choose, click, get, getAll, mount, type DomElement } from "./dom";
import "./screens";
import { act, createElement, useState } from "react";
import {
  AmsOpportunitySchema,
  amsCalendarDate,
  availableMarketActions,
  type AmsMember,
  type AmsRecord,
} from "@openams/contracts";
import {
  dueFor,
  followUpDraft,
  marketQueue,
} from "../src/features/agency/market-model";
import {
  nextStep,
  type Opportunity,
} from "../src/features/agency/opportunity-model";
import type { AgencySession, Book } from "../src/features/agency/model";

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
const member = (id: string, patch: Partial<AmsMember> = {}) =>
  ({ id, name: id, role: "member", active: true, email: "", ...patch }) as AmsMember;
const members = [
  member("producer"),
  member("manager", { role: "manager" }),
  member("gone", { active: false }),
  member("viewer", { role: "viewer" }),
];
const rows = marketQueue(book, day, members);
assert.deepEqual(
  rows.map((r) => r.market.id),
  ["late", "today", "legacy", "upcoming", "plan"],
);
assert.deepEqual(
  rows.map((r) => r.group),
  ["due", "due", "unscheduled", "upcoming", "planned"],
);
assert.ok(rows.every((r) => r.account === "Example Studio"));
assert.deepEqual(nextStep(data), { text: "Fixture late follow-up", date: "2027-01-07" });
assert.equal(dueFor(rows, "producer").length, 2);
assert.equal(dueFor(rows, "other").length, 0);
const reassigned = marketQueue(book, day, members, [
  { ...record, data: { ...data, producerId: "other" } },
]);
assert.equal(dueFor(reassigned, "producer").length, 0);
assert.equal(dueFor(reassigned, "other").length, 2);
// A renewal's owner chases its carriers, whoever produced the business.
const renewing = {
  ...record,
  data: { ...data, renewal: { caseId: "case" } },
} as unknown as Opportunity;
const owned = (ownerId: string | null) =>
  marketQueue(
    { ...book, renewals: [{ id: "case", data: { ownerId } } as AmsRecord<"renewals">] },
    day,
    members,
    [renewing],
  );
assert.equal(dueFor(owned("manager"), "manager").length, 2);
assert.equal(dueFor(owned("manager"), "producer").length, 0);
assert.equal(dueFor(owned(null), "producer").length, 2, "Nobody owns it yet");
// Nor when its owner left, or can't record what a carrier said.
for (const owner of ["gone", "viewer", "removed"]) {
  assert.equal(dueFor(owned(owner), owner).length, 0);
  assert.equal(dueFor(owned(owner), "producer").length, 2);
}
assert.equal(dueFor(marketQueue(book, day, members, [renewing]), "producer").length, 2);
const closed = {
  ...record,
  data: {
    ...data,
    stage: "lost" as const,
    closedAt: "2027-01-10T18:00:00.000Z",
  },
};
assert.deepEqual(marketQueue(book, day, members, [closed]), []);
assert.deepEqual(
  marketQueue(
    {
      ...book,
      accounts: [source],
      archivedAccounts: [{ ...account, archivedAt: closed.data.closedAt }],
    },
    day,
    members,
  ),
  [],
);
assert.deepEqual(marketQueue({ ...book, accounts: [] }, day, members), []);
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

// The list keeps the person and year it shows when their last market is done, and says so.
const { MarketQueue } = await import("../src/features/agency/market-queue");
const session = { actor: { userId: "manager" }, members, timeZone: "UTC" } as unknown as AgencySession;
let show = (_rows: typeof rows) => {};
function Queue() {
  const [shown, change] = useState(rows);
  show = change;
  return createElement(MarketQueue, { rows: shown, session, open() {} });
}
const { container, unmount } = await mount(createElement(Queue));
const filter = (name: string) => get(container, `[aria-label="Filter markets by ${name}"]`);
const chosen = () => ["owner", "year"].map((name) => (filter(name) as DomElement & { value: string }).value);
await choose(filter("owner"), "producer");
await choose(filter("year"), "2027");
assert.equal(getAll(container, ".op-row").length, rows.length);
await act(async () => show([]));
assert.deepEqual(chosen(), ["producer", "2027"]);
await act(async () => show(rows));
await choose(filter("owner"), "");
await choose(filter("year"), "");
await act(async () => show([]));
assert.deepEqual(getAll(container, "option").map((option) => option.textContent), ["All owners", "My markets", "All years"]);
await unmount();
// The Bind work badge follows the renewal owner even while All filters by producer.
{
  const { Opportunities } = await import("../src/features/agency/opportunities");
  const { HistoryProvider } = await import("../src/features/agency/history");
  const pipeline: Book = {
    ...book,
    opportunities: [
      { ...record, data: { ...data, producerId: "manager", title: "New business" } },
      {
        ...renewing, id: "marketing",
        data: { ...renewing.data, title: "Renewal", binding: { marketId: "quote", conditions: [] } },
      } as unknown as Opportunity,
    ],
    renewals: [{ id: "case", data: { ownerId: "manager" } } as AmsRecord<"renewals">],
  };
  const staff: AgencySession = { ...session, writableKinds: ["opportunities"], readableKinds: [] };
  const children = createElement(Opportunities, {
    book: pipeline, session: staff, open() {}, saved() {}, navigate() {},
  });
  const { container, unmount } = await mount(
    createElement(HistoryProvider, { book: pipeline, session: staff, setBook() {}, children }),
  );
  const bind = () => getAll(container, "button").find((b) => b.textContent.startsWith("Bind work"))!;
  const producer = get(container, '[aria-label="Filter by producer"]');
  await choose(producer, "producer");
  assert.equal(bind().textContent, "Bind work0");
  await choose(producer, "manager");
  assert.equal(bind().textContent, "Bind work1");
  assert.match(get(container, ".op-row").textContent, /New business/);
  await click(bind());
  assert.equal(bind().textContent, "Bind work1");
  assert.match(get(container, ".op-row").textContent, /Renewal/);
  await unmount();
}
console.log("Market queue, assignment, isolation, filter and draft checks passed.");
