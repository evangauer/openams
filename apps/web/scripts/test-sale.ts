import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AmsOpportunitySchema, type AmsBinding } from "@openams/contracts";
import type { AgencySession, Book } from "../src/features/agency/model";
import { startContents } from "../src/features/agency/contents-model";
import {
  addMonths,
  boundFields,
  changeIssued,
  copiesExpiring,
  daysAfter,
  issuedPolicy,
  listedRate,
  onlyQuote,
  renewalDay,
  renewalPlan,
  saleFields,
  termMonths,
  workdayBy,
  workdaysAfter,
} from "../src/features/agency/sale-model";

// Terms: the same day, or the month's last when it has no such day.
assert.deepEqual(
  [
    addMonths("2027-01-05", 12),
    addMonths("2028-02-29", 12),
    addMonths("2027-08-31", 6),
    addMonths("2027-12-15", 6),
    addMonths("2027-02-20", -2),
  ],
  ["2028-01-05", "2029-02-28", "2028-02-29", "2028-06-15", "2026-12-20"],
);
assert.equal(daysAfter("2027-02-26", 3), "2027-03-01");
// February 26, 2027 is a Friday.
assert.deepEqual(
  [0, 1, 5, 10].map((days) => workdaysAfter("2027-02-26", days)),
  ["2027-02-26", "2027-03-01", "2027-03-05", "2027-03-12"],
);
assert.equal(workdaysAfter("2027-02-27", 1), "2027-03-01");
assert.deepEqual(
  ["2027-02-26", "2027-02-27", "2027-02-28", "2027-03-01"].map(workdayBy),
  ["2027-02-26", "2027-02-26", "2027-02-26", "2027-03-01"],
);
assert.equal(termMonths("2027-01-05", "2027-07-05"), 6);
assert.equal(termMonths("2027-01-05", "2027-09-01"), 12);
assert.equal(termMonths("", ""), 12);

const book = {
  workspace: [{ data: { billingMode: "agency" } }],
  carriers: [
    {
      id: "north",
      archivedAt: null,
      data: { name: "Example North", aliases: ["Northern"], newCommissionBps: 1500, renewalCommissionBps: 1250 },
    },
    { id: "south", archivedAt: null, data: { name: "Example South", aliases: [] } },
  ],
} as unknown as Book;
const day = "2026-12-22";
const deal = (extra: object = {}) =>
  AmsOpportunitySchema.parse({
    accountId: "a1",
    producerId: "producer-1",
    title: "Home 2027",
    targetYear: 2027,
    line: "Homeowners",
    stage: "quoted",
    markets: [
      { id: "n", carrier: "Northern", status: "quoted", submittedOn: "2026-12-01", premiumCents: 180050, terms: "$1,000 deductible" },
      { id: "s", carrier: "Example South", status: "declined", submittedOn: "2026-12-01" },
    ],
    ...extra,
  });

// The one quote fills the policy.
const won = deal({ preparation: { effectiveDate: "2027-01-15" } });
assert.equal(onlyQuote(won.markets)?.id, "n");
const fields = saleFields(book, won, onlyQuote(won.markets), day);
assert.deepEqual(fields, {
  number: "",
  line: "Homeowners",
  carrier: "Northern",
  mga: "",
  effectiveDate: "2027-01-15",
  expirationDate: "2028-01-15",
  billing: "agency",
  premium: "1800.5",
  tax: "",
  fee: "",
  rate: "15",
  producerId: "producer-1",
  notes: "Quote terms: $1,000 deductible",
  sourceReference: "",
  sourceDocumentId: "",
  contents: startContents(),
});
const two = deal().markets.map((m) => ({ ...m, status: "quoted" as const, premiumCents: 100 }));
assert.equal(onlyQuote(two), undefined, "With two quotes a person says which was taken");
// Without a planned date it starts when the present coverage ends, unless that is long past.
assert.equal(saleFields(book, deal({ expirationDate: "2027-02-20" }), undefined, day).effectiveDate, "2027-02-20");
assert.equal(saleFields(book, deal({ expirationDate: "2025-02-20" }), undefined, day).effectiveDate, day);

// Changing one field keeps the others in step, and never replaces what a person typed.
const half = changeIssued(book, { ...fields, expirationDate: "2027-07-15" }, { effectiveDate: "2027-02-01" });
assert.equal(half.expirationDate, "2027-08-01");
assert.equal(changeIssued(book, fields, { effectiveDate: "2027-0" }).expirationDate, "2028-01-15", "A half-typed date changes nothing");
assert.equal(changeIssued(book, fields, { carrier: "Example South" }).rate, "");
assert.equal(changeIssued(book, { ...fields, rate: "12" }, { carrier: "Example South" }).rate, "12");
assert.equal(listedRate(book, "Northern", "Example North"), "12.5", "Staying with a carrier earns its renewal rate");
assert.equal(listedRate(book, "Northern", "Example South"), "15");

