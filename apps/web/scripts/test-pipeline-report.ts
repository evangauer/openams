import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AmsOpportunitySchema,
  hitRatio,
  pipelinePeriod,
  pipelineReport,
} from "@openams/contracts";
import {
  expiringCsv,
  expiringMonths,
  inFocus,
  outcomeCsv,
  percent,
  pipelineView,
} from "../src/features/agency/pipeline-report-model";
import type { AgencySession, AmsRecord, Book } from "../src/features/agency/model";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { PipelineReport } = await import("../src/features/agency/pipeline-report");

// Whole calendar periods, both ends included.
const on = "2027-01-15";
assert.deepEqual(pipelinePeriod("this_month", on), { from: "2027-01-01", to: "2027-01-31" });
assert.deepEqual(pipelinePeriod("last_month", on), { from: "2026-12-01", to: "2026-12-31" });
assert.deepEqual(pipelinePeriod("this_quarter", on), { from: "2027-01-01", to: "2027-03-31" });
assert.deepEqual(pipelinePeriod("last_quarter", on), { from: "2026-10-01", to: "2026-12-31" });
assert.deepEqual(pipelinePeriod("this_year", on), { from: "2027-01-01", to: "2027-12-31" });
assert.deepEqual(pipelinePeriod("last_year", on), { from: "2026-01-01", to: "2026-12-31" });
assert.deepEqual(pipelinePeriod("last_12_months", on), { from: "2026-02-01", to: "2027-01-31" });
assert.deepEqual(pipelinePeriod("last_month", "2028-03-10"), { from: "2028-02-01", to: "2028-02-29" });
assert.deepEqual(pipelinePeriod("this_quarter", "2027-12-31"), { from: "2027-10-01", to: "2027-12-31" });
assert.equal(hitRatio(0, 0), null);
assert.equal(percent(hitRatio(1, 2)), "33%");
assert.equal(percent(null), "—");

// Fictional book. Only what the report reads is filled in.
type Deal = AmsRecord<"opportunities">;
const deal = (
  id: string,
  createdAt: string,
  data: Record<string, unknown>,
  archivedAt: string | null = null,
) =>
  ({
    id,
    kind: "opportunities",
    version: "v",
    createdAt,
    updatedAt: createdAt,
    archivedAt,
    data: AmsOpportunitySchema.parse({
      accountId: "acct_1",
      title: id,
      line: "General liability",
      targetYear: 2027,
      producerId: "p1",
      ...data,
    }),
  }) as unknown as Deal;
