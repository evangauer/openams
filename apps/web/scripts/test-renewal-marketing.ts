import {
  caseAlerts,
  crossSells,
  shoppingInstructions,
} from "../src/features/agency/renewal-review";

import assert from "node:assert/strict";
import {
  AmsAccountSchema,
  AmsOpportunitySchema,
  AmsPolicySchema,
  AmsRenewalMarketingSchema,
  AmsRenewalSchema,
  isRenewalClosed,
  type AmsRecord,
} from "@openams/contracts";
import { accountAttention } from "../src/features/agency/account-model";
import type { Book } from "../src/features/agency/model";
import {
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
      opportunityVersion: a.version,
      replacementVersion: issued.version,
    },
    {
      policyId: other.id,
      opportunityVersion: b.version,
      replacementVersion: null,
    },
  ],
});
const quoted = (base: number, premium: number) => ({
  ...current,
  lines: [
    {
      ...line,
      deal: {
        ...a,
        data: {
          ...a.data,
          currentPremiumCents: base,
          markets: [
            { ...a.data.markets[0], premiumCents: premium },
            a.data.markets[1],
          ],
        },
      },
    },
  ],
});
assert.equal(
  caseAlerts(quoted(10000, 11000), 10)[0].change,
  "+$10.00 (+10.0%)",
);
assert.equal(caseAlerts(quoted(10000, 10999), 10).length, 0);
assert.equal(caseAlerts(quoted(10000, 11001), 10.01).length, 1);
assert.equal(caseAlerts(quoted(10000, 9900), 1).length, 0);
assert.equal(caseAlerts(quoted(0, 10000), 1).length, 0);
assert.equal(
  caseAlerts({ ...quoted(10000, 13000), closed: true }, 10).length,
  0,
);
const stale = quoted(10000, 12000);
stale.lines[0].policy = { ...policy, version: "stale" };
assert.equal(caseAlerts(stale, 10).length, 0);
const brief = shoppingInstructions(line);
assert.match(brief, /Equipment.*2027-04-01/);
assert.doesNotMatch(brief, /F-04|Internal|Example Mill/);
const home = { ...policy, data: { ...policy.data, line: "Homeowners" } };
const auto = {
  ...other,
  data: { ...other.data, line: "Personal Auto", accountId: account.id },
};
const day = "2027-01-08";
const opportunities = (policies: Policy[], deals: (typeof a)[] = []) =>
  crossSells({ ...book, policies, opportunities: deals }, day).map(
    (x) => x.line,
  );
assert.deepEqual(opportunities([home, home]), ["Personal auto"]);
assert.deepEqual(opportunities([home, auto]), ["Personal umbrella"]);
assert.deepEqual(
  opportunities([home], [{ ...a, data: { ...a.data, line: "Auto" } }]),
  [],
);
assert.deepEqual(opportunities([{ ...home, archivedAt: at }]), []);
assert.deepEqual(
  opportunities([{ ...home, data: { ...home.data, expirationDate: day } }]),
  [],
);
assert.deepEqual(
  opportunities([
    home,
    { ...auto, data: { ...auto.data, effectiveDate: "2027-02-01" } },
  ]),
  [],
);
assert.deepEqual(
  opportunities([{ ...home, data: { ...home.data, line: "BOP" } }]),
  ["Cyber"],
);
assert.deepEqual(
  opportunities([{ ...auto, data: { ...auto.data, line: "Commercial auto" } }]),
  ["Commercial umbrella"],
);

console.log(
  "Renewal marketing queue, account links, quote changes, review and partial retention passed.",
);
