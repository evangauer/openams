import assert from "node:assert/strict";
import { choose, click, get, getAll, mount, type DomElement } from "./dom";
import { act, createElement } from "react";
import {
  AmsBindingActionSchema,
  AmsOpportunitySchema,
  bindingDraft,
  issuedComparison,
  type AmsBinding,
  AmsIssuedPolicySchema,
  type AmsMember,
  type AmsRecord,
} from "@openams/contracts";
import { Choice } from "../src/features/agency/binding-choice";
import {
  bindingCommand,
  bindingDue,
  bindingTask,
  blockers,
  currentBinding,
  dueBindingReviews,
} from "../src/features/agency/binding-model";
import type { Book } from "../src/features/agency/model";
import {
  nextStep,
  type Opportunity,
} from "../src/features/agency/opportunity-model";

const today = "2027-01-10";
const stamp = { by: "producer", at: "2027-01-05T18:00:00.000Z" };
const data = AmsOpportunitySchema.parse({
  accountId: "source",
  producerId: stamp.by,
  title: "Equipment placement",
  targetYear: 2027,
  line: "Equipment",
  stage: "presented",
  markets: [
    {
      id: "selected",
      carrier: "Example East",
      status: "quoted",
      premiumCents: 125050,
      submittedOn: "2027-01-02",
    },
    { id: "other", carrier: "Example West", status: "planned" },
  ],
  preparation: {
    requirements: [
      { id: "shared", label: "Signed application" },
      { id: "one", label: "Photos", marketId: "selected" },
      { id: "two", label: "Other schedule", marketId: "other" },
    ],
  },
  binding: {
    selected: stamp,
    quoteRevision: 2,
    marketId: "selected",
    decisionOn: "2027-01-05",
    chosenBy: "Example signer",
    authorization: "Private consent",
    applicant: "Example Studio",
    carrier: "Example East",
    line: "Equipment",
    effectiveDate: "2027-02-01",
    expirationDate: "2028-02-01",
    premiumCents: 125050,
    quoteReference: "Private quote number",
    proposalReference: "Private file",
    terms: "Tools up to $20,000.",
    recipient: "Private desk",
    instructions: "Include the schedule.",
    reviewOn: today,
    conditions: [
      {
        id: "schedule",
        label: "Private inventory",
        status: "open",
        dueBefore: "issue",
        dueDate: "2027-01-12",
        evidence: "",
      },
      {
        id: "sign",
        label: "Private signature",
        status: "open",
        dueBefore: "request",
        dueDate: "2027-01-07",
        evidence: "",
      },
    ],
  },
});
const b = currentBinding(data)!;
const record = {
  id: "case",
  kind: "opportunities",
  data,
  archivedAt: null,
} as Opportunity;
assert.deepEqual(blockers(record, b, b.applicant), [
  "Signed application",
  "Photos",
  "Private signature",
]);
assert.match(blockers(record, b, "New name")[0], /applicant name changed/);
assert.deepEqual(nextStep(data), { text: "1 open condition", date: "2027-01-07" });
assert.equal(bindingDue(b), "2027-01-07");
const ready = { ...b, conditions: b.conditions.slice(0, 1) };
assert.equal(bindingTask(ready), "Review bind request");
const text = bindingDraft(ready);
assert.match(text, /Example East/);
assert.match(text, /1,250\.50/);
assert.match(text, /Include the schedule/);
assert.doesNotMatch(text, /Example West|Private|signer|Photos/);
const sent = {
  ...ready,
  request: {
    ...stamp,
    text,
    occurredOn: "2027-01-06",
    reference: "Receipt",
    followUpOn: today,
  },
};
assert.equal(bindingTask(sent), "Awaiting confirmation");
assert.deepEqual(blockers(record, sent, b.applicant), [
  "Signed application",
  "Photos",
  "Private inventory",
]);
const flagged: AmsBinding = {
  ...sent,
  confirmation: {
    ...stamp,
    occurredOn: "2027-01-07",
    reference: "Binder E",
    followUpOn: today,
    assessment: { status: "review", details: "Changed wording" },
  },
};
assert.equal(bindingTask(flagged), "Review confirmation differences");
const stopped = {
  ...sent,
  stopped: { ...stamp, reason: "Revised instructions", reference: "Released" },
};
assert.equal(bindingDue(stopped), null);
assert.equal(currentBinding({ ...data, binding: stopped }), undefined);
const item = (id: string, binding: AmsBinding) => ({
  ...record,
  id,
  data: { ...data, binding },
});
const account = {
  id: "primary",
  kind: "accounts",
  data: { name: "Example Studio" },
  archivedAt: null,
} as AmsRecord<"accounts">;
const source = {
  ...account,
  id: "source",
  archivedAt: stamp.at,
  data: { name: "Old name", consolidation: { targetId: "primary" } },
} as AmsRecord<"accounts">;
const book: Book = {
  accounts: [account],
  archivedAccounts: [source],
  opportunities: [
    item("due", sent),
    item("future", { ...ready, reviewOn: "2027-01-11" }),
    item("ended", stopped),
    { ...record, id: "archived", archivedAt: stamp.at },
    { ...record, id: "closed", data: { ...data, closedAt: stamp.at } },
    record,
  ],
};
const members = [stamp.by, "manager"].map(
  (id) => ({ id, name: id, role: "manager", active: true }) as AmsMember,
);
assert.deepEqual(
  dueBindingReviews(book, members, stamp.by, today).map((r) => [r.id, r.account]),
  [
    ["case", account.data.name],
    ["due", account.data.name],
  ],
);
assert.deepEqual(dueBindingReviews(book, members, "other", today), []);
assert.deepEqual(
  dueBindingReviews({ ...book, accounts: [] }, members, stamp.by, today),
  [],
);
// On a renewal they belong to whoever owns it.
const renewing: Book = {
  ...book,
  renewals: [{ id: "case", data: { ownerId: "manager" } } as AmsRecord<"renewals">],
  opportunities: [
    { ...record, data: { ...data, renewal: { caseId: "case" } } } as unknown as Opportunity,
  ],
};
assert.equal(dueBindingReviews(renewing, members, "manager", today).length, 1);
assert.deepEqual(dueBindingReviews(renewing, members, stamp.by, today), []);
// One who left leaves it to the producer.
const left = members.map((m) => ({ ...m, active: m.id !== "manager" }));
assert.equal(dueBindingReviews(renewing, left, stamp.by, today).length, 1);
const p = {
  ...b,
  carrier: "example   east",
  premiumCents: 126050,
  feeCents: 2000,
  taxCents: 0,
};
assert.deepEqual(
  issuedComparison(b, p)
    .filter((r) => r.different)
    .map((r) => r.label),
  ["Premium", "Fees"],
);
const form = new FormData();
form.set("policyId", "term");
form.set("review", "Coverage checked.");
form.set("resolution", "Fee and premium accepted.");
form.set("policyVersion", "b".repeat(64));
const policy = { id: "term", version: "a".repeat(64) } as AmsRecord<"policies">;
const command = () => bindingCommand("reconcile", form, [], [policy]);
assert.equal(AmsBindingActionSchema.safeParse(command()).success, false);
form.set("confirmed", "on");
const action = AmsBindingActionSchema.parse(command());
assert.equal(action.type, "reconcile");
assert.equal(action.policyVersion, policy.version);
assert.equal(
  AmsBindingActionSchema.safeParse(bindingCommand("reconcile", form, [], []))
    .success,
  false,
);
// An issued policy entered at the last step goes instead of a picked one.
const issued = AmsIssuedPolicySchema.parse({
  number: "FX-1",
  line: "Equipment",
  carrier: "Example East",
  effectiveDate: "2027-02-01",
  expirationDate: "2028-02-01",
  premiumCents: 100000,
  sourceReference: "Declarations page",
});
const added = AmsBindingActionSchema.parse(
  bindingCommand("reconcile", form, [], [policy], issued),
);
assert.equal(added.type, "reconcile");
assert.deepEqual(
  [added.issued?.number, added.policyId, added.policyVersion],
  ["FX-1", undefined, undefined],
);

