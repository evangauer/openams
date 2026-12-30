import assert from "node:assert/strict";
import {
  AmsAccountSchema,
  AmsClaimSchema,
  AmsOpportunitySchema,
  AmsPolicySchema,
  AmsRenewalSchema,
  AmsRenewalSheetSchema,
  type AmsRecord,
} from "@openams/contracts";
import { accountAttention, accountBook } from "../src/features/agency/account-model";
import { homeStatus, homeWork } from "../src/features/agency/home-model";
import type { AgencySession, Book } from "../src/features/agency/model";
import { dashboardRows, sheetPath } from "../src/features/agency/renewal-dashboard-model";
import { reportRows } from "../src/features/agency/renewal-report-model";

const day = "2026-12-21";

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
    {
      id: "account",
      kind: "accounts",
      data: AmsAccountSchema.parse({ name: "Fixture Paper", status: "active" }),
    } as AmsRecord<"accounts">,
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

const rows = homeWork(book, day);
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
const orphan = homeWork({ ...book, renewals: [] }, day);
assert.deepEqual(
  orphan.map((row) => row.record.id),
  ["follow-up", "unrelated", "service"],
);

assert.deepEqual(homeStatus(first, "member", day, true), { label: "Waiting", tone: "off" });
const late = { waiting: false, due: "2026-12-20", ownerId: "other", status: "open" };
assert.deepEqual(homeStatus(late, "member", day, true), { label: "Overdue", tone: "late" });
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

// An open claim is work too, on the day its next follow-up is due. A closed one is not.
const claim = (id: string, data: Record<string, unknown>) =>
  ({
    id,
    kind: "claims",
    archivedAt: null,
    data: AmsClaimSchema.parse({
      accountId: "account",
      policyId: policy.id,
      dateOfLoss: "2026-12-01",
      reportedDate: "2026-12-02",
      description: "Water damage in the print room\nThe client is drying the stock.",
      ownerId: "member",
      ...data,
    }),
  }) as unknown as AmsRecord<"claims">;
const withClaims = homeWork(
  {
    ...book,
    claims: [
      claim("chase", { followUpDate: "2026-12-19", claimNumber: "55219", status: "open" }),
      claim("undated", { description: "Forklift struck a parked van" }),
      claim("settled", { followUpDate: "2026-12-19", status: "closed" }),
      { ...claim("removed", { followUpDate: "2026-12-19" }), archivedAt: "2026-12-20T00:00:00.000Z" },
    ],
  },
  day,
);
const claims = withClaims.filter((row) => row.type === "Claim");
assert.equal(withClaims.length, rows.length + 2);
assert.deepEqual(
  claims.map((row) => [row.record.id, row.title, row.detail, row.due, row.ownerId]),
  [
    ["chase", "Water damage in the print room", "Claim 55219", "2026-12-19", "member"],
    ["undated", "Forklift struck a parked van", "Claim, no carrier number yet", "", "member"],
  ],
);
// The oldest work comes first, and a claim nobody has dated comes last.
assert.equal(withClaims[0], claims[0]);
assert.equal(withClaims.at(-1), claims[1]);
assert.equal(homeStatus(claims[0], "member", day, true).label, "Overdue");

// The personal count and the "Assigned to you" tab share one definition: every row the person owns.
assert.equal(rows.filter((row) => row.ownerId === "member").length, 3);
console.log(
  "My day lists a renewal and its review follow-up once, opens the review, and reserves “Needs you” for the owner.",
);

// With nothing left to review, a renewal opens the sheet the Renewals list opens.
const ordinary = renewal("ordinary", { nextAction: "Call about terms" });
const reviewed = renewal("reviewed", {
  premiumReview: { ...waiting.data.premiumReview, status: "reviewed" },
});
for (const record of [ordinary, reviewed]) {
  const plain = { ...book, renewals: [record] };
  const [listed] = dashboardRows(plain, day);
  const row = homeWork(plain, day).find((r) => r.record === record)!;
  assert.equal(row.path, `${sheetPath(listed)}?step=${record.id}`);
  assert.equal(row.path, `renewals/sheet/account/2027-02-01?step=${record.id}`);
  assert.equal(row.opens, "sheet");
}
assert.equal(first.opens, "review");

