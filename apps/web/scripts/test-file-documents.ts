import assert from "node:assert/strict";
import { documentFacts } from "@openams/contracts";
import {
  findPolicies,
  indexPolicies,
  isChosen,
  placeDocuments,
  policyFor,
  type Document,
} from "../src/features/agency/document-model";
import type { Book } from "../src/features/agency/model";

const policy = (id: string, accountId: string, number: string, year: number, archivedAt: string | null = null) => ({
  id, archivedAt, kind: "policies",
  data: {
    accountId, number, line: "Business owners", carrier: "Evergreen Fixture", carrierNaic: "", carrierId: null, status: "active",
    effectiveDate: `${year}-02-01`, expirationDate: `${year + 1}-02-01`,
  },
});
const book = {
  accounts: [{ id: "a1", data: { name: "Fictional Bakery" } }, { id: "a2", data: { name: "Fictional Workshop" } }],
  policies: [
    policy("p25", "a1", "BOP 100-1", 2025), policy("p26", "a1", "BOP-1001", 2026),
    policy("q26", "a2", "BOP-2002", 2026), policy("gone", "a2", "BOP-2003", 2026, "2026-03-01"),
  ],
} as unknown as Book;
const file = (sha256: string, text: string, filed?: Document["filed"]): Document => ({
  sha256, name: `${sha256}.pdf`, receivedAt: "2026-06-15T10:00:00.000Z", found: documentFacts(`${sha256}.pdf`, text), filed,
});

const placed = placeDocuments(
  [
    file("bill", "Premium invoice\nPolicy BOP-2002"),
    file("dec", "Declarations\nPolicy BOP-1001\n02/01/2026 to 02/01/2027"),
    file("void", "Declarations\nPolicy BOP-2003\n02/01/2026 to 02/01/2027"),
    { sha256: "failed", name: "failed.pdf", receivedAt: "2026-06-15T10:00:00.000Z" },
  ],
  book,
);
// Those that need nothing but a look come first.
assert.deepEqual(placed.map(({ file, match }) => [file.sha256, match.sure, match.terms.map(({ id }) => id)]), [
  ["dec", true, ["p26", "p25"]], ["bill", false, ["q26"]], ["void", false, []], ["failed", false, []],
]);
const [dec, bill, unknown] = placed;
assert.deepEqual([policyFor(dec), isChosen(dec), dec.category], ["p26", true, "policy"]);
assert.equal(isChosen(dec, { on: false }), false);
// A suggestion is never ticked by itself, and nothing can be ticked without a policy.
assert.deepEqual([policyFor(bill), isChosen(bill), bill.category], [undefined, false, "billing"]);
assert.equal(isChosen(unknown, { on: true }), false);
assert.deepEqual([policyFor(bill, { policyId: "p25" }), isChosen(bill, { policyId: "p25" })], ["p25", true]);
// A document someone filed before isn't ticked for the same policy again.
const [again] = placeDocuments([file("dec", "Policy BOP-1001 02/01/2026 to 02/01/2027", [{ policyId: "p26", documentId: "d", at: "", by: "" }])], book);
assert.deepEqual([again.match.sure, isChosen(again), isChosen(again, { policyId: "q26" })], [true, false, true]);

const index = indexPolicies(book);
assert.equal(index.length, 3);
assert.deepEqual(findPolicies(index, "bakery bop1001").map(({ policy }) => policy.id), ["p26", "p25"]);
assert.deepEqual(findPolicies(index, "bop-2002").map(({ client }) => client), ["Fictional Workshop"]);
assert.deepEqual([findPolicies(index, " "), findPolicies(index, "bop", 2).length], [[], 2]);
// A policy number can look like a date, contain only letters or start with 1.
// Rank the exact number ahead of newer partial matches, even beyond the page limit.
const numbered = indexPolicies({
  policies: [
    policy("date", "a1", "1234-56-789012", 2025),
    policy("letters", "a1", "AB-CDE", 2025),
    policy("leading", "a1", "1-202-555-0100", 2025),
    policy("shorter", "a1", "202-555-0100", 2026),
    ...Array.from({ length: 9 }, (_, n) => policy("similar" + n, "a2", "ABC-DE-" + n, 2027)),
  ],
  accounts: book.accounts,
} as unknown as Book);
assert.deepEqual(findPolicies(numbered, "123456789012").map(({ policy }) => policy.id), ["date"]);
assert.equal(findPolicies(numbered, "abcde")[0]?.policy.id, "letters");
assert.deepEqual(findPolicies(numbered, "ABCde bakery").map(({ policy }) => policy.id), ["letters"]);
assert.deepEqual(findPolicies(numbered, "12025550100").map(({ policy }) => policy.id), ["leading"]);
assert.equal(findPolicies(numbered, "2025550100", 1)[0]?.policy.id, "shorter");
console.log("Carrier documents are placed on the policy and term they name, and doubt is left to a person.");
