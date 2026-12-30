import { dashboardRows, nextStep, linkedMarkets, stepOptions, tabs } from "../src/features/agency/renewal-dashboard-model";
import { compareEdits, recoveryTarget } from "../src/features/agency/renewal-steps";
import assert from "node:assert/strict";
import {
  AmsAccountSchema,
  AmsOpportunitySchema,
  AmsPolicySchema,
  AmsRenewalMarketingSchema,
  AmsRenewalSchema,
  AmsRenewalSheetSchema,
  isRenewalClosed,
  type AmsRecord,
} from "@openams/contracts";
import { accountAttention } from "../src/features/agency/account-model";
import type { Book } from "../src/features/agency/model";
import {
  followingTerms,
  isFollowed,
  lossRunRequest,
  marketingData,
  marketingPath,
  outcomeLabel,
  premiumChange,
  renewalCases,
  sourceWarning,
  type Policy,
  type Renewal,
} from "../src/features/agency/renewal-model";

const version = "a".repeat(64);
const at = "2027-01-12T12:00:00.000Z";
const account = {
  id: "primary",
  data: AmsAccountSchema.parse({
    name: "Fixture workshop",
    legalName: "Example Mill LLC",
    notes: "Internal account review",
    consolidatedAccountIds: ["previous"],
  }),
} as AmsRecord<"accounts">;
const previous = {
  id: "previous",
  archivedAt: at,
  data: { consolidation: { targetId: account.id } },
} as AmsRecord<"accounts">;
const policy = {
  id: "first",
  version,
  data: AmsPolicySchema.parse({
    number: "F-04",
    line: "Equipment",
    carrier: "Example East",
    status: "active",
    accountId: previous.id,
    premiumCents: 591075,
    notes: "Internal policy note",
    effectiveDate: "2026-04-01",
    expirationDate: "2027-04-01",
  }),
} as Policy;
const other = {
  ...policy,
  id: "second",
  data: {
    ...policy.data,
    number: "F-05",
    line: "Liability",
    premiumCents: 10000,
  },
};
const renewal = {
  id: "case",
  data: AmsRenewalSchema.parse({
    accountId: previous.id,
    title: "Annual review",
    stage: "collecting",
    expirationDate: policy.data.expirationDate,
    policyIds: [policy.id, other.id],
    marketing: [
      { policyId: policy.id, opportunityId: "a", draftId: "issued" },
      { policyId: other.id, opportunityId: "b" },
    ],
    ownerId: "agent",
    followUpDate: "2027-02-01",
  }),
} as Renewal;
const placement = (p: Policy, id: string) =>
  ({
    id,
    version: id.repeat(64),
    data: AmsOpportunitySchema.parse({
      accountId: p.data.accountId,
      producerId: "agent",
      title: "Annual review",
      line: p.data.line,
      targetYear: 2027,
      stage: "quoted",
      renewal: {
        caseId: renewal.id,
        policyId: p.id,
        policyRevision: 2,
        policyVersion: version,
        at,
        by: "agent",
      },
      preparation: {
        requirements: [
          {
            id: "renewal_losses",
            label: "Loss runs",
            status: "requested",
            dueDate: "2027-01-17",
            note: "Private evidence",
          },
          {
            id: "renewal_exposures",
            label: "Updated operations",
            status: "received",
            note: "Internal reference",
          },
        ],
      },
      markets: [
        {
          id: "east",
          carrier: "Example East",
          status: "quoted",
          submittedOn: "2027-01-08",
          premiumCents: 630000,
        },
        {
          id: "west",
          carrier: "Example West",
          status: "submitted",
          submittedOn: "2027-01-09",
          tracking: {
            activityId: "event",
            lastContactOn: "2027-01-09",
            followUpOn: "2027-01-15",
          },
        },
      ],
    }),
  }) as AmsRecord<"opportunities">;