// From a choice tracked in Proposal to bind.
const renewal = { caseId: "r", policyId: "p", policyVersion: "a".repeat(64), policyRevision: 1, by: "producer-1", at: "2026-12-01T00:00:00.000Z" };
const choice = {
  line: "Homeowners",
  carrier: "Example North",
  effectiveDate: "2027-02-01",
  expirationDate: "2027-08-01",
  premiumCents: 91000,
  terms: "Agreed by phone",
} as AmsBinding;
const bound = boundFields(book, deal({ renewal, currentCarrier: "Example North" }), choice);
assert.deepEqual(
  [bound.carrier, bound.effectiveDate, bound.expirationDate, bound.premium, bound.rate, bound.notes],
  ["Example North", "2027-02-01", "2027-08-01", "910", "12.5", "Agreed terms: Agreed by phone"],
);
// The carrier's confirmation is where the policy comes from, so nobody types it twice.
assert.equal(bound.sourceReference, "");
const confirmation = { reference: "Binder 4471" } as AmsBinding["confirmation"];
assert.equal(boundFields(book, deal(), { ...choice, confirmation }).sourceReference, "Binder 4471");

// What gets saved, and what is still missing.
const done = { ...fields, number: "HO-1", sourceReference: "Declarations page" };
const problem = (patch: Partial<typeof done>) => {
  const result = issuedPolicy({ ...done, ...patch }, []);
  return "problem" in result ? result.problem : "";
};
const saved = issuedPolicy({ ...done, tax: "12.10" }, []);
assert.ok("policy" in saved);
assert.deepEqual(
  [saved.policy.premiumCents, saved.policy.taxCents, saved.policy.feeCents, saved.policy.commissionBps, saved.policy.producerId, saved.policy.sourceDocumentId],
  [180050, 1210, 0, 1500, "producer-1", null],
);
assert.equal(problem({}), "");
assert.match(problem({ premium: " " }), /premium/);
assert.match(problem({ rate: "150" }), /0 to 100/);
assert.match(problem({ expirationDate: "2027-01-15" }), /must follow/);
assert.match(problem({ number: "" }), /^Number/);
assert.match(problem({ sourceReference: "" }), /^Source Reference/i);

// What the opportunity asked for becomes what the policy covers, with nothing retyped.
const asked = {
  coverages: [{ name: "Dwelling", limit: "$400,000", deductible: "$1,000", notes: "" }],
  exposureIds: [],
  interests: [],
};
const listed = deal({ preparation: { effectiveDate: "2027-01-15", contents: asked } });
assert.deepEqual(saleFields(book, listed, undefined, day).contents.coverages, asked.coverages);
const covered = issuedPolicy({ ...done, contents: startContents(asked) }, []);
assert.ok("policy" in covered);
assert.deepEqual(covered.policy.coverages, asked.coverages);
assert.equal("items" in covered, false);
// A renewal that never listed its own starts from the expiring policy, without its itemized premiums.
const expiring = {
  ...book,
  policies: [{ id: "p", data: { ...asked, coverages: [{ ...asked.coverages[0], premiumCents: 90000 }] } }],
} as unknown as Book;
assert.deepEqual(
  saleFields(expiring, deal({ renewal }), undefined, day).contents.coverages,
  asked.coverages,
);
// The form says so then, but not once someone listed what to ask for.
assert.equal(copiesExpiring(expiring, deal({ renewal })), true);
assert.equal(copiesExpiring(expiring, deal({ renewal, preparation: { contents: asked } })), false);
assert.equal(copiesExpiring(expiring, deal()), false);
assert.equal(copiesExpiring(book, deal({ renewal })), false);
registerHooks({
  load: (url, context, next) =>
    url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context),
});
const { IssuedPolicyFields } = await import("../src/features/agency/issued-policy");
const form = (copied: boolean) =>
  renderToStaticMarkup(
    createElement(IssuedPolicyFields, {
      fields: saleFields(expiring, deal({ renewal }), undefined, day),
      set: () => {},
      book: expiring,
      session: { actor: { role: "admin" }, members: [] } as unknown as AgencySession,
      accountId: "a1",
      copied,
    }),
  );
assert.match(form(true), /<details class="agency-span issued-more" open="">/);
assert.match(form(true), /These limits and deductibles are from the expiring policy\. Change them to what the carrier issued\./);
assert.match(form(false), /<details class="agency-span issued-more">/);
assert.doesNotMatch(form(false), /from the expiring policy/);

// When its renewal opens.
const lead = (renewalLeadDays: number) => ({ workspace: [{ data: { renewalLeadDays } }] }) as unknown as Book;
assert.equal(renewalDay(book, "2028-01-15"), "2027-10-17");
assert.equal(renewalDay(lead(0), "2028-01-15"), null);
assert.equal(renewalPlan(book, "2028-01-15", day), "Its renewal opens on Oct 17, 2027.");
assert.equal(renewalPlan(book, "2027-02-01", day), "Its renewal opens as soon as this is saved.");
assert.equal(renewalPlan(lead(0), "2028-01-15", day), "Your agency opens renewals itself.");
assert.equal(renewalPlan(book, "2026-12-01", day), "");

console.log("One sale, typed once: a quote fills the policy, its term, rate and renewal date.");
