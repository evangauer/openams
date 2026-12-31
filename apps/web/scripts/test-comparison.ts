// The client's quote comparison: what it costs to stay comes first, on screen and on the
// page the client gets. Fictional records only.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { click, get, getAll, mount } from "./dom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AmsOpportunitySchema,
  priceBasis,
  priceNotes,
  termLength,
  type AmsRecord,
  type AmsSubmissionPreview,
} from "@openams/contracts";
import type { Book } from "../src/features/agency/model";
import type { Opportunity } from "../src/features/agency/opportunity-model";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".css"))
      return { url: "data:text/javascript,export%20default%20{}", shortCircuit: true };
    return next(specifier, context);
  },
});
const {
  ComparisonSelection,
  SubmissionReview,
  comparisonReady,
  startingComparison,
} = await import("../src/features/agency/submission-review");

const policy = {
  id: "term",
  kind: "policies",
  version: "v2",
  archivedAt: null,
  data: {
    accountId: "account",
    status: "active",
    number: "FIX-1",
    line: "Business owners",
    carrier: "Fixture Mutual",
    effectiveDate: "2026-02-01",
    expirationDate: "2027-02-01",
    premiumCents: 486000,
  },
} as unknown as AmsRecord<"policies">;
const deal = {
  id: "deal",
  kind: "opportunities",
  version: "deal-1",
  archivedAt: null,
  data: {
    ...AmsOpportunitySchema.parse({
      accountId: "account",
      producerId: "producer",
      title: "Renewal",
      line: "Business owners",
      targetYear: 2027,
      stage: "quoted",
      currentCarrier: "Fixture Mutual",
      currentPremiumCents: 486000,
      markets: [
        {
          id: "north",
          carrier: "Fixture North",
          status: "quoted",
          submittedOn: "2026-12-01",
          premiumCents: 610000,
          terms: "Same limits",
        },
      ],
    }),
    renewal: { caseId: "case", policyId: "term", policyVersion: "v2" },
  },
} as unknown as Opportunity;
const year = { effectiveDate: "2027-02-01", expirationDate: "2028-02-01" };
const bookWith = (offer?: Record<string, unknown>, version = "offer-1"): Book => ({
  policies: [policy],
  opportunities: [deal],
  renewals: [
    {
      id: "case",
      version,
      kind: "renewals",
      archivedAt: null,
      data: {
        premiumReview: offer && {
          offers: [
            {
              policyId: "term",
              policyVersion: "v2",
              premiumCents: 700000,
              coverage: "matches",
              ...year,
              ...offer,
            },
          ],
        },
      },
    } as unknown as AmsRecord<"renewals">,
  ],
});
const screen = (
  book: Book,
  selection = startingComparison(book, deal),
  record = deal,
) =>
  renderToStaticMarkup(
    createElement(ComparisonSelection, {
      record,
      book,
      selection,
      update: () => {},
    }),
  );
const withData = <T extends { data: object }>(record: T, data: object): T => ({
  ...record,
  data: { ...record.data, ...data },
});

// With an offer on file, staying is the first row and already chosen.
const offered = bookWith({});
const starting = startingComparison(offered, deal);
assert.deepEqual(starting.stay, {
  sourceVersion: "offer-1",
  terms: "Same coverage as your current policy.",
  months: null,
});
assert.equal(starting.includeCurrentPremium, true);
const rows = screen(offered);
assert.match(rows, /checked=""[^>]*>?<strong>Stay with Fixture Mutual<\/strong><span>\$7,000\.00/);
assert.ok(
  rows.indexOf("Stay with Fixture Mutual") < rows.indexOf("Fixture North"),
);
assert.doesNotMatch(screen(offered, { ...starting, stay: null }), /textarea/);

// Without one, nothing claims to know the price of staying.
for (const book of [bookWith(), bookWith({ premiumCents: null })]) {
  assert.equal(startingComparison(book, deal).stay, null);
  assert.doesNotMatch(screen(book), /Stay with|costs to stay/);
}
// An offer for an older version of the policy is named, and can't be picked.
const stale = bookWith({ policyVersion: "v1" });
assert.equal(startingComparison(stale, deal).stay, null);
assert.match(screen(stale), /Record the offer again/);
assert.doesNotMatch(screen(stale), /Stay with/);

// A changed renewal has to say what changes. An unverified one doesn't.
const option = { marketId: "north", terms: "Same limits", months: 12 };
const ready = (book: Book, terms?: string, months: number | null = 12) => {
  const choice = startingComparison(book, deal);
  return comparisonReady(book, deal, {
    ...choice,
    options: [option],
    ...(terms !== undefined && choice.stay && { stay: { ...choice.stay, terms, months } }),
  });
};
const changed = bookWith({ coverage: "changed" });
assert.match(screen(changed), /What changes in the coverage/);
assert.equal(ready(changed), false);
assert.equal(ready(changed, "Wind deductible goes to 2%"), true);
assert.equal(ready(changed, starting.stay!.terms), false);
assert.equal(ready(bookWith({ coverage: "unknown" })), true);
assert.equal(comparisonReady(offered, deal, starting), false, "no quote yet");

