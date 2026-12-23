import assert from "node:assert/strict";
import {
  AmsPolicySchema,
  AmsRenewalSchema,
  AmsTaskSchema,
  type AmsRole,
} from "@openams/contracts";
import {
  elapsed,
  matches,
  reportCsv,
  reportRows,
  summarize,
  workload,
  termsWithoutCase,
} from "../src/features/agency/renewal-report-model";
import { csvText } from "../src/features/agency/csv-export";
import type {
  AgencySession,
  AmsRecord,
  Book,
} from "../src/features/agency/model";

const day = "2026-12-21",
  at = day + "T12:00:00.000Z";
const session = (role: AmsRole) =>
  ({
    actor: { role, userId: "manager", tenantId: "fictional", name: "Team" },
    members: [
      {
        id: "worker",
        role: "member",
        name: "Service desk",
        active: true,
        email: "rep@example.test",
      },
      {
        id: "former",
        role: "member",
        name: "Former",
        active: false,
        email: "former@example.test",
      },
    ],
    readableKinds: [],
    writableKinds: [],
    workspaceName: "Fixture",
    timeZone: "America/Chicago",
  }) as AgencySession;
const manager = session("manager");
const term = (id: string, expires = "2027-01-01", status = "active") =>
  ({
    id,
    data: AmsPolicySchema.parse({
      accountId: "a",
      number: id,
      carrier: "Example Mutual",
      line: "Equipment",
      effectiveDate: "2026-04-01",
      expirationDate: expires,
      premiumCents: 160000,
      status,
    }),
  }) as AmsRecord<"policies">;
const row = (id: string, patch: Record<string, unknown>) =>
  ({
    id,
    createdAt: at,
    data: AmsRenewalSchema.parse({
      title: id,
      policyIds: [id],
      accountId: "a",
      ownerId: "worker",
      nextAction: "Check schedule",
      expirationDate: "2027-01-01",
      ...patch,
    }),
  }) as AmsRecord<"renewals">;
const task = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    data: AmsTaskSchema.parse({
      title: "Review",
      renewalId: "waiting",
      renewalReview: true,
      dueDate: day,
      ...extra,
    }),
  }) as AmsRecord<"tasks">;
