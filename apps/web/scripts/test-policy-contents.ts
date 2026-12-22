import assert from "node:assert/strict";
import type { AmsPolicyItem } from "@openams/contracts";
import {
  accountItems,
  addItem,
  addUsual,
  amountText,
  appliesText,
  changedContents,
  changeItem,
  contentsSummary,
  coverageText,
  draftItems,
  dropItem,
  finishContents,
  forAccount,
  interestRequest,
  itemDeductible,
  listItem,
  newInterest,
  parseForms,
  premiumNote,
  setItemDeductible,
  shownOnItem,
  startContents,
  toggleApplies,
  usualCoverages,
  type Exposure,
} from "../src/features/agency/contents-model";
import type { AmsRecord, Book } from "../src/features/agency/model";

const address = { line1: "", line2: "", city: "", state: "", postalCode: "", country: "US" };
const exposure = (id: string, kind: string, name: string, values: object, extra: object = {}) =>
  ({
    id,
    version: "a".repeat(64),
    archivedAt: null,
    data: { accountId: "a1", kind, name, address, description: "", values, importOrigin: null },
    ...extra,
  }) as unknown as Exposure;
const van = exposure("van", "vehicle", "2022 Example Hauler", { year: 2022, make: "Example", model: "Hauler", vin: "TEST0000000000001" });
const driver = exposure("driver", "driver", "Dana Example", { licenseState: "NY" });
const sold = exposure("sold", "vehicle", "Old truck", {}, { archivedAt: "2026-01-01T00:00:00.000Z" });
const book = {
  accounts: [{ id: "a1", data: {} }, { id: "a2", data: {} }],
  exposures: [van, driver, sold, { ...van, id: "elsewhere", data: { ...van.data, accountId: "a2" } }],
} as unknown as Book;
const saved = accountItems(book, "a1");
assert.deepEqual(saved.map(({ id }) => id), ["van", "driver"], "Only what the account still has");
const finish = (draft: ReturnType<typeof startContents>) => {
  const result = finishContents(draft, saved);
  assert.ok("contents" in result, JSON.stringify(result));
  return result;
};
const problem = (draft: ReturnType<typeof startContents>) => {
  const result = finishContents(draft, saved);
  return "problem" in result ? result.problem : "";
};

// A two-vehicle policy with a lienholder: one vehicle on file, one typed here.
const line = "Commercial Auto";
let draft = addUsual(line, startContents());
assert.ok(draft.coverages.some((row) => row.name === "Combined single limit"));
assert.ok(!draft.coverages.some((row) => row.name === "Collision"), "Each vehicle has its own deductibles");
assert.deepEqual(usualCoverages(line, draft), [], "Offered once");
draft = {
  ...draft,
  coverages: draft.coverages.map((row) =>
    row.name === "Combined single limit" ? { ...row, limit: "$1,000,000", premiumCents: 200000 } : row,
  ),
};
draft = listItem(draft, "van");
draft = setItemDeductible(draft, "van", "Collision", "$1,000");
draft = addItem(draft, "vehicle", "new");
draft = changeItem(draft, saved, "new", { values: { year: 2024, make: "Example" } });
assert.equal(draft.items.new.name, "2024 Example");
draft = changeItem(draft, saved, "new", { values: { year: 2024, make: "Example", model: "Cargo" } });
draft = addItem(draft, "driver", "nobody");
const lien = { ...newInterest("lienholder", "lien", "new"), name: "Example Credit Union", reference: "LN-1" };
draft = { ...draft, interests: [lien, newInterest("loss_payee", "blank")] };

const items = draftItems(draft, saved);
assert.equal(
  contentsSummary(draft, items),
  "2 coverages, 2 vehicles, 1 driver, 2 interests",
);
assert.equal(itemDeductible(draft, "van", "Collision"), "$1,000");
assert.equal(itemDeductible(draft, "new", "Collision"), "");
const collision = draft.coverages.find((row) => row.name === "Collision")!;
assert.ok(shownOnItem(collision, items, line), "Read on the vehicle, not listed again");
assert.ok(!shownOnItem({ ...collision, premiumCents: 5000 }, items, line), "Anything more is listed");
assert.equal(appliesText(collision, items), "2022 Example Hauler");
assert.equal(coverageText(collision, book), "Collision · Deductible $1,000 · For 2022 Example Hauler");

const done = finish(draft);
assert.deepEqual(
  done.contents.coverages.map((row) => row.name),
  ["Combined single limit", "Collision"],
  "Usual coverages left empty are not on the policy",
);
assert.deepEqual(done.contents.exposureIds, ["van", "new"], "A driver nobody named was only a click");
assert.deepEqual(done.contents.interests, [lien], "So was an interest nobody named");
assert.deepEqual(
  done.items.map(({ id, name, kind, expectedVersion }) => [id, name, kind, expectedVersion]),
  [["new", "2024 Example Cargo", "vehicle", undefined]],
  "Only what is new or changed is saved again",
);
assert.deepEqual(Object.keys(changedContents(done.contents, {})), ["coverages", "exposureIds", "interests"]);
assert.deepEqual(changedContents(done.contents, done.contents), {});

