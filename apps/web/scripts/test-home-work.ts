import assert from "node:assert/strict";
import {
  AmsPolicySchema,
  AmsRenewalSchema,
  type AmsRecord,
} from "@openams/contracts";
import { homeStatus, homeWork } from "../src/features/agency/home-model";
import type { AgencySession, Book } from "../src/features/agency/model";
import { reportRows } from "../src/features/agency/renewal-report-model";

const policy = {
  id: "term",
  kind: "policies",
  version: "a".repeat(64),
  data: AmsPolicySchema.parse({
    accountId: "account",
    number: "EQ-1",
    line: "Equipment",
    carrier: "Fixture Mutual",
    effectiveDate: "2026-02-01",
    expirationDate: "2027-02-01",
    premiumCents: 160000,
    status: "active",
  }),
} as AmsRecord<"policies">;
// A term with no expiring premium needs a manual comparison.
const unpriced = {
  ...policy,
  id: "unpriced",
  data: { ...policy.data, number: "EQ-2", premiumCents: 0 },
} as AmsRecord<"policies">;
const event = {
  type: "wait" as const,
  at: "2026-12-18T15:00:00.000Z",
  by: "rep",
  ownerId: "member",
  reason: "Renewal premium",
  dueDate: "2026-12-20",
  nextAction: "Chase the renewal premium",
};
const renewal = (id: string, patch: Record<string, unknown> = {}) =>
  ({
    id,
    kind: "renewals",
    version: "v1",
    data: AmsRenewalSchema.parse({
      accountId: "account",
      title: "Equipment renewal",
      policyIds: [policy.id],
      expirationDate: "2027-02-01",
      ownerId: "member",
      ...patch,
    }),
  }) as AmsRecord<"renewals">;
const task = (id: string, data: Record<string, unknown>) =>
  ({
    id,
    kind: "tasks",
    data: {
      title: "Call the client",
      status: "open",
      dueDate: "2026-12-22",
      ownerId: "member",
      accountId: "account",
      ...data,
    },
  }) as unknown as AmsRecord<"tasks">;
const waiting = renewal("handoff", {
  followUpDate: "2026-12-20",
  nextAction: "Chase the renewal premium",
  waitingOn: "Renewal premium",
  premiumReview: {
    taskId: "follow-up",
    status: "waiting",
    offers: [],
    history: [event],
  },
});
const book: Book = {
  accounts: [
    { id: "account", kind: "accounts", data: { name: "Fixture Paper", status: "active" } } as AmsRecord<"accounts">,
  ],
  policies: [policy, unpriced],
  renewals: [
    waiting,
    renewal("plain", {
      followUpDate: "2026-12-24",
      nextAction: "Review terms",
      policyIds: [unpriced.id],
    }),
    renewal("done", { stage: "lost" }),
  ],
  tasks: [
    task("follow-up", {
      title: "Review renewal · Equipment renewal",
      renewalReview: true,
      renewalId: "handoff",
      status: "waiting",
      dueDate: "2026-12-20",
    }),
    task("unrelated", {}),
    task("closed", { status: "done" }),
  ],
  services: [
    {
      id: "service",
      kind: "services",
      data: { title: "Add a vehicle", status: "open", dueDate: "2026-12-23", ownerId: null, accountId: "account" },
    } as unknown as AmsRecord<"services">,
  ],
};

const rows = homeWork(book);
// The handoff and its follow-up are one row; unrelated work stays.
assert.deepEqual(
  rows.map((row) => [row.type, row.record.id]),
  [
    ["Renewal", "handoff"],
    ["Task", "unrelated"],
    ["Service", "service"],
    ["Renewal", "plain"],
  ],
);
const [first] = rows;
assert.equal(first.detail, "Waiting · Renewal premium · Chase the renewal premium");
assert.equal(first.due, "2026-12-20");
assert.equal(first.ownerId, "member");
assert.equal(first.status, "waiting");
// It opens the renewal review, on the term that needs attention when there is one.
assert.equal(first.path, "renewals/marketing/handoff");
assert.equal(rows[3].detail, "Review terms");
assert.equal(rows[3].path, "renewals/marketing/plain/unpriced");
assert.equal(rows[1].path, undefined);
// The renewal report opens the same place for the same renewal.
const session = {
  actor: { id: "lead", role: "manager" },
  members: [
    { id: "lead", name: "Fixture Lead", role: "manager", active: true },
    { id: "member", name: "Fixture Member", role: "member", active: true },
  ],
} as unknown as AgencySession;
const report = new Map(
  reportRows(book, session, "2026-12-21").map((row) => [row.id, row.path]),
);
for (const row of rows.filter((item) => item.type === "Renewal"))
  assert.equal(row.path, report.get(row.record.id));

// Without its renewal row, a follow-up task is still listed rather than lost.
const orphan = homeWork({ ...book, renewals: [] });
assert.deepEqual(
  orphan.map((row) => row.record.id),
  ["follow-up", "unrelated", "service"],
);

const day = "2026-12-21";
assert.deepEqual(homeStatus(first, "member", day, true), { label: "Waiting", tone: "off" });
const late = { waiting: false, due: "2026-12-20", ownerId: "other", status: "open" };
assert.deepEqual(homeStatus(late, "member", day, true), { label: "Overdue", tone: "you" });
const today = { ...late, due: day };
assert.deepEqual(homeStatus({ ...today, ownerId: "member" }, "member", day, true), {
  label: "Needs you",
  tone: "you",
});
// Someone else's or unassigned work never reads "Needs you".
assert.deepEqual(homeStatus(today, "member", day, true), { label: "Due soon" });
assert.deepEqual(homeStatus({ ...today, ownerId: null }, "member", day, true), {
  label: "Due soon",
});
assert.deepEqual(homeStatus({ ...today, due: "2027-01-30", status: "marketing" }, "member", day, false), {
  label: "Marketing",
});

// The personal count and the "Assigned to you" tab share one definition: every row the person owns.
assert.equal(rows.filter((row) => row.ownerId === "member").length, 3);
console.log(
  "My day lists a renewal and its review follow-up once, opens the review, and reserves “Needs you” for the owner.",
);

// A prospect step has no case or review task. Keep it visible and actionable.
const planned = {
  kind: "renewalsheets", id: "fixture-sheet",
  data: { accountId: "account", expirationDate: "2027-02-01", dueDate: "2026-12-22",
    nextAction: "Confirm the proposal", ownerId: "member", stepDone: false },
} as AmsRecord<"renewalsheets">;
const withPlan = { ...book, renewalsheets: [planned] };
const work = homeWork(withPlan).find(r => r.record === planned)!;
assert.equal(work.ownerId, "member");
assert.equal(work.due, "2026-12-22");
assert.equal(work.path, "renewals/sheet/account/2027-02-01?step=fixture-sheet");
assert.equal(homeWork({ renewalsheets: [{ ...planned, data: { ...planned.data, stepDone: true } }] }).length, 0);
assert.equal(homeWork({ ...book, renewalsheets: [{ ...planned, data: {
  ...planned.data, nextAction: waiting.data.nextAction, dueDate: waiting.data.followUpDate,
} }] }).length, rows.length);
