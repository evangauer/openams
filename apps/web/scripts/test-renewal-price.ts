// A renewal price on file: the next term starts from it, and recording one keeps the
// renewal's next step. Fictional records only.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { click, get, getAll, mount, settle, type DomElement } from "./dom";
import { act, createElement } from "react";
import {
  AmsAccountSchema,
  AmsOpportunitySchema,
  AmsPolicySchema,
  AmsRenewalSchema,
  type AmsRecord,
  type RenewalOffer,
} from "@openams/contracts";
import { HistoryProvider } from "../src/features/agency/history";
import type { AgencySession, Book } from "../src/features/agency/model";
import type { Opportunity } from "../src/features/agency/opportunity-model";
import {
  nextTermStart,
  renewalCases,
  type Policy,
  type Renewal,
} from "../src/features/agency/renewal-model";

// A dialog opens in a portal, which this small page doesn't have.
const parts = ["Dialog", "DialogContent", "DialogHeader", "DialogTitle", "DialogDescription", "DialogBody", "DialogFooter", "DialogTrigger"];
const dialog = `data:text/javascript,${encodeURIComponent(parts.map((name) => `export const ${name} = (p) => p.children;`).join(""))}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".css"))
      return { url: "data:text/javascript,export%20default%20{}", shortCircuit: true };
    if (specifier.endsWith("components/ui/dialog")) return { url: dialog, shortCircuit: true };
    return next(specifier, context);
  },
});
const { AgencyEditor } = await import("../src/features/agency/editor");
const { PremiumHandoff } = await import("../src/features/agency/premium-handoff");
const { BindingDialog } = await import("../src/features/agency/binding-dialog");

const record = (kind: string, id: string, data: unknown) =>
  ({ kind, id, version: `${id}-v1`, revision: 1, archivedAt: null, data }) as never;
const policy: Policy = record("policies", "term", AmsPolicySchema.parse({
  accountId: "account", number: "EQ-1", line: "Equipment", carrier: "Fixture Mutual", status: "active",
  effectiveDate: "2026-08-01", expirationDate: "2027-02-01", premiumCents: 160000, producerId: "member",
}));
const offer: RenewalOffer = {
  policyId: policy.id, policyVersion: policy.version, premiumCents: 192000,
  effectiveDate: "2027-02-01", expirationDate: "2028-02-01", coverage: "matches",
  document: null, reference: "Renewal offer 12",
};
const placement: Opportunity = record("opportunities", "deal", AmsOpportunitySchema.parse({
  accountId: "account", producerId: "member", title: "Equipment 2027", targetYear: 2027, line: "Equipment", stage: "quoted",
  markets: [
    { id: "own", carrier: "fixture  MUTUAL", status: "quoted", submittedOn: "2026-12-01", premiumCents: 170000 },
    { id: "other", carrier: "Fixture West", status: "quoted", submittedOn: "2026-12-01", premiumCents: 140000 },
  ],
}));
const bookWith = (offers: RenewalOffer[], patch: object = {}): Book => ({
  accounts: [record("accounts", "account", AmsAccountSchema.parse({ name: "Fixture Paper" }))],
  policies: [policy],
  opportunities: [placement],
  renewals: [{
    ...(record("renewals", "case", {
      ...AmsRenewalSchema.parse({
        accountId: "account", title: "Equipment renewal", policyIds: [policy.id], expirationDate: "2027-02-01",
        ownerId: "member", nextAction: "Ask the owner about the new roof", followUpDate: "2026-12-10",
        marketing: [{ policyId: policy.id, opportunityId: placement.id }],
      }),
      ...(offers.length && { premiumReview: { taskId: "task", status: "accepted", history: [], offers } }),
    }) as Renewal),
    ...patch,
  }],
});

// The next term starts from the current carrier's offer.
const start = (offers: RenewalOffer[], patch?: object) => {
  const { values, note } = nextTermStart(bookWith(offers, patch), policy);
  return [values.effectiveDate, values.expirationDate, values.premiumCents, /is the renewal offer on file/.test(note)];
};
const thisTerm = ["2027-02-01", "2027-08-01", 160000, false];
const outdated = (offers: RenewalOffer[], from = bookWith(offers)) => {
  const { values, note } = nextTermStart(from, policy);
  assert.equal(values.premiumCents, 160000);
  return /because the renewal offer on file \(Renewal offer 12\) is out of date/.test(note);
};
assert.deepEqual(start([offer]), ["2027-02-01", "2028-02-01", 192000, true]);
assert.deepEqual(start([]), thisTerm);
// Without dates on it, the term is as long as this one. Never does it begin before this one ends.
assert.deepEqual(start([{ ...offer, effectiveDate: null, expirationDate: null }]), ["2027-02-01", "2027-08-01", 192000, true]);
assert.deepEqual(start([{ ...offer, effectiveDate: "2027-01-01", expirationDate: "2027-01-31" }]), ["2027-02-01", "2027-08-01", 192000, true]);
assert.deepEqual(start([{ ...offer, effectiveDate: "2027-02-03", expirationDate: null }]), ["2027-02-03", "2027-08-03", 192000, true]);
// One that begins too early, or doesn't say when, doesn't shorten the term.
for (const [effectiveDate, checked] of [["2027-01-15", true], [null, false], ["2027-02-01", false]] as const) {
  const early = [{ ...offer, effectiveDate, expirationDate: effectiveDate === "2027-02-01" ? "2027-08-01" : "2027-07-15" }];
  assert.deepEqual(start(early), ["2027-02-01", "2027-08-01", 192000, true]);
  assert.equal(/It starts before this term ends, so check the dates\./.test(nextTermStart(bookWith(early), policy).note), checked);
}
// Not one without a price, for the policy as it was, for another policy, or on an archived renewal.
assert.deepEqual(start([{ ...offer, premiumCents: null }]), thisTerm);
assert.deepEqual(start([{ ...offer, policyVersion: "earlier" }]), thisTerm);
assert.deepEqual(start([{ ...offer, policyId: "other" }]), thisTerm);
assert.deepEqual(start([offer], { archivedAt: "2026-12-01T00:00:00.000Z" }), thisTerm);
assert.equal(outdated([{ ...offer, policyVersion: "earlier" }]), true);
assert.equal(outdated([]), false);
// One taken from a quote counts when the current carrier gave that quote.
const quoted = (marketId: string, premiumCents: number) =>
  start([{ ...offer, premiumCents, quote: { marketId, version: placement.version } }]);
assert.deepEqual(quoted("own", 170000), ["2027-02-01", "2028-02-01", 170000, true]);
assert.deepEqual(quoted("other", 140000), thisTerm);
// It stands only while that carrier still quotes that price.
const own = { ...offer, premiumCents: 170000, quote: { marketId: "own", version: placement.version } };
const requoted = (market: object, deal: object = {}): Book => ({
  ...bookWith([own]),
  opportunities: [{
    ...placement, ...deal,
    data: { ...placement.data, markets: placement.data.markets.map((m) => (m.id === "own" ? { ...m, ...market } : m)) },
  } as Opportunity],
});
assert.equal(outdated([], requoted({ premiumCents: 190000 })), true);
assert.equal(outdated([], requoted({ status: "withdrawn" })), true);
assert.equal(outdated([], requoted({}, { archivedAt: "2026-12-01T00:00:00.000Z" })), true);
assert.equal(nextTermStart(requoted({}), policy).values.premiumCents, 170000);
// A new revision can change the term without changing the premium.
const changedTerm = requoted({ terms: "Six months" }, { version: "deal-v2" });
assert.equal(outdated([], changedTerm), true);
assert.equal(nextTermStart(changedTerm, policy).values.expirationDate, "2027-08-01");

// Like the review, the next term needs the exact document on which the offer was based.
const file: AmsRecord<"documents"> = record("documents", "letter", { accountId: "account", policyId: policy.id });
const documented = bookWith([{ ...offer, document: { id: file.id, version: file.version } }]);
assert.equal(nextTermStart({ ...documented, documents: [file] }, policy).values.premiumCents, 192000);
for (const documents of [
  [],
  [{ ...file, version: "letter-v2" }],
  [{ ...file, archivedAt: "2026-12-01T00:00:00.000Z" }],
]) {
  const stale = { ...documented, documents };
  assert.equal(outdated([], stale), true);
  assert.equal(nextTermStart(stale, policy).values.expirationDate, "2027-08-01");
  assert.equal(renewalCases(stale)[0].lines[0].comparison?.stale, true);
}
// The directory knows a carrier's other names.
const renamed = requoted({ carrier: "Mutual of Fixture" });
assert.equal(nextTermStart(renamed, policy).values.premiumCents, 160000);
const carriers = [record("carriers", "mutual", { name: "Fixture Mutual", aliases: ["Mutual of Fixture"] })];
assert.equal(nextTermStart({ ...renamed, carriers }, policy).values.premiumCents, 170000);
// A renewal that is closed says nothing about the next one, whichever comes first.
const [open] = bookWith([offer]).renewals as Renewal[];
const closed = { ...open, id: "closed", data: { ...open.data, stage: "renewed" } };
closed.data.premiumReview = { ...open.data.premiumReview!, offers: [{ ...offer, premiumCents: 111100 }] };
for (const renewals of [[closed, open], [open, closed]])
  assert.equal(nextTermStart({ ...bookWith([]), renewals: renewals as Renewal[] }, policy).values.premiumCents, 192000);

const nothing = () => {};
const session = {
  actor: { userId: "member", tenantId: "fixture", name: "Fixture Member", role: "manager" },
  members: [{ id: "member", name: "Fixture Member", role: "manager", active: true, email: "member@example.test" }],
  timeZone: "UTC",
  readableKinds: ["accounts", "policies", "renewals", "opportunities"],
  writableKinds: ["accounts", "policies", "renewals", "opportunities"],
} as unknown as AgencySession;
/** What the box with this label starts with: inside the label, or right after it. */
const inputFor = (container: DomElement, text: string) => {
  const label = getAll(container, "label").find((each) => each.textContent.startsWith(text))!;
  const box = label.querySelector("input") ?? label.parentElement!.querySelector("input");
  return box as DomElement & { value: string; enter: (value: string) => void };
};
const valueOf = (container: DomElement, text: string) => inputFor(container, text).value;

// "Create next term" shows that price and says where it is from. It shows taxes and fees
// when this term has them, because the next one starts with the same.
const taxed: Policy = { ...policy, data: { ...policy.data, taxCents: 12500 } };
for (const [offers, term, premium, note] of [
  [[offer], policy, "1920", /is the renewal offer on file \(Renewal offer 12\)/],
  [[], policy, "1600", /The premium is this term’s/],
  [[offer], taxed, "1920", /Taxes and fees are this term’s, so check them too/],
] as const) {
  const book = bookWith([...offers]);
  const editor = createElement(AgencyEditor, {
    intent: { kind: "policies", record: term, action: "policy.renew" },
    book, session, close: nothing, saved: nothing, refresh: async () => {},
  });
  const { container, unmount } = await mount(
    createElement(HistoryProvider, { book, setBook: nothing, session, children: editor }),
  );
  assert.equal(Number(valueOf(container, "New term premium")), Number(premium));
  assert.match(container.textContent, note);
  const shown = getAll(container, "label").map((each) => each.textContent);
  assert.equal(shown.includes("Taxes"), term === taxed);
  assert.equal(shown.includes("Fees"), false);
  if (term === taxed) assert.equal(Number(valueOf(container, "Taxes")), 125);
  else assert.doesNotMatch(container.textContent, /taxes/i);
  await unmount();
}

// A new start preserves the offered term even when it differs from the current year.
// Use calendar months when possible, and the number of days for a short term.
for (const [end, moved] of [
  ["2027-08-01", "2027-09-01"],
  ["2028-02-01", "2028-03-01"],
  ["2027-02-15", "2027-03-15"],
]) {
  const annual: Policy = { ...policy, data: { ...policy.data, effectiveDate: "2026-02-01" } };
  const book = { ...bookWith([{ ...offer, expirationDate: end }]), policies: [annual] };
  const editor = createElement(AgencyEditor, {
    intent: { kind: "policies", record: annual, action: "policy.renew" },
    book, session, close: nothing, saved: nothing, refresh: async () => {},
  });
  const { container, unmount } = await mount(
    createElement(HistoryProvider, { book, setBook: nothing, session, children: editor }),
  );
  const change = (label: string, value: string) => act(async () => inputFor(container, label).enter(value));
  const startDate = "New term effective date", expiration = "New term expiration date";
  assert.equal(valueOf(container, expiration), end);
  await change(startDate, "2027-03-01");
  assert.equal(valueOf(container, expiration), moved);
  assert.match(container.textContent, /Check the premium for the new dates/);
  await change(startDate, "2027-02-01");
  assert.equal(valueOf(container, expiration), end);
  assert.doesNotMatch(container.textContent, /Check the premium for the new dates/);
  assert.equal(valueOf(container, "New term premium"), "1920");
  await change(expiration, "2027-11-30");
  await change(startDate, "2027-02-02");
  assert.equal(valueOf(container, expiration), "2027-11-30");
  await unmount();
}

// Emptying the taxes means none, not this term's. A policy someone corrected meanwhile makes
// the offer out of date, and the note says so once it is loaded again.
{
  const sent: { taxCents?: number; feeCents?: number }[] = [];
  const corrected = { ...taxed, version: "term-v2", data: { ...taxed.data, premiumCents: 190000 } };
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json({ record: corrected });
    sent.push(JSON.parse(String(init.body)).data);
    return Response.json({ error: "stale_record", message: "Someone changed this record." }, { status: 409 });
  }) as typeof fetch;
  const book = bookWith([offer]);
  const editor = createElement(AgencyEditor, {
    intent: { kind: "policies", record: taxed, action: "policy.renew" },
    book, session, close: nothing, saved: nothing, refresh: async () => {},
  });
  const { container, unmount } = await mount(
    createElement(HistoryProvider, { book, setBook: nothing, session, children: editor }),
  );
  await act(async () => inputFor(container, "Taxes").enter(""));
  await act(async () => inputFor(container, "New term expiration date").enter("2027-10-01"));
  await click(getAll(container, "button").find((each) => each.getAttribute("type") === "submit")!);
  await settle();
  assert.deepEqual(sent.map(({ taxCents, feeCents }) => [taxCents, feeCents]), [[0, 0]]);
  await click(getAll(container, "button").find((each) => each.textContent.startsWith("Reload current record"))!);
  await settle();
  assert.equal(Number(valueOf(container, "New term premium")), 1900);
  await act(async () => inputFor(container, "New term effective date").enter("2027-03-01"));
  assert.equal(valueOf(container, "New term expiration date"), "2027-09-01");
  assert.match(container.textContent, /The premium is this term’s, because the renewal offer on file \(Renewal offer 12\) is out of date/);
  await unmount();
}

// Recording a new price starts from the step that is already planned.
const book = bookWith([]);
const [current] = renewalCases(book);
const { container, unmount } = await mount(createElement(PremiumHandoff, {
  current: current!, line: current!.lines[0]!, day: "2027-01-05", write: true,
  props: { book, session, saved: nothing, open: nothing, navigate: nothing } as never,
}));
await click(get(container, "button", "Record offer & assign"));
assert.equal(valueOf(container, "Next action"), "Ask the owner about the new roof");
assert.equal(valueOf(container, "Follow-up due"), "2026-12-10");
await unmount();

// The client took the only quote on a half-year policy, so the new term starts at six months.
const only = {
  ...placement,
  data: {
    ...placement.data, expirationDate: policy.data.expirationDate,
    renewal: { caseId: "case", policyId: policy.id, policyVersion: policy.version },
    markets: placement.data.markets.slice(0, 1),
  },
} as Opportunity;
for (const [record, ends] of [
  [only, "2027-08-01"],
  [{ ...only, data: { ...only.data, renewal: undefined } } as Opportunity, "2028-02-01"],
] as const) {
  const view = await mount(createElement(BindingDialog, {
    record, book, session, saved: nothing, filed: nothing, back: nothing, close: nothing, open: nothing, navigate: nothing,
  } as never));
  assert.equal(valueOf(view.container, "Requested effective date"), "2027-02-01");
  assert.equal(valueOf(view.container, "Requested expiration date"), ends);
  await view.unmount();
}

console.log("A renewal price reaches the next term with its dates, and recording one keeps the next step.");