const a = placement(policy, "a");
const b = placement(other, "b");
const issued = {
  ...policy,
  id: "issued",
  version: "d".repeat(64),
  data: {
    ...policy.data,
    number: "F-06",
    previousPolicyId: policy.id,
    accountId: account.id,
    effectiveDate: "2027-04-01",
    expirationDate: "2028-04-01",
  },
};
const book: Book = {
  accounts: [account],
  archivedAccounts: [previous],
  policies: [
    policy,
    other,
    issued,
    { ...issued, id: "archive", archivedAt: at },
    { ...issued, id: "cross", data: { ...issued.data, accountId: "another" } },
    { ...issued, id: "draft", data: { ...issued.data, status: "draft" } },
  ],
  renewals: [renewal, { ...renewal, id: "old", archivedAt: at }],
  opportunities: [a, b],
};
// Include consolidated prospects once, without counting existing cases as leads.
const prospects: Book = {
  ...book,
  policies: [
    { ...other, data: { ...other.data, expirationDate: "2027-04-02" } },
    policy,
    { ...policy, id: "archived", archivedAt: at },
    { ...policy, id: "draft", data: { ...policy.data, status: "draft" } },
    { ...policy, id: "cancelled", data: { ...policy.data, status: "cancelled" } },
    { ...policy, id: "missing", data: { ...policy.data, accountId: "unavailable" } },
  ],
  renewals: [],
};
const pipeline = dashboardRows(prospects, "2027-01-31");
assert.deepEqual(pipeline.map(r => [r.account.id, r.days, r.prospect, r.opens]), [
  [account.id, 60, true, "2027-01-31"], [account.id, 61, true, "2027-02-01"],
]);
assert.equal(pipeline[0].policies.length, 2);
assert.equal(dashboardRows(prospects, "2027-04-02")[0].days, -1);
assert.equal(dashboardRows({ ...prospects, accounts: [] }, "2027-01-31").length, 0);

const [combined] = dashboardRows(book, "2027-01-31");
assert.equal(combined.policies.length, 2);
assert.equal(combined.cases.length, 1);
assert.ok(linkedMarkets(combined).length >= 2);
const [planned] = dashboardRows({
  ...prospects,
  renewalsheets: [{
    id: "sheet",
    data: AmsRenewalSheetSchema.parse({
      accountId: account.id, expirationDate: "2027-04-01", nextAction: "Ask about the roof",
      items: [{ title: "Roof photo", from: "client", received: false }],
    }),
  } as AmsRecord<"renewalsheets">],
}, "2027-01-31");
assert.equal(planned.waiting, true);
// Waiting on the client doesn't take an account out of the 60-day window.
const listed = (row: typeof planned) => Object.keys(tabs).filter((name) => tabs[name](row));
assert.deepEqual(listed(planned), ["All", "Market now", "Waiting on client", "Prospects"]);
assert.deepEqual(listed(pipeline[1]), ["All", "Prospects"]);
const [lastDay] = dashboardRows(prospects, "2027-04-01");
assert.deepEqual(listed(lastDay), ["All", "Market now", "Prospects"]);
const [passed] = dashboardRows(prospects, "2027-04-02");
assert.deepEqual(listed(passed), ["All", "Past renewal date", "Prospects"]);
assert.equal(nextStep(planned).nextAction, "Ask about the roof");
const [closedRow] = dashboardRows({
  ...book, policies: [policy, other],
  renewals: [{ ...renewal, data: { ...renewal.data, stage: "lost" } }],
}, "2027-04-02");
assert.equal(closedRow.active, false);

const rows = renewalCases(book);
assert.equal(rows.length, 1);
const [current] = rows;
const [line, second] = current.lines;
assert.equal(current.account, account);
assert.equal(current.premium, 601075);
assert.equal(current.quotes, 2);
assert.equal(current.due, "2027-01-15");
assert.equal(current.outcome, undefined);
assert.equal(line.deal, a);
assert.deepEqual(line.issued, [issued]);
assert.deepEqual(second.issued, []);
assert.equal(
  renewalCases({ ...book, opportunities: [{ ...b, id: a.id }] })[0].lines[0]
    .deal,
  undefined,
);
assert.equal(
  marketingPath(renewal.id, other.id),
  "renewals/marketing/case/second",
);
assert.match(sourceWarning(a.data, policy), /loss run/);
assert.match(
  sourceWarning(a.data, { ...policy, version: issued.version }),
  /changed/,
);
assert.equal(
  sourceWarning(
    { ...a.data, preparation: { ...a.data.preparation!, requirements: [] } },
    policy,
  ),
  "",
);
const draft = lossRunRequest(account, policy);
assert.match(draft, /Example Mill LLC.*Equipment.*F-04/);
assert.doesNotMatch(draft, /Internal|Private|5910|agent|Another/);
assert.equal(premiumChange(630000, 591075), "+$389.25 (+6.6%)");
assert.equal(premiumChange(552025, 591075), "−$390.50 (−6.6%)");
assert.equal(premiumChange(100, 0), "+$1.00");
assert.equal(premiumChange(0, 0), "Unchanged");

