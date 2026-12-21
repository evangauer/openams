import assert from "node:assert/strict";
import {
  AmsPolicySchema,
  AmsRenewalSchema,
  type AmsRecord,
  type RenewalOffer,
} from "@openams/contracts";
import {
  comparePremium,
  replacementEvidence,
} from "../src/features/agency/premium-comparison";
import {
  managerNames,
  portalLinkBlock,
  portalRenewals,
  renewalCases,
  type Policy,
  type Renewal,
} from "../src/features/agency/renewal-model";
import { accountAttention } from "../src/features/agency/account-model";
import { serviceBook } from "../src/features/agency/servicing-model";
import type { Book } from "../src/features/agency/model";

const policy = {
  id: "term",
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
    coverages: [{ name: "Machinery", limit: "$15,000", deductible: "$500" }],
  }),
} as Policy;
const offer: RenewalOffer = {
  policyId: policy.id,
  policyVersion: policy.version,
  premiumCents: 192000,
  effectiveDate: "2027-02-01",
  expirationDate: "2028-02-01",
  coverage: "matches",
  document: { id: "source", version: "v1" },
  reference: "Schedule 02",
};
const compare = (patch: Partial<RenewalOffer>) =>
  comparePremium(policy, { ...offer, ...patch }, 1500);
assert.equal(compare({}).change, "+$320.00 (+20%)");
assert.equal(compare({}).flagged, true);
assert.equal(compare({ premiumCents: 184000 }).flagged, true);
assert.equal(compare({ premiumCents: 183999 }).flagged, false);
assert.equal(compare({ premiumCents: 144000 }).change, "−$160.00 (−10%)");
assert.equal(compare({ premiumCents: 160000 }).flagged, false);
assert.equal(compare({ effectiveDate: "2027-02-02" }).flagged, false);
for (const result of [
  compare({ premiumCents: null }),
  compare({ premiumCents: 0 }),
  compare({ coverage: "changed" }),
  compare({ coverage: "unknown" }),
  compare({ effectiveDate: null }),
  compare({ expirationDate: null }),
  compare({ expirationDate: "2027-08-01" }),
  compare({ policyVersion: "stale" }),
  comparePremium(
    { ...policy, data: { ...policy.data, premiumCents: 0 } },
    offer,
    1500,
  ),
  comparePremium(undefined, offer, 1500),
]) {
  assert.ok(result.reason);
  assert.equal(result.flagged, false);
  assert.equal(result.change, "");
}
const replacement = {
  ...policy,
  id: "replacement",
  data: {
    ...policy.data,
    effectiveDate: "2027-02-01",
    expirationDate: "2028-02-01",
    previousPolicyId: policy.id,
    premiumCents: 192000,
  },
};
assert.equal(replacementEvidence(policy, replacement).coverage, "matches");
assert.equal(
  replacementEvidence(policy, {
    ...replacement,
    data: {
      ...replacement.data,
      coverages: [{ ...policy.data.coverages[0], deductible: "$750" }],
    },
  }).coverage,
  "changed",
);
const r = {
  id: "case",
  data: AmsRenewalSchema.parse({
    accountId: "account",
    policyIds: [policy.id],
    expirationDate: policy.data.expirationDate,
    title: "Fixture review",
    ownerId: "rep",
    followUpDate: "2026-12-01",
    nextAction: "Check schedule",
  }),
} as Renewal;
const book: Book = {
  accounts: [
    {
      id: "account",
      data: { name: "Fictional Mill" },
    } as AmsRecord<"accounts">,
  ],
  policies: [policy, replacement],
  renewals: [r],
};
assert.equal(
  renewalCases(book)[0].attention?.comparison?.change,
  "+$320.00 (+20%)",
);
book.workspace = [
  {
    id: "agency",
    data: { renewalIncreaseBps: 2001 },
  } as AmsRecord<"workspace">,
];
assert.equal(renewalCases(book)[0].attention, undefined);
const review = {
  taskId: "task",
  status: "reviewed" as const,
  history: [],
  offers: [offer],
};
book.renewals = [{ ...r, data: { ...r.data, premiumReview: review } }];
assert.equal(renewalCases(book)[0].attention?.comparison?.stale, true);
book.documents = [{ id: "source", version: "v1" } as AmsRecord<"documents">];
assert.equal(renewalCases(book)[0].attention, undefined);
book.tasks = [
  {
    id: "task",
    data: { status: "open", renewalReview: true, renewalId: r.id },
  } as AmsRecord<"tasks">,
];
assert.equal(
  accountAttention(book, "2026-12-02").filter(
    (item) => item.record.id === "task" || item.record.id === r.id,
  ).length,
  1,
);
const rows = serviceBook(book, [], "2027-05-01").rows;
assert.equal(rows.length, 1);
assert.equal(rows[0].renewalId, r.id);
assert.equal(rows[0].detail, "Check schedule");
book.renewals = [{ ...r, data: { ...r.data, stage: "lost" } }];
assert.equal(renewalCases(book)[0].attention, undefined);
assert.equal(serviceBook(book, [], "2027-05-01").rows.length, 0);
// A portal conversation stays with the account it was opened on.
const holder = { id: "account", data: { status: "active" } } as AmsRecord<"accounts">;
const linked = (stage: string, kind: "portal" | "mail") =>
  ({
    ...r,
    data: {
      ...r.data,
      stage,
      premiumReview: {
        ...review,
        intake: [
          kind === "portal"
            ? { source: { kind, id: "request", version: 2 }, policyId: policy.id }
            : { source: { kind, id: "email", version: "v1" }, policyId: policy.id },
        ],
      },
    },
  }) as Renewal;
book.renewals = [linked("review", "portal")];
assert.equal(portalRenewals(book, "account").length, 1);
assert.equal(portalRenewals(book, "other").length, 0);
book.renewals = [linked("review", "mail"), linked("lost", "portal")];
assert.equal(portalRenewals(book, "account").length, 0);
assert.equal(portalLinkBlock(true, holder), null);
assert.equal(portalLinkBlock(false, holder), "portal");
assert.equal(portalLinkBlock(undefined, holder), "portal");
assert.equal(portalLinkBlock(true, undefined), "account");
assert.equal(
  portalLinkBlock(true, {
    ...holder,
    data: { ...holder.data, consolidation: { targetId: "primary" } },
  } as AmsRecord<"accounts">),
  "account",
);
assert.equal(
  portalLinkBlock(true, { ...holder, archivedAt: "2026-12-01T00:00:00.000Z" }),
  "account",
);
const member = (name: string, role: string, active = true) =>
  ({ id: name, name, email: "staff@example.test", role, active }) as never;
assert.equal(
  managerNames([
    member("Ada", "admin"),
    member("Bo", "member"),
    member("Cy", "manager", false),
    member("Di", "manager"),
  ]),
  "An administrator or manager (Ada, Di)",
);
assert.equal(managerNames([]), "An administrator or manager");
console.log(
  "Renewal premium comparison, manual review, queue and portal-link checks passed.",
);