const checkIn = {
  sideMessage: "yes",
  previousSystem: "yes",
  reason: "Original schedule",
  spreadsheet: "no",
  at,
  by: "worker",
};
const book: Book = {
  accounts: [
    {
      id: "a",
      data: { name: "Fixture Company", serviceOwnerId: "worker" },
    } as AmsRecord<"accounts">,
  ],
  policies: [
    "waiting",
    "second",
    "today",
    "lost",
    "partial",
    "retained",
    "historical",
  ].map((id) => term(id)),
  renewals: [
    row("waiting", {
      policyIds: ["waiting", "second"],
      firstAssignedAt: at,
      followUpDate: "2026-12-20",
      premiumReview: {
        status: "waiting",
        taskId: "task",
        offers: [],
        history: [
          {
            type: "duplicate",
            at,
            by: "worker",
            ownerId: "worker",
            nextAction: "Check",
            dueDate: day,
            reason: "Repeat receipt",
          },
        ],
      },
    }),
    row("today", {
      ownerId: "former",
      followUpDate: day,
      nextAction: "",
      firstAssignedAt: null,
    }),
    row("lost", {
      stage: "lost",
      outcomeReason: "Moved",
      checkIn,
      firstAssignedAt: day + "T14:00:00.000Z",
      firstOverdueDate: "2026-12-18",
    }),
    row("partial", {
      stage: "partial",
      checkIn: { ...checkIn, spreadsheet: "yes", sideMessage: "no" },
    }),
    row("retained", { stage: "renewed" }),
    row("historical", {
      ownerId: null,
      firstAssignedAt: day + "T11:00:00.000Z",
    }),
    { ...row("archived", {}), archivedAt: at },
    row("other", { accountId: "missing" }),
  ],
  tasks: [
    task("task", { status: "waiting" }),
    task("unrelated", { renewalReview: undefined }),
    task("done", { status: "done" }),
    { ...task("archived"), archivedAt: at },
  ],
};
for (const role of ["viewer", "accountant", "member"] as const) {
  assert.deepEqual(reportRows(book, session(role), day), []);
  assert.deepEqual(termsWithoutCase(book, session(role), day), { upcoming: [], ended: [] });
}
const rows = reportRows(book, manager, day);
assert.deepEqual(reportRows(book, session("admin"), day), rows);
const { counts, median, sideKnown } = summarize(rows);
assert.equal(counts.all, 6);
assert.equal(counts.open, 3);
assert.equal(counts.unassigned, 2);
assert.equal(counts.missing, 1);
assert.equal(counts.overdue, 1);
assert.equal(counts.late, 2);
assert.equal(counts.waiting, 1);
assert.equal(counts.handoff, 1);
assert.equal(counts.duplicate, 0);
assert.equal(counts.issue, 0);
assert.equal(counts.measured, 2);
assert.equal(median, 3600000);
assert.equal(elapsed(median), "1.0 hr");
assert.equal(summarize([]).median, null);
assert.equal(counts.closed, 3);
assert.equal(counts.partial, 1);
assert.equal(counts.renewed, 1);
assert.equal(counts.lost, 1);
assert.equal(counts.without, 1);
assert.equal(counts.unknown, 1);
assert.equal(sideKnown, 2);
assert.equal(counts.side, 1);
assert.equal(rows[0].path, "renewals/marketing/waiting");
assert.deepEqual(
  workload(rows, day).map((g) => [g.name, g.open, g.overdue, g.today]),
  [
    ["Service desk", 1, 1, 0],
    ["Unassigned", 2, 0, 1],
  ],
);
assert.equal(
  summarize(
    reportRows({ ...book, tasks: [task("task"), task("extra")] }, manager, day),
  ).counts.duplicate,
  1,
);
assert.equal(
  summarize(reportRows({ ...book, tasks: [] }, manager, day)).counts.issue,
  1,
);
const csv = reportCsv(
  rows.filter((r) => matches(r, "late")),
  day,
);
assert.equal(csv.length, 3);
assert.ok(csv[2].includes("Original schedule"));
assert.equal(
  csvText([["  =1+1", 'a"b', "@x"]]),
  '\uFEFF"\'  =1+1","a""b","\'@x"',
);
const imported = {
  ...book,
  policies: [
    ...book.policies!,
    term("expiring", "2027-03-21"),
    term("outside", "2027-03-22"),
    term("expired", day),
    term("draft", "2027-02-03", "draft"),
    { ...term("archived"), archivedAt: at },
  ],
};
const { upcoming: gaps, ended } = termsWithoutCase(imported, manager, day);
assert.deepEqual(
  gaps.map((g) => g.id),
  ["expiring"],
);
assert.deepEqual(
  ended.map((g) => [g.id, g.note]),
  [["expired", "Review policy"]],
);
assert.equal(gaps[0].path, "services/postbind/expiring");
assert.equal(gaps[0].owner, "Service desk");
// A next term that another system wrote its own way counts too, once it is issued.
const following = (status: string, patch: Partial<AmsRecord<"policies">["data"]>) => {
  const next = term("following", "2028-03-21", status);
  Object.assign(next.data, { number: "EXPIRING", effectiveDate: "2027-03-21" }, patch);
  return termsWithoutCase({ ...imported, policies: [...imported.policies, next] }, manager, day).upcoming[0].note;
};
assert.equal(gaps[0].note, "Review policy");
assert.equal(following("active", {}), "Next term on file, not linked");
assert.equal(following("draft", {}), "Review policy");
assert.equal(following("active", { effectiveDate: "2027-03-22" }), "Review policy");
assert.equal(following("active", { number: "X-1", previousPolicyId: "expiring" }), "Check linked replacement");
// Entered twice, neither of the two has it.
const [again, next] = [term("again", "2027-03-21"), term("next", "2028-03-21")];
Object.assign(again.data, { number: "Expiring" });
Object.assign(next.data, { number: "EXPIRING", effectiveDate: "2027-03-21" });
assert.deepEqual(
  termsWithoutCase({ ...imported, policies: [...imported.policies, again, next] }, manager, day)
    .upcoming.map((row) => [row.id, row.note]),
  ["expiring", "again"].map((id) => [id, "Check for a policy entered twice"]),
);
// Cancelled from its first day, it never took over. Cancelled later, it did.
assert.equal(following("cancelled", { cancellationDate: "2027-03-21" }), "Review policy");
assert.equal(following("cancelled", { cancellationDate: "2027-03-22" }), "Next term on file, not linked");
// Ended with nothing to take over: for ninety days, and unless a person said what became of it.
const past = (
  expires: string,
  patch: Partial<AmsRecord<"policies">["data"]> = {},
  also: Partial<Book> = {},
) => {
  const policy = term("past", expires);
  Object.assign(policy.data, { effectiveDate: "2025-12-01" }, patch);
  const found = termsWithoutCase(
    { ...book, ...also, policies: [policy, ...(also.policies ?? [])] },
    manager,
    day,
  );
  return found.ended.map((row) => [row.expires, row.path]);
};
const taking = (patch: Partial<AmsRecord<"policies">["data"]>) => {
  const next = term("next", "2027-12-01");
  Object.assign(next.data, { number: "past", effectiveDate: "2026-12-01" }, patch);
  return { policies: [next] };
};
const listed = [["2026-12-01", "services/postbind/past"]];
assert.deepEqual(past("2026-12-01"), listed);
assert.deepEqual(past("2026-09-22").length, 1);
assert.deepEqual(past("2026-09-21"), []);
assert.deepEqual(past("2026-12-01", { status: "cancelled", cancellationDate: "2026-11-01" }), []);
assert.deepEqual(
  past("2026-12-01", { nonrenewal: { noticeDate: "2026-10-01", sourceReference: "Notice", reason: "Carrier left" } }),
  [],
);
assert.deepEqual(past("2026-12-01", {}, { renewals: [row("past", { expirationDate: "2026-12-01" })] }), []);
// One that was closed counts for the end date it was about, not for the right one.
for (const [expirationDate, expected] of [["2026-12-01", []], ["2025-12-01", listed]] as const)
  assert.deepEqual(past("2026-12-01", {}, { renewals: [row("past", { expirationDate, stage: "lost", outcomeReason: "Moved", closedAt: at })] }), expected);
assert.deepEqual(past("2026-12-01", {}, taking({})), []);
assert.deepEqual(past("2026-12-01", {}, taking({ number: "X-2", previousPolicyId: "past" })), []);
// It starts two weeks later, so nothing took over the day the policy ended.
assert.deepEqual(
  past("2026-12-01", {}, taking({ previousPolicyId: "past", effectiveDate: "2026-12-15" })),
  listed,
);
console.log(
  "Renewal operations passed for role scope, timing, deadlines, tasks, feedback, outcomes, exports and terms without a case.",
);