// What a marketed renewal still waits for shows on its own day when that is before the
// next step, and leaves the step and its date alone.
const asking = (
  dueDate: string | null,
  status = "requested",
  marketId: string | null = null,
  selected = false,
) => {
  const record = renewal("asking", {
    nextAction: "Ask about the new roof",
    followUpDate: "2027-01-15",
    marketing: [{ policyId: policy.id, opportunityId: "deal", draftId: null }],
  });
  const deal = {
    id: "deal",
    kind: "opportunities",
    archivedAt: null,
    version: "deal-1",
    data: {
      ...AmsOpportunitySchema.parse({
        accountId: "account",
        producerId: "member",
        title: "Equipment 2027",
        line: "Equipment",
        targetYear: 2027,
        markets: [
          { id: "chosen", carrier: "Fixture East", status: "quoted", submittedOn: day, premiumCents: 150000 },
          { id: "other", carrier: "Fixture West", status: "quoted", submittedOn: day, premiumCents: 152000 },
          { id: "declined", carrier: "Fixture South", status: "declined", submittedOn: day },
          { id: "withdrawn", carrier: "Fixture North", status: "withdrawn", submittedOn: day },
        ],
        preparation: {
          requirements: [
            { id: "renewal_exposures", label: "Updated exposures", dueDate: "2027-01-20" },
            { id: "renewal_losses", label: "Loss runs and claims review", dueDate, status, marketId },
          ],
        },
      }),
      renewal: { caseId: "asking", policyId: policy.id, policyVersion: policy.version },
      ...(selected && { binding: { marketId: "chosen", conditions: [] } }),
    },
  } as unknown as AmsRecord<"opportunities">;
  const [row] = homeWork({ ...book, tasks: [], services: [], renewals: [record], opportunities: [deal] }, day);
  return [row.detail, row.due];
};
assert.deepEqual(asking("2027-01-05"), ["Loss runs and claims review", "2027-01-05"]);
for (const [due, status] of [
  ["2027-01-05", "received"],
  ["2027-01-16", "requested"],
  [null, "requested"],
] as const)
  assert.deepEqual(asking(due, status), ["Ask about the new roof", "2027-01-15"]);

// Before selection, any live market can still need something. After it, only shared
// requests and those of the chosen market can displace the next action.
for (const selected of [false, true]) {
  const request = ["Loss runs and claims review", "2027-01-05"];
  const planned = ["Ask about the new roof", "2027-01-15"];
  const workFor = (marketId: string | null) => asking("2027-01-05", "requested", marketId, selected);
  assert.deepEqual(workFor(null), request);
  assert.deepEqual(workFor("chosen"), request);
  assert.deepEqual(workFor("other"), selected ? planned : request);
  assert.deepEqual(workFor("declined"), planned);
  assert.deepEqual(workFor("withdrawn"), planned);
}

// A prospect step has no case or review task. Keep it visible and actionable.
const sheet = (id: string, data: Record<string, unknown>) =>
  ({
    kind: "renewalsheets",
    id,
    data: AmsRenewalSheetSchema.parse({
      accountId: "account",
      expirationDate: "2027-02-01",
      ...data,
    }),
  }) as AmsRecord<"renewalsheets">;
const planned = sheet("fixture-sheet", {
  dueDate: "2026-12-22",
  nextAction: "Confirm the proposal",
  ownerId: "member",
});
const withPlan = { ...book, renewalsheets: [planned] };
const work = homeWork(withPlan, day).find((r) => r.record === planned)!;
assert.equal(work.ownerId, "member");
assert.equal(work.due, "2026-12-22");
assert.equal(work.path, "renewals/sheet/account/2027-02-01?step=fixture-sheet");
assert.equal(
  homeWork({ renewalsheets: [sheet("finished", { ...planned.data, stepDone: true })] }, day).length,
  0,
);
assert.equal(
  homeWork(
    {
      ...book,
      renewalsheets: [
        sheet("copy", {
          ...planned.data,
          nextAction: waiting.data.nextAction,
          dueDate: waiting.data.followUpDate,
        }),
      ],
    },
    day,
  ).length,
  rows.length,
);

// Every market with a follow-up date is work, even when the sheet has no step of its own.
const market = (carrier: string, patch: Record<string, unknown> = {}) => ({
  carrier,
  access: "",
  status: "submitted",
  premiumCents: null,
  followUp: "",
  followUpDate: null,
  declineReason: "",
  ...patch,
});
const chased = sheet("chased", {
  markets: [
    market("Fixture North", { followUpDate: "2026-12-20", followUp: "Ask for the quote" }),
    market("Fixture Undated"),
    market("Fixture Past", { followUpDate: "2026-12-19", status: "declined", declineReason: "Roof age" }),
    market("Fixture South", { followUpDate: "2027-01-05", status: "quoted", premiumCents: 1000 }),
  ],
});
const followUps = (patch: Partial<Book>, plan = chased, on = day) => {
  const changed = { ...book, renewalsheets: [plan], ...patch };
  const listed = homeWork(changed, on).filter((r) => r.record.kind === "renewalsheets");
  // The account's own list always agrees with My day.
  const own = accountAttention(
    accountBook(changed, "account", ["policies", "renewals", "renewalsheets"]),
    on,
  ).filter((r) => r.record.kind === "renewalsheets");
  assert.deepEqual(
    own.map((r) => [r.title, r.detail, r.date, r.ownerId]),
    listed.map((r) => [r.title, r.detail, r.due, r.ownerId]),
  );
  // One sheet can owe several rows, so its ID alone can't tell them apart.
  assert.equal(new Set(own.map((r) => r.key)).size, own.length);
  return listed;
};
const chasing = followUps({});
assert.deepEqual(
  chasing.map((r) => [r.title, r.detail, r.due, r.path, r.opens]),
  [
    [
      "Follow up with Fixture North",
      "Renewal sheet · Ask for the quote",
      "2026-12-20",
      "renewals/sheet/account/2027-02-01?step=chased",
      "sheet",
    ],
    [
      "Follow up with Fixture South",
      "Renewal sheet",
      "2027-01-05",
      "renewals/sheet/account/2027-02-01?step=chased",
      "sheet",
    ],
  ],
);
assert.equal(new Set(chasing.map((r) => r.key)).size, 2);
// The sheet's owner chases them, or whoever owns the renewal when the sheet names nobody.
assert.deepEqual(new Set(chasing.map((r) => r.ownerId)), new Set(["member"]));
assert.equal(followUps({}, sheet("owned", { ...chased.data, ownerId: "lead" }))[0].ownerId, "lead");
assert.equal(followUps({ renewals: [] })[0].ownerId, null);
// They stop with the renewal: closed, renewed, not renewed or cancelled.
const closedCases = ["renewed", "lost", "partial"].map((stage) =>
  renewal(stage, { stage, policyIds: [policy.id, unpriced.id] }),
);
for (const record of closedCases) assert.equal(followUps({ renewals: [record] }).length, 0);
const next = {
  ...policy,
  id: "next",
  data: {
    ...policy.data,
    effectiveDate: "2027-02-01",
    expirationDate: "2028-02-01",
    previousPolicyId: policy.id,
  },
} as AmsRecord<"policies">;
const ended = (status: string) =>
  ({ ...policy, data: { ...policy.data, status } }) as AmsRecord<"policies">;
