import assert from "node:assert/strict";
import {
  AmsFormSubmissionSchema,
  AmsOpportunitySchema,
  AmsTaskSchema,
  opportunityDueDate,
  outstandingRequirements,
} from "@openams/contracts";
import {
  currentCoverage,
  dollarsToCents,
  quotedMarkets,
  nextStep,
} from "../src/features/agency/opportunity-model";

const intake = AmsFormSubmissionSchema.parse({
  formId: "intake",
  formName: "Fixture application",
  formRevision: 1,
  submittedAt: "2026-11-01T14:00:00.000Z",
  digest: "c".repeat(64),
  contact: { name: "Fixture Applicant", email: "client@example.test" },
  lines: [
    { id: "commercial_auto", label: "Commercial auto" },
    { id: "bop", label: "Business owners" },
  ],
  sections: [
    {
      id: "commercial_auto_current",
      title: "Current auto coverage",
      items: [
        {
          answers: [
            {
              id: "carrier",
              label: "Carrier",
              type: "text",
              value: "Fixture Mutual",
            },
            {
              id: "premium",
              label: "Price",
              type: "currency",
              value: "3410.56",
            },
            {
              id: "expires",
              label: "Expiration",
              type: "date",
              value: "2027-08-01",
            },
          ],
        },
      ],
    },
    {
      id: "bop_current",
      title: "Current business coverage",
      items: [
        {
          answers: [
            { id: "premium", label: "Price", type: "currency", value: "1240" },
          ],
        },
      ],
    },
  ],
});
assert.deepEqual(currentCoverage(intake, "commercial_auto"), {
  line: "Commercial auto",
  currentCarrier: "Fixture Mutual",
  currentPremiumCents: 341056,
  expirationDate: "2027-08-01",
});
assert.deepEqual(currentCoverage(intake, "bop"), {
  line: "Business owners",
  currentCarrier: "",
  currentPremiumCents: 124000,
  expirationDate: null,
});
assert.equal(currentCoverage(intake, "").currentPremiumCents, null);
assert.equal(dollarsToCents(""), null);
assert.equal(dollarsToCents("0"), 0);
assert.equal(dollarsToCents("10.12"), 1012);
const opportunity = AmsOpportunitySchema.parse({
  accountId: "account",
  producerId: "producer",
  title: "Sample fleet",
  line: "Auto",
  targetYear: 2027,
  stage: "quoted",
  markets: [
    {
      id: "one",
      carrier: "First Fixture",
      submittedOn: "2027-01-01",
      status: "quoted",
      premiumCents: 90200,
    },
    {
      id: "two",
      carrier: "Second Fixture",
      submittedOn: "2027-01-02",
      status: "withdrawn",
      premiumCents: 10000,
    },
    {
      id: "three",
      carrier: "Third Fixture",
      submittedOn: "2027-01-01",
      status: "quoted",
      premiumCents: 85000,
    },
  ],
});
assert.deepEqual(
  quotedMarkets(opportunity.markets).map((m) => m.id),
  ["three", "one"],
);
assert.equal(opportunity.markets[0].id, "one");
assert.deepEqual(nextStep(opportunity), { text: "2 quotes from $850.00" });
assert.deepEqual(nextStep({ ...opportunity, missingInfo: "Driver list" }), {
  text: "Driver list",
});
const checklist = AmsOpportunitySchema.parse({
  ...opportunity,
  preparation: {
    requirements: [
      { id: "driver", label: "Driver list" },
      {
        id: "losses",
        label: "Loss runs",
        marketId: "one",
        status: "requested",
        dueDate: "2027-01-08",
      },
      { id: "vin", label: "Vehicle schedule", status: "received" },
    ],
  },
});
assert.deepEqual(nextStep(checklist), {
  text: "Loss runs",
  date: "2027-01-08",
  more: "+1 more",
});
assert.deepEqual(
  outstandingRequirements(checklist.preparation, "three").map((r) => r.id),
  ["driver"],
);
assert.equal(outstandingRequirements(checklist.preparation, null).length, 2);
assert.equal(
  AmsOpportunitySchema.safeParse({
    ...opportunity,
    preparation: {
      requirements: [{ id: "waiver", label: "Loss runs", status: "waived" }],
    },
  }).success,
  false,
);
const plan = {
  mode: "expiration",
  nextExpiration: "2028-03-01",
  leadDays: 1,
} as const;
assert.equal(opportunityDueDate(plan, "2027-03-01"), "2028-02-29");
assert.equal(
  opportunityDueDate({ ...plan, leadDays: 90 }, "2028-02-20"),
  "2028-02-20",
);
assert.equal(
  opportunityDueDate({ mode: "do_not_contact" }, "2027-03-01"),
  null,
);
const review = AmsTaskSchema.parse({ title: "Review", dueDate: "2027-12-01" });
assert.deepEqual(
  nextStep({ ...opportunity, stage: "lost", followUp: plan }, review),
  { text: "Review", date: "2027-12-01" },
);
assert.deepEqual(
  nextStep(
    { ...opportunity, stage: "lost", followUp: { mode: "do_not_contact" } },
    review,
  ),
  { text: "Do not contact" },
);
console.log(
  "Opportunity intake, quote comparison and follow-up checks passed.",
);