// Changing one that is on file sends its version. Typing the same thing back sends nothing.
const changed = changeItem(startContents({ exposureIds: ["van"] }), saved, "van", {
  values: { ...van.data.values, year: 2023 },
});
const [item] = finish(changed).items;
assert.deepEqual([item.name, item.expectedVersion], ["2023 Example Hauler", van.version], "A name taken from the details follows them");
assert.deepEqual(finish(changeItem(changed, saved, "van", { values: van.data.values })).items, []);
const renamed = changeItem(startContents({ exposureIds: ["van"] }), saved, "van", { name: "Unit 4" });
assert.equal(finish(changeItem(renamed, saved, "van", { values: { ...van.data.values, year: 2020 } })).items[0].name, "Unit 4");

// Taking a vehicle off takes what was only for it.
const without = finish(dropItem(draft, "new"));
assert.deepEqual([without.contents.exposureIds, without.contents.interests, without.items], [["van"], [], []]);
// The policy turns out to be another account's: what was typed stays, its own vehicles don't.
const moved = forAccount(draft, accountItems(book, "a2"));
assert.deepEqual(moved.exposureIds, ["new", "nobody"]);
assert.ok(!moved.coverages.some((row) => row.name === "Collision"));

// What still needs a person.
assert.match(problem(changeItem(addItem(startContents(), "vehicle", "x"), saved, "x", { values: { use: "Service" } })), /VIN/);
assert.match(problem(changeItem(addItem(startContents(), "driver", "x"), saved, "x", { values: { licenseState: "NY" } })), /driver’s name/);
assert.match(problem(startContents({ interests: [{ ...newInterest("mortgagee", "m"), reference: "12" }] })), /mortgagee’s name/);
assert.match(problem(startContents({ coverages: [{ name: "", limit: "$1", deductible: "", notes: "" }] })), /Name each coverage/);
assert.match(problem(startContents({ forms: [{ number: "", edition: "", title: "Cancellation" }] })), /form’s number/);
assert.equal(problem(startContents({ coverages: [{ name: "Towing", limit: "", deductible: "", notes: "" }] })), "", "A coverage someone named is kept without a limit");

// Whom a coverage or interest is for.
const row = { exposureIds: undefined as string[] | undefined };
const one = toggleApplies(row, "van");
assert.deepEqual(one, { exposureIds: ["van"] });
assert.ok(!("exposureIds" in toggleApplies(one, "van")), "None left means the whole policy");
assert.ok(!("exposureIds" in toggleApplies({ exposureIds: ["van", "new"] }, null)));

// Itemized premiums against the term's.
const priced = [{ name: "A", limit: "", deductible: "", notes: "", premiumCents: 10000 }];
assert.equal(premiumNote([], 10000), "");
assert.match(premiumNote(priced, 10000), /add up to the term premium/);
assert.equal(premiumNote(priced, 12000), "Coverage premiums add up to $100.00. The term premium is $120.00.");

// A plain number is money; anything else stays as typed.
assert.deepEqual(["1000000", "1,500", "500", "25/50", "30 days", "$250", "2%", "50", ""].map(amountText), ["$1,000,000", "$1,500", "$500", "25/50", "30 days", "$250", "2%", "50", ""]);

// A pasted forms schedule. Numbers here follow the common pattern, not a real list.
assert.deepEqual(
  parseForms("XA 00 01 10 13  Example Auto Form\nEX-100 (01/20) Lender endorsement\n\nEX200 Exclusion\nState notice\nXA 99 03\n"),
  [
    { number: "XA 00 01", edition: "10 13", title: "Example Auto Form" },
    { number: "EX-100", edition: "01/20", title: "Lender endorsement" },
    { number: "EX200", edition: "", title: "Exclusion" },
    { number: "State notice", edition: "", title: "" },
    { number: "XA 99 03", edition: "", title: "" },
  ],
);

// A certificate for the lienholder names the vehicle and the loan.
const policy = { id: "p", data: { ...done.contents } } as unknown as AmsRecord<"policies">;
const request = interestRequest(policy, lien, items);
assert.deepEqual([request.policyIds, request.holderName], [["p"], "Example Credit Union"]);
assert.match(request.description, /^2024 Example Cargo\nLienholder: Example Credit Union, loan or contract LN-1$/);
assert.doesNotMatch(interestRequest(policy, { ...lien, type: "additional_insured", exposureIds: undefined }, items).description, /Hauler/);

const sent: AmsPolicyItem[] = done.items;
assert.equal(sent.length, 1);
console.log("Policy contents: two vehicles and a lienholder, typed once.");