// A price says how long it covers. The offer's own dates count over anything typed.
const asked = /<span>Months covered<\/span>/g;
const picked = { ...starting, options: [option] };
for (const latest of [bookWith({ coverage: "changed" }, "offer-2"), bookWith()]) {
  assert.equal(comparisonReady(latest, deal, picked), false);
  assert.doesNotMatch(screen(latest, picked), /Same coverage as your current policy/);
  assert.match(screen(latest, picked), /The renewal offer changed/);
}
const revised = bookWith({ coverage: "changed" }, "offer-2");
let reselected = false;
const refresh = await mount(
  createElement(ComparisonSelection, {
    record: deal,
    book: revised,
    selection: picked,
    update: (next) => {
      assert.deepEqual(next.stay, { sourceVersion: "offer-2", terms: "", months: null });
      assert.deepEqual(next.options, picked.options);
      assert.equal(comparisonReady(revised, deal, next), false);
      reselected = true;
    },
  }),
);
await click(getAll(refresh.container, "input").find((box) => box.parentNode?.textContent.startsWith("Stay with"))!);
assert.equal(reselected, true);
await refresh.unmount();
const missingFile = bookWith({ document: { id: "file", version: "old" } });
assert.equal(startingComparison(missingFile, deal).stay, null);
assert.match(screen(missingFile), /Record the offer again/);
assert.equal(screen(offered, picked).match(asked)?.length, 1, "only the quote");
const undated = bookWith({ effectiveDate: null, expirationDate: null });
assert.equal(screen(undated, picked).match(asked)?.length, 2, "and the offer");
assert.equal(ready(undated, "Same", null), false);
assert.equal(ready(offered, "Same", null), true);
assert.equal(
  comparisonReady(offered, deal, {
    ...picked,
    options: [{ ...option, months: null }],
  }),
  false,
);

// Nobody has said how long a price without dates is for, so its box starts out empty. The policy's
// own length is only a guess: a carrier can offer 12 months after 6.
assert.deepEqual([startingComparison(undated, deal).stay?.months, ready(undated)], [null, false]);
const { container, unmount } = await mount(
  createElement(ComparisonSelection, {
    record: deal,
    book: offered,
    selection: starting,
    update: (next) => {
      assert.deepEqual(next.options, [{ marketId: "north", terms: "Same limits", months: null }]);
      assert.equal(comparisonReady(offered, deal, next), false);
      ticked += 1;
    },
  }),
);
let ticked = 0;
await click(getAll(container, "input").find((box) => box.parentNode?.textContent.startsWith("Fixture North"))!);
assert.equal(ticked, 1);
await unmount();

// The current carrier's price came as a quote, under another of its names.
const own = {
  ...deal.data.markets[0],
  id: "own",
  carrier: "FIXTURE MUT. CO",
  terms: "Same limits as today",
};
const quoted = withData(deal, { markets: [...deal.data.markets, own] });
const listed: Book = {
  ...bookWith(),
  carriers: [
    {
      id: "mutual",
      kind: "carriers",
      archivedAt: null,
      data: { name: "Fixture Mutual", aliases: ["Fixture Mut Co"] },
    } as unknown as AmsRecord<"carriers">,
  ],
};
const chosen = startingComparison(listed, quoted);
assert.deepEqual(chosen.options, [
  { marketId: "own", terms: "Same limits as today", months: null },
]);
assert.match(
  screen(listed, chosen, quoted),
  /checked=""[^>]*>?<strong>Stay with FIXTURE MUT\. CO<\/strong>/,
);
// A linked renewal quote must use the offer's dates and a reviewed explanation of changes.
const linked = {
  ...listed,
  ...bookWith({
    coverage: "changed", premiumCents: own.premiumCents, expirationDate: "2027-08-01",
    quote: { marketId: own.id, version: quoted.version },
  }),
};
const renewal = startingComparison(linked, quoted);
assert.deepEqual(renewal.options, []);
assert.equal(renewal.stay?.terms, "");
assert.equal(comparisonReady(linked, quoted, renewal), false);
assert.equal(comparisonReady(linked, quoted, {
  ...renewal, stay: { ...renewal.stay!, terms: "Higher deductible" },
}), true);
const linkedScreen = screen(linked, renewal, quoted);
assert.match(linkedScreen, /What changes in the coverage/);
assert.match(linkedScreen, /for 6 months/);
assert.doesNotMatch(linkedScreen, /Same limits as today|Months covered/);
const oldChoice = { ...chosen, options: [{ ...chosen.options[0], months: 12 }] };
assert.equal(comparisonReady(linked, quoted, oldChoice), false);
assert.match(screen(linked, oldChoice, quoted), /The renewal offer changed/);
assert.match(screen(linked, renewal, { ...quoted, version: "deal-2" }), /Record the offer again/);