// The quoted length follows the chosen market and proposal, even on a six-month renewal.
const quote = data.markets[0]!;
const option = (marketId: string, months?: number, offer?: {
  effectiveDate: string; expirationDate: string; version: string;
}) => ({
  marketId, terms: "Equipment only", months, offer,
});
const saved = (id: string, ...options: ReturnType<typeof option>[]) =>
  ({
    id, createdAt: stamp.at,
    data: { name: id, submissionOutput: { comparison: { options } } },
  }) as AmsRecord<"documents">;
const annual = saved("annual", option("other", 24), option(quote.id, 12));
const choice = (files: AmsRecord<"documents">[], markets = [quote]) =>
  mount(createElement(Choice, {
    record: {
      ...record,
      data: {
        ...data, binding: undefined, markets,
        preparation: { ...data.preparation!, effectiveDate: "2027-01-01" },
      },
    },
    files, day: today, timeZone: "UTC", contact: "", months: 6,
  }));
const single = await choice([annual]);
const submitted = (container: DomElement) =>
  new FormData(container as unknown as HTMLFormElement);
assert.equal(submitted(single.container).get("expirationDate"), "2028-01-01");
await single.unmount();

// A renewal offer supplies exact dates, including a partial month.
const dates = { effectiveDate: "2027-02-01", expirationDate: "2027-08-15" };
const linked = await choice([saved("renewal", option(quote.id, undefined, { ...dates, version: "v1" }))]);
for (const [field, date] of Object.entries(dates)) {
  assert.equal(submitted(linked.container).get(field), date);
  assert.ok(get(linked.container, `[name='${field}']`).hasAttribute("readOnly"));
}
await linked.unmount();

const { container, unmount } = await choice(
  [annual, saved("older", option(quote.id))],
  [quote, { ...quote, id: "other", carrier: "Example West" }],
);
const end = () => submitted(container).get("expirationDate");
const [east, west] = getAll(container, "input[type='radio']");
await click(west!);
assert.equal(end(), "2029-01-01");
await click(east!);
await choose(get(container, "select"), "annual");
assert.equal(end(), "2028-01-01");
await click(get(container, "[name='confirmed']"));
const dateInput = (name: string) =>
  get(container, `[name='${name}']`) as DomElement & { enter(date: string): void };
assert.equal(dateInput("expirationDate").hasAttribute("readOnly"), true);
await act(async () => dateInput("effectiveDate").enter("2028-02-29"));
assert.equal(end(), "2029-02-28");
assert.equal(submitted(container).has("confirmed"), false);
await choose(get(container, "select"), "older");
assert.equal(end(), "2028-08-29");
assert.equal(dateInput("expirationDate").hasAttribute("readOnly"), false);
await act(async () => dateInput("expirationDate").enter("2028-10-01"));
assert.equal(end(), "2028-10-01");
await choose(get(container, "select"), "annual");
assert.equal(end(), "2029-02-28");
await choose(get(container, "select"), "external");
assert.equal(dateInput("expirationDate").hasAttribute("readOnly"), false);
await unmount();
console.log("Binding queue, comparison dates, request privacy and issued review passed.");