const form = new FormData();
form.set("producerId", "agent");
form.set("dueDate", "2027-01-12");
form.set("incumbent", "on");
form.set("markets", "  Example West  \r\n\nExample North ");
assert.deepEqual(
  AmsRenewalMarketingSchema.parse(marketingData("start", form, current, line)),
  {
    type: "start",
    policyId: policy.id,
    policyVersion: version,
    producerId: "agent",
    dueDate: "2027-01-12",
    markets: ["Example East", "Example West", "Example North"],
  },
);
const won = {
  ...a,
  data: { ...a.data, stage: "won" as const, policyId: issued.id, closedAt: at },
};
const lost = {
  ...b,
  data: { ...b.data, stage: "lost" as const, closedAt: at },
};
const [mixed] = renewalCases({ ...book, opportunities: [won, lost] });
assert.equal(mixed.outcome, "partial");
assert.equal(mixed.closed, false);
assert.equal(mixed.quotes, 0);
assert.equal(outcomeLabel(mixed.outcome), "Partially renewed");
assert.ok(isRenewalClosed(mixed.outcome));
const closed = {
  ...renewal,
  data: {
    ...renewal.data,
    stage: mixed.outcome,
    replacementPolicyIds: [issued.id],
  },
};
const completed: Book = {
  renewals: [closed],
  policies: [policy, other, issued],
};
assert.deepEqual(accountAttention(completed, "2027-03-15"), []);
const notice = {
  ...other,
  data: {
    ...other.data,
    nonrenewal: {
      noticeDate: "2027-01-12",
      reason: "Line discontinued",
      sourceReference: "Record X-82",
    },
  },
};
const cancelled = {
  ...policy,
  data: { ...policy.data, cancellationDate: "2027-03-20" },
};
assert.deepEqual(
  accountAttention(
    { ...completed, policies: [notice, cancelled] },
    "2027-03-15",
  ).map((i) => i.detail),
  ["Cancellation scheduled", "Nonrenewal notice on file"],
);
assert.equal(
  renewalCases({
    ...book,
    opportunities: [won, lost],
    policies: [policy, other],
  })[0].outcome,
  undefined,
);
const finish = () => marketingData("finish", form, mixed, mixed.lines[0]);
assert.equal(AmsRenewalMarketingSchema.safeParse(finish()).success, false);
form.set("reviewed", "on");
assert.deepEqual(AmsRenewalMarketingSchema.parse(finish()), {
  type: "finish",
  reviewed: true,
  terms: [
    {
      policyId: policy.id,
      policyVersion: policy.version,
      opportunityVersion: a.version,
      replacementVersion: issued.version,
    },
    {
      policyId: other.id,
      policyVersion: other.version,
      opportunityVersion: b.version,
      replacementVersion: null,
    },
  ],
});
// A policy leads to the term that follows it, so nobody creates a second one.
const later = (id: string, data: Partial<Policy["data"]> = {}, archivedAt: string | null = null) =>
  ({
    id,
    archivedAt,
    data: {
      ...policy.data,
      effectiveDate: "2027-04-01",
      expirationDate: "2028-04-01",
      previousPolicyId: policy.id,
      ...data,
    },
  }) as Policy;
const following = (...policies: Policy[]) =>
  followingTerms({ policies: [policy, other, ...policies] } as Book, policy).map((p) => p.id);
assert.deepEqual(following(), []);
assert.deepEqual(following(later("draft", { status: "draft" })), ["draft"]);
assert.deepEqual(following(later("issued")), ["issued"]);
assert.deepEqual(following(later("moved here", { previousPolicyId: null })), ["moved here"]);
assert.deepEqual(following(later("void", { status: "draft" }, at)), []);
assert.deepEqual(following(later("ended", { status: "cancelled", cancellationDate: "2027-09-01" })), []);
assert.deepEqual(following(later("another", { status: "draft", previousPolicyId: other.id })), []);
// Another one is offered until one of them covers the day the policy ends.
const followed = (...policies: Policy[]) =>
  isFollowed(policy, followingTerms({ policies: [policy, other, ...policies] } as Book, policy));
const { expirationDate: end } = policy.data;
assert.equal(end, "2027-04-01");
assert.equal(followed(), false);
assert.equal(followed(later("issued")), true);
assert.equal(followed(later("moved here", { previousPolicyId: null })), true);
assert.equal(followed(later("draft", { status: "draft" })), true);
assert.equal(followed(later("late", { effectiveDate: "2027-05-01" })), false);
assert.equal(followed(later("late draft", { status: "draft", effectiveDate: "2027-05-01" })), false);
assert.equal(followed(later("late", { effectiveDate: "2027-05-01" }), later("month", { status: "draft", expirationDate: "2027-05-01" })), true);
assert.equal(
  followed(later("lapsed", { reinstatements: [{ effectiveDate: "2027-06-01", cancellationDate: end, sourceReference: "R", sourceDocumentId: null }] as Policy["data"]["reinstatements"] })),
  false,
);
console.log(
  "Renewal marketing queue, account links, quote changes, review and partial retention passed.",
);