// Two of its quotes can't both be the price to stay. Staff are told to choose one.
const again = { ...own, id: "again", premiumCents: 230000 };
const twice = withData(deal, { markets: [...deal.data.markets, own, again] });
assert.deepEqual(startingComparison(listed, twice).options, []);
const both = (...ids: string[]) =>
  screen(listed, { ...chosen, options: ids.map((marketId) => ({ marketId, terms: "Same", months: 12 })) }, twice);
assert.equal(both("own").match(/Stay with FIXTURE MUT\. CO/g)?.length, 1);
assert.doesNotMatch(both("own", "north"), /You chose/);
assert.doesNotMatch(both("own", "again"), /Stay with/);
assert.match(both("own", "again"), /You chose 2 quotes from the current carrier\. Choose one/);
// It is only another quote when nothing links the names, or on new business.
for (const [book, record] of [
  [bookWith(), quoted],
  [listed, withData(quoted, { renewal: undefined })],
] as const) {
  assert.deepEqual(startingComparison(book, record).options, []);
  assert.doesNotMatch(screen(book, undefined, record), /Stay with/);
}
// Without an expiring policy, someone says how long the current premium covers.
const prospect = withData(deal, { renewal: undefined });
const compared = {
  ...startingComparison(bookWith(), prospect),
  includeCurrentPremium: true,
  options: [option],
};
assert.equal(screen(bookWith(), compared, prospect).match(asked)?.length, 2);
assert.equal(comparisonReady(bookWith(), prospect, compared), false);
assert.equal(
  comparisonReady(bookWith(), prospect, { ...compared, currentMonths: 12 }),
  true,
);
// A premium nobody filled in is not a price of $0.
const unpriced = withData(deal, { currentPremiumCents: 0 });
assert.doesNotMatch(screen(offered, undefined, unpriced), /current premium of/);

// The page the client gets: a dearer quote than today can still be the cheaper choice.
const view: AmsSubmissionPreview = {
  type: "comparison",
  agency: "Fixture Agency",
  contact: "",
  applicant: "Fixture Dental",
  line: "Business owners",
  year: 2027,
  market: "",
  sections: [],
  attachments: [],
  options: [
    {
      carrier: "Fixture Mutual",
      premiumCents: 700000,
      covers: "12 months",
      terms: "",
      stay: true,
    },
    {
      carrier: "Fixture North",
      premiumCents: 610000,
      covers: "12 months",
      terms: "Same limits",
    },
  ],
  currentPremiumCents: 486000,
  currentCovers: "12 months",
  notice: "",
};
const page = (shown: AmsSubmissionPreview) =>
  renderToStaticMarkup(
    createElement(SubmissionReview, { view: shown, documentIds: [] }),
  ).replace(/<[^>]+>/g, "|");
const text = page(view);
assert.match(text, /Stay with Fixture Mutual\|+\$7,000\.00\|+\$2,140\.00 above current/);
assert.match(
  text,
  /Fixture North\|+\$6,100\.00\|+\$900\.00 less than staying\|+\$1,240\.00 above current\|+Same limits/,
);
assert.equal(
  priceBasis(view),
  "Each price is for 12 months. Taxes and fees may be extra.",
);

// Prices for different lengths of time say so, and are not measured against each other.
const mixed: AmsSubmissionPreview = {
  ...view,
  options: [
    { ...view.options[0], premiumCents: 96000, covers: "6 months" },
    { ...view.options[1], premiumCents: 171000 },
    { ...view.options[1], premiumCents: 90000, covers: "6 months" },
    { ...view.options[1], covers: "" },
  ],
  currentPremiumCents: 90000,
  currentCovers: "6 months",
};
const notes = mixed.options.map((o) => priceNotes(mixed, o));
assert.deepEqual(notes, [
  ["Covers 6 months", "$60.00 above current"],
  ["Covers 12 months"],
  ["Covers 6 months", "$60.00 less than staying", "Same as current"],
  [],
]);
assert.match(page(mixed), /Current premium · \$900\.00 for 6 months/);
assert.equal(priceBasis(mixed), "Taxes and fees may be extra.");
for (const [start, end, length] of [
  ["2026-02-01", "2027-02-01", "12 months"],
  ["2026-08-31", "2027-02-28", "6 months"],
  ["2027-02-28", "2027-03-28", "1 month"],
  ["2028-02-29", "2029-02-28", "12 months"],
  ["2026-02-01", "2027-01-15", "348 days"],
  ["2026-02-01", "2026-02-02", "1 day"],
  ["2026-02-01", null, ""],
  ["2026-02-01", "2026-02-01", ""],
] as const)
  assert.equal(termLength(start, end), length);
console.log("Client comparison: price to stay, months covered, stale offers and wording checks passed.");