for (const policies of [[policy, next], [ended("nonrenewed")], [ended("cancelled")]])
  assert.equal(followUps({ renewals: [], policies }).length, 0);
// One policy still open on that date keeps them, and so does a prospect's draft.
assert.equal(followUps({ renewals: [], policies: [policy, next, unpriced] }).length, 2);
assert.equal(followUps({ renewals: [], policies: [ended("draft")] }).length, 2);
// A policy date that was corrected leaves its sheet behind. The dates still count.
assert.equal(followUps({ renewals: [], policies: [] }).length, 2);
// So does the right date, when the closed renewal was about the wrong one.
const mistaken = renewal("mistaken", {
  stage: "lost",
  expirationDate: "2026-08-01",
  closedAt: "2026-07-01T15:00:00.000Z",
});
assert.equal(followUps({ renewals: [mistaken], policies: [policy] }).length, 2);
// An open renewal keeps them after a next term is issued, in case the agency is still
// shopping, but only until the renewal date. Closing it ends them at once.
const both = { renewals: [renewal("open")], policies: [policy, next] };
assert.equal(followUps(both).length, 2);
assert.equal(followUps(both, chased, "2027-01-31").length, 2);
assert.equal(followUps(both, chased, "2027-02-01").length, 0);
// A cancelled policy has nothing to shop, whatever is still open.
const dropped = { ...policy, data: { ...policy.data, cancellationDate: "2026-12-15" } };
assert.equal(followUps({ renewals: [renewal("open")], policies: [dropped] }).length, 0);
// A nonrenewal is the reason to shop until the date, and the end of it after.
const notice = {
  ...policy,
  data: {
    ...policy.data,
    nonrenewal: { noticeDate: "2026-12-01", reason: "Roof age", sourceReference: "Letter" },
  },
};
for (const renewals of [[], [renewal("open")]]) {
  assert.equal(followUps({ renewals, policies: [notice] }).length, 2);
  assert.equal(followUps({ renewals, policies: [notice] }, chased, "2027-02-01").length, 0);
}
// A renewal closed by mistake and opened again counts as open.
assert.equal(followUps({ renewals: [...closedCases, renewal("again")], policies: [policy] }).length, 2);
// Once the sheet's own step is done, its page shows the open renewal's owner. So does My day.
const handed = sheet("handed", {
  ...chased.data,
  nextAction: "Ask for the roof age",
  dueDate: "2026-12-10",
  ownerId: "lead",
  stepDone: true,
});
assert.equal(followUps({}, handed)[0].ownerId, "member");
// With several open renewals on the date, one without an owner doesn't hide the others.
const unowned = renewal("unowned", { ownerId: null });
assert.equal(followUps({ renewals: [unowned, renewal("owned")] })[0].ownerId, "member");
assert.equal(followUps({ renewals: [] }, handed)[0].ownerId, "lead");
// An archived account has left Renewals, and My day lets go of its sheets too.
const [holder] = book.accounts as AmsRecord<"accounts">[];
for (const patch of [
  { accounts: [], archivedAccounts: [{ ...holder, archivedAt: "2026-12-20T15:00:00.000Z" }] },
  { accounts: [{ ...holder, data: { ...holder.data, status: "archived" as const } }] },
])
  assert.deepEqual(
    homeWork({ ...book, renewals: [], renewalsheets: [chased, planned], ...patch }, day).filter(
      (r) => r.record.kind === "renewalsheets",
    ),
    [],
  );
console.log("My day opens the renewal sheet and lists each market with a follow-up date.");