// A saved checklist must not mask later edits in the marketing case.
const fresh = { ...renewal, data: { ...renewal.data, nextAction: "Check limits" } };
const blankPlan = { ...planned.sheet!, data: { ...planned.sheet!.data, nextAction: "" } };
const [updated] = dashboardRows({ ...book, renewals: [fresh], renewalsheets: [blankPlan] }, "2027-01-31");
assert.equal(nextStep(updated).nextAction, "Check limits");
assert.equal(nextStep(updated).ownerId, fresh.data.ownerId);
assert.equal(accountAttention({ renewalsheets: [planned.sheet!] }, "2027-01-31")[0].title, "Ask about the roof");

// Both former accounts retain their own planning records and dated actions.
const primarySheet = planned.sheet!;
const previousSheet = {
  ...primarySheet, id: "merged-sheet",
  data: { ...primarySheet.data, accountId: "previous", nextAction: "Verify loss runs" },
};
const [joined] = dashboardRows({
  ...prospects, renewalsheets: [primarySheet, previousSheet],
}, "2027-01-31");
assert.equal(joined.sheet?.id, primarySheet.id);
assert.deepEqual(stepOptions(joined).map(x => [x.id, x.step.nextAction, x.sheet?.data.accountId]), [
  [primarySheet.id, "Ask about the roof", account.id],
  [previousSheet.id, "Verify loss runs", "previous"],
]);

// Concurrent non-overlapping changes are safe to reapply. Overlapping edits
// must be shown for review, including a changed checklist or market list.
const originalPlan = primarySheet.data;
const edits = compareEdits(originalPlan,
  { ...originalPlan, split: "50%", items: [] },
  { ...originalPlan, broker: "Current broker", items: [{ ...originalPlan.items[0], received: true }] },
);
assert.deepEqual(edits.conflicts, ["items"]);
assert.deepEqual(edits.result.items, []);
assert.equal(edits.result.split, "50%");
assert.equal(edits.result.broker, "Current broker");

// An action and its completion status belong together in both directions.
const completePlan = { ...originalPlan, stepDone: true };
const newAction = { ...originalPlan, nextAction: "Verify revised terms", dueDate: "2027-02-28" };
for (const [ours, theirs] of [[completePlan, newAction], [newAction, completePlan]]) {
  const comparison = compareEdits(originalPlan, ours, theirs);
  assert.equal(comparison.stepConflict, true);
  assert.ok(comparison.conflicts.includes("stepDone"));
  assert.deepEqual(comparison.result, ours);
  assert.deepEqual(comparison.useSaved, theirs);
}
const nonoverlap = compareEdits(originalPlan, completePlan, { ...originalPlan, broker: "Updated" });
assert.equal(nonoverlap.stepConflict, false);
assert.equal(nonoverlap.result.broker, "Updated");
assert.equal(nonoverlap.result.stepDone, true);
assert.equal(edits.useSaved.split, "50%");
assert.equal(edits.useSaved.items[0].received, true);

// A case can own the only action without hiding a merged plan's checklist.
const secondaryPlan = {
  ...previousSheet, data: { ...previousSheet.data, nextAction: "", broker: "Second plan" },
};
const [withCase] = dashboardRows({
  ...book, renewalsheets: [blankPlan, secondaryPlan],
}, "2027-01-31");
const options = stepOptions(withCase);
assert.equal(options[0].record?.id, renewal.id);
assert.equal(options.filter(option => !option.planOnly).length, 1);
assert.equal(options.find(option => option.planOnly)?.sheet?.data.broker, "Second plan");

// A closed case falls out of the action picker. Keep the draft paired with
// its own sheet, even when another merged plan sorts first.
const lostCase: Renewal = { ...renewal, data: { ...renewal.data, stage: "lost" } };
const [afterClosure] = dashboardRows({
  ...book, renewals: [lostCase], renewalsheets: [secondaryPlan, blankPlan],
}, "2027-01-31");
const afterOptions = stepOptions(afterClosure);
assert.equal(afterOptions[0].sheet?.id, secondaryPlan.id);
const target = recoveryTarget(lostCase, blankPlan);
assert.equal(afterOptions.find(o => o.id === target)?.sheet?.id, blankPlan.id);
assert.equal(recoveryTarget({ ...renewal, archivedAt: at }, blankPlan), blankPlan.id);
assert.equal(recoveryTarget(renewal, blankPlan), renewal.id);
