import assert from "node:assert/strict";
import {
  AmsPolicySchema,
  compareDownload,
  downloadCurrent,
  type AmsBinding,
  type AmsRecord,
} from "@openams/contracts";
import {
  downloadFacts,
  downloadIndex,
  downloadPath,
  due,
  initialFields,
  type Term,
} from "../src/features/agency/download-model";
import { bindingDue, bindingTask } from "../src/features/agency/binding-model";
import type { Book } from "../src/features/agency/model";

const version = "a".repeat(64);
const at = "2027-04-14T12:00:00.000Z";
const applicant = "Fixture Mill";
const account = {
  id: "primary",
  data: { name: applicant },
} as AmsRecord<"accounts">;
const retained = {
  id: "previous",
  archivedAt: at,
  data: { consolidation: { targetId: account.id } },
} as AmsRecord<"accounts">;
const quoted = {
  carrier: "Example East",
  line: "Equipment",
  effectiveDate: "2027-06-01",
  expirationDate: "2028-06-01",
  premiumCents: 121050,
};
const stamp = { by: "producer", at };
const step = {
  ...stamp,
  occurredOn: "2027-04-14",
  reference: "Receipt",
  followUpOn: "2027-05-01",
};
const binding: AmsBinding = {
  ...quoted,
  applicant,
  marketId: "east",
  chosenBy: "Applicant",
  authorization: "Written choice",
  decisionOn: step.occurredOn,
  selected: stamp,
  quoteRevision: 1,
  quoteReference: "Quote",
  proposalReference: "Proposal",
  terms: "Agreed limits",
  recipient: "Desk",
  instructions: "",
  reviewOn: step.followUpOn,
  request: { ...step, text: "Request" },
  confirmation: { ...step, assessment: { status: "matches" } },
  conditions: [],
};
const term = {
  id: "draft",
  version,
  revision: 3,
  data: AmsPolicySchema.parse({
    ...quoted,
    status: "draft",
    accountId: account.id,
    number: "EX-20",
    previousPolicyId: "prior",
  }),
} as Term;
const policy = (id: string, data: Partial<Term["data"]>) => ({
  ...term,
  id,
  data: { ...term.data, ...data },
});
const deal = {
  id: "renewal",
  data: {
    accountId: retained.id,
    binding,
    renewal: { policyId: "prior" },
    expirationDate: quoted.effectiveDate,
  },
} as AmsRecord<"opportunities">;
const other = {
  id: "second",
  data: { name: "Fixture Yard" },
} as AmsRecord<"accounts">;
const newBusiness = {
  ...deal,
  id: "new",
  data: {
    ...deal.data,
    accountId: other.id,
    binding: { ...binding, applicant: other.data.name },
    renewal: undefined,
  },
};
const book: Book = {
  accounts: [account, other],
  archivedAccounts: [retained],
  policies: [
    term,
    policy("prior", { status: "active", previousPolicyId: null }),
    policy("overlap", { effectiveDate: "2027-05-20" }),
    policy("wrong-link", { previousPolicyId: "elsewhere" }),
    policy("unrelated", { carrier: "Fixture West", line: "Auto" }),
    policy("other", { accountId: other.id, previousPolicyId: null }),
    { ...term, id: "archived", archivedAt: at },
  ],
  opportunities: [
    deal,
    newBusiness,
    { ...deal, id: "closed", data: { ...deal.data, closedAt: at } },
    { ...deal, id: "inactive", archivedAt: at },
  ],
};

const queue = downloadIndex(book);
assert.equal(queue.rows.length, 2);
assert.ok(queue.rows.every((row) => row.state === "pending"));
const number = term.data.number;
assert.deepEqual(
  queue.options(number).map(({ policy }) => policy.id),
  ["draft", "other"],
);
assert.equal(queue.options("EX20").length, 0);
const selected = queue.rows.find((r) => r.deal.id === deal.id)!;
assert.equal(selected.account.id, account.id);
assert.deepEqual(
  queue.options(number, selected).map(({ policy }) => policy.id),
  ["draft"],
);
assert.equal(
  downloadPath(undefined, version),
  "documents/reconcile/file/" + version,
);

const facts = {
  ...quoted,
  taxCents: 0,
  feeCents: 0,
  coverage: "matches",
} as const;
const fields = initialFields(facts);
assert.equal(fields.premiumCents, "1210.50");
assert.equal(fields.taxCents, "0.00");
assert.deepEqual(downloadFacts(fields, "matches"), facts);
const unknown = downloadFacts(
  { ...fields, taxCents: "", feeCents: "0.001" },
  "unchecked",
);
assert.deepEqual(compareDownload(binding, term.data, unknown).missing, [
  "Taxes",
  "Fees",
  "Coverage",
]);
const additional = compareDownload(
  binding,
  { ...term.data, feeCents: 50 },
  { ...facts, feeCents: 50 },
);
assert.equal(additional.mustCorrect, false);
assert.deepEqual(additional.differences, ["Fees"]);
const penny = compareDownload(binding, term.data, {
  ...facts,
  premiumCents: 121049,
  coverage: "different",
});
assert.equal(penny.mustCorrect, true);
assert.equal(penny.delta, -1);
assert.deepEqual(penny.differences, ["Premium", "Coverage"]);

const link = {
  policyId: term.id,
  policyVersion: version,
  policyRevision: term.revision,
  policyStatus: "draft",
  reviewId: "review",
  by: "manager",
  at,
  status: "held",
  followUpOn: "2027-04-15",
} as const;
const held = { ...binding, download: link };
const placement = (b: AmsBinding, p = term) =>
  downloadIndex({
    ...book,
    policies: [p],
    opportunities: [{ ...deal, data: { ...deal.data, binding: b } }],
  }).rows[0]!;
assert.equal(placement(held).state, "held");
assert.equal(due(placement(held)), link.followUpOn);
assert.equal(bindingDue(held), link.followUpOn);
assert.match(bindingTask(held), /Carrier download on hold/);
const cleared: AmsBinding = {
  ...binding,
  download: { ...link, status: "cleared", followUpOn: null },
};
assert.equal(placement(cleared).state, "cleared");
assert.equal(placement({ ...cleared, applicant: "Old name" }).state, "stale");
const edited = { ...term, revision: 4, version: "b".repeat(64) };
assert.equal(placement(cleared, edited).state, "stale");
const issued = { ...edited, data: { ...term.data, status: "active" as const } };
assert.equal(placement(cleared, issued).state, "cleared");
assert.equal(downloadCurrent(link, { ...issued, revision: 5 }), false);
assert.equal(
  placement(
    { ...cleared, reconciliation: { policyId: term.id } } as AmsBinding,
    issued,
  ).state,
  "complete",
);
console.log(
  "Download reconciliation passed for exact term selection, cent differences, hold dates and stale reviews.",
);