const market = (id: string, carrier: string, status: string, premiumCents: number | null = null) => ({
  id,
  carrier,
  status,
  submittedOn: "2026-11-20",
  premiumCents,
});
const lostWith = (closedAt: string, extra: Record<string, unknown> = {}) => ({
  stage: "lost",
  closedAt,
  outcomeReason: "Fixture",
  followUp: { mode: "manual", dueDate: "2027-06-01" },
  ...extra,
});
const policy = {
  id: "pol_1",
  kind: "policies",
  data: { carrier: "Example Mutual", premiumCents: 500000 },
} as unknown as AmsRecord<"policies">;
const opportunities = [
  deal("A", "2026-11-02T15:00:00.000Z", {
    stage: "won",
    closedAt: "2026-12-10T18:00:00.000Z",
    policyId: "pol_1",
    source: "Referral",
    outcomeReason: "Issued",
    markets: [
      market("m1", "Example Mutual", "quoted", 520000),
      market("m2", "Sample Specialty", "declined"),
    ],
  }),
  deal("B", "2026-12-01T15:00:00.000Z", {
    ...lostWith("2026-12-15T18:00:00.000Z", { lossReason: "price" }),
    source: "referral ",
    expirationDate: "2026-12-20",
    currentCarrier: "Fixture Casualty",
    currentPremiumCents: 640000,
    markets: [
      market("m1", "example mutual", "quoted", 610000),
      market("m2", "Fixture Casualty", "quoted", 590000),
      { id: "m3", carrier: "Planned Only", status: "planned" },
    ],
  }),
  // Closed at 9 pm on December 31 in the agency's time zone, already January in UTC.
  deal("C", "2026-12-05T15:00:00.000Z", {
    ...lostWith("2027-01-01T03:00:00.000Z"),
    producerId: "p2",
    line: "Cyber",
    followUp: { mode: "expiration", nextExpiration: "2027-03-01", leadDays: 90 },
  }),
  deal("D", "2026-10-01T15:00:00.000Z", {
    ...lostWith("2026-11-12T18:00:00.000Z", { lossReason: "incumbent" }),
    expirationDate: "2027-06-01",
    followUp: { mode: "do_not_contact" },
  }),
  // A renewal placement and an archived record are never counted.
  deal("E", "2026-12-02T15:00:00.000Z", {
    ...lostWith("2026-12-16T18:00:00.000Z"),
    expirationDate: "2027-04-01",
    renewal: {
      at: "2026-12-02T15:00:00.000Z",
      by: "p1",
      caseId: "ren_1",
      policyId: "pol_9",
      policyVersion: "a".repeat(64),
      policyRevision: 1,
      lossDocumentId: null,
    },
  }),
  deal(
    "F",
    "2026-12-02T15:00:00.000Z",
    { ...lostWith("2026-12-17T18:00:00.000Z"), expirationDate: "2027-04-01" },
    "2026-12-18T18:00:00.000Z",
  ),
  deal("G", "2026-12-20T15:00:00.000Z", { stage: "received" }),
  // A later attempt carries this loss forward.
  deal("H", "2025-10-01T15:00:00.000Z", {
    ...lostWith("2025-11-12T18:00:00.000Z"),
    expirationDate: "2026-02-01",
  }),
  deal("I", "2026-11-25T15:00:00.000Z", { stage: "gathering", previousOpportunityId: "H" }),
  deal("J", "2026-09-01T15:00:00.000Z", lostWith("2026-09-12T18:00:00.000Z")),
  deal("K", "2026-09-01T15:00:00.000Z", {
    ...lostWith("2026-09-13T18:00:00.000Z"),
    expirationDate: "2028-06-01",
  }),
];
const input = {
  opportunities,
  policies: [policy],
  timeZone: "America/Chicago",
  today: on,
  ...pipelinePeriod("last_month", on),
};
const report = pipelineReport(input);
assert.deepEqual([report.won, report.lost], [1, 2]);
assert.equal(report.hitRatio, 1 / 3);
assert.deepEqual(report.quoted, { won: 1, lost: 1 });
assert.equal(report.wonPremiumCents, 500000);
assert.equal(report.wonWithoutPremium, 0);
// B, C and G started in December. I started in November.
assert.deepEqual(report.received, { total: 3, open: 1, won: 0, lost: 2 });
assert.deepEqual(
  report.outcomes.map((o) => [o.id, o.closedOn, o.premiumCents, o.quoted]),
  [
    ["C", "2026-12-31", null, false],
    ["B", "2026-12-15", 590000, true],
    ["A", "2026-12-10", 500000, true],
  ],
);
assert.deepEqual(report.byProducer, [
  { key: "p1", label: "p1", won: 1, lost: 1, wonPremiumCents: 500000 },
  { key: "p2", label: "p2", won: 0, lost: 1, wonPremiumCents: 0 },
]);
// Sources and lines group without regard to case or stray spaces, and take
// the spelling on the most recent outcome.
assert.deepEqual(report.bySource, [
  { key: "referral", label: "referral", won: 1, lost: 1, wonPremiumCents: 500000 },
  { key: "", label: "No source recorded", won: 0, lost: 1, wonPremiumCents: 0 },
]);
assert.deepEqual(report.byLine.map((g) => [g.label, g.won, g.lost]), [
  ["General liability", 1, 1],
  ["Cyber", 0, 1],
]);
assert.deepEqual(report.byLossReason.map((g) => [g.key, g.label, g.lost]), [
  ["", "No reason chosen", 1],
  ["price", "Price", 1],
]);
const unlisted = { carrierId: null, type: null };
assert.deepEqual(report.byCarrier, [
  { key: "example mutual", label: "Example Mutual", ...unlisted, approached: 2, quoted: 2, declined: 0, bound: 1 },
  { key: "fixture casualty", label: "Fixture Casualty", ...unlisted, approached: 1, quoted: 1, declined: 0, bound: 0 },
  { key: "sample specialty", label: "Sample Specialty", ...unlisted, approached: 1, quoted: 0, declined: 1, bound: 0 },
]);
// With a directory, the names an entry answers to are one row under its own name and type.
const listedAs = pipelineReport({
  ...input,
  carriers: [
    {
      id: "car_1",
      archivedAt: null,
      data: { name: "Example Mutual Insurance", type: "mga", aliases: ["Example Mutual", "Fixture Casualty"] },
    },
    { id: "car_2", archivedAt: "2026-01-01T00:00:00.000Z", data: { name: "Sample Specialty", type: "wholesaler", aliases: [] } },
  ] as never,
}).byCarrier;
assert.deepEqual(
  listedAs.map((c) => [c.key, c.label, c.carrierId, c.type, c.approached, c.quoted, c.bound]),
  [
    ["carrier:car_1", "Example Mutual Insurance", "car_1", "mga", 3, 3, 1],
    ["sample specialty", "Sample Specialty", null, null, 1, 0, 0],
  ],
);
// Lost business by next expiration covers every loss, whatever the period.
assert.deepEqual([report.expiring.from, report.expiring.to], ["2027-01-01", "2027-12-31"]);
assert.deepEqual(
  report.expiring.rows.map((e) => [e.id, e.expires, e.basis, e.doNotContact]),
  [
    ["C", "2027-03-01", "confirmed", false],
    ["D", "2027-06-01", "recorded", true],
    ["B", "2027-12-20", "estimated", false],
  ],
);
assert.deepEqual([report.expiring.undated, report.expiring.later], [1, 1]);
// A leap-day expiration lands on the last day of February.
assert.equal(
  pipelineReport({
    ...input,
    opportunities: [deal("L", "2024-01-01T15:00:00.000Z", { ...lostWith("2024-02-10T18:00:00.000Z"), expirationDate: "2024-02-29" })],
  }).expiring.rows[0].expires,
  "2027-02-28",
);
// A win whose issued term cannot be read is counted, without a premium.
const blind = pipelineReport({ ...input, policies: [] });
assert.deepEqual([blind.won, blind.wonPremiumCents, blind.wonWithoutPremium], [1, 0, 1]);
assert.equal(blind.byCarrier[0].bound, 0);
const one = pipelineReport({ ...input, producerId: "p2" });
assert.deepEqual([one.won, one.lost, one.hitRatio, one.received.total], [0, 1, 0, 1]);
assert.deepEqual(one.expiring.rows.map((e) => e.id), ["C"]);
const empty = pipelineReport({ ...input, from: "2020-01-01", to: "2020-01-31" });
assert.deepEqual([empty.won, empty.lost, empty.hitRatio, empty.outcomes.length], [0, 0, null, 0]);
assert.equal(empty.expiring.rows.length, 3);

// Names and exports for the screen.
const session = {
  timeZone: "America/Chicago",
  members: [{ id: "p1", name: "Pat Example", email: "pat@example.test", role: "member", active: true }],
} as unknown as AgencySession;
const book = {
  opportunities,
  policies: [policy],
  accounts: [{ id: "acct_1", kind: "accounts", data: { name: "Harbor Bakery LLC" } }],
  archivedAccounts: [],
} as unknown as Book;
const view = pipelineView(book, session, on, pipelinePeriod("last_month", on), "");
assert.deepEqual(view.byProducer.map((g) => g.label), ["Pat Example", "Former team member"]);
assert.equal(view.account("acct_1"), "Harbor Bakery LLC");
assert.equal(view.account("gone"), "Account unavailable");
const csv = outcomeCsv(view, view.outcomes);
assert.equal(csv.length, 4);
assert.deepEqual(csv[2], [
  "Harbor Bakery LLC", "B", "General liability", "Pat Example", "referral", "Lost",
  "2026-12-15", "Price", "Fixture", "", "", "5900.00",
]);
assert.deepEqual(csv[3].slice(5), ["Won", "2026-12-10", "", "Issued", "Example Mutual", "5000.00", ""]);
assert.deepEqual(expiringCsv(view, view.expiring.rows)[2].slice(4), [
  "", "", "2027-06-01", "From the opportunity", "2026-11-12", "Stayed with current agent or carrier", "Yes",
]);
const months = expiringMonths(view);
assert.equal(months.length, 12);
assert.deepEqual(months[0], { month: "2027-01", count: 0, contactable: 0 });
assert.deepEqual(months[5], { month: "2027-06", count: 1, contactable: 0 });
assert.deepEqual(months[11], { month: "2027-12", count: 1, contactable: 1 });
const [c, b, a] = view.outcomes;
assert.equal(inFocus(b, { by: "source", key: "referral", label: "Referral" }), true);
assert.equal(inFocus(c, { by: "source", key: "referral", label: "Referral" }), false);
assert.equal(inFocus(c, { by: "reason", key: "", label: "No reason chosen" }), true);
// A win is never listed under a loss reason.
assert.equal(inFocus(a, { by: "reason", key: "", label: "No reason chosen" }), false);
assert.equal(inFocus(c, { by: "producer", key: "p2", label: "" }), true);
assert.equal(inFocus(a, { by: "line", key: "general liability", label: "" }), true);

// The screen, for records closed in the last few days of the real calendar.
const recent = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
const live = {
  ...book,
  opportunities: [
    deal("Bakery package", recent(20), {
      stage: "won",
      closedAt: recent(3),
      policyId: "pol_1",
      source: "Referral",
      outcomeReason: "Issued",
    }),
    deal("Bakery cyber", recent(20), {
      ...lostWith(recent(2), { lossReason: "price" }),
      followUp: { mode: "do_not_contact" },
      expirationDate: new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10),
    }),
  ],
} as unknown as Book;
const shown = renderToStaticMarkup(
  createElement(PipelineReport, { book: live, session, navigate: () => {} }),
).replace(/<!-- -->/g, "");
assert.match(shown, /<h1>Pipeline report<\/h1>/);
assert.match(shown, /<span>Hit ratio<\/span><strong>50%<\/strong><small>1 won of 2 closed<\/small>/);
assert.match(shown, /\$5,000\.00 issued premium/);
assert.match(shown, /Every loss has a reason chosen/);
assert.match(shown, /aria-label="Price, 1 lost"/);
assert.match(shown, /Closed opportunities \(2\)/);
assert.match(shown, /Lost · Price/);
assert.match(shown, /Won · Example Mutual/);
assert.match(shown, /Lost business coming up for renewal \(1\)/);
assert.match(shown, /Do not contact/);
assert.match(shown, /From the opportunity/);
// No claim that anyone was contacted or anything was sent.
assert.doesNotMatch(shown, /sent|emailed|contacted/i);

const blank = renderToStaticMarkup(
  createElement(PipelineReport, {
    book: { ...book, opportunities: [] } as unknown as Book,
    session,
    navigate: () => {},
  }),
).replace(/<!-- -->/g, "");
assert.match(blank, /<span>Hit ratio<\/span><strong>—<\/strong><small>Nothing closed in this period<\/small>/);
assert.match(blank, /No lost business expires in the next 12 months\./);

console.log("pipeline report regression passed.");
