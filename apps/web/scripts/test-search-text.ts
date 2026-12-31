// What every search box finds: numbers however they were typed or saved, and saved values
// but not the names of their fields. Fictional names and numbers.
import assert from "node:assert/strict";
import { AMS_DATA_SCHEMAS, type AmsKind, type AmsRecord } from "@openams/contracts";
import { matchingAccountIds, searchAccount } from "../src/features/agency/account-model";
import { findPolicies, indexPolicies } from "../src/features/agency/document-model";
import { relatedText, searchFor, searchName } from "../src/features/agency/search-text";

const finds = (query: string, ...saved: string[]) => searchFor(query)(...saved);
for (const [saved, typed] of [
  // Spoken over the phone, pasted from a caller's card, or read off a declarations page.
  ["555-0164", ["555-0164", "5550164", "555.0164", "(555) 0164", "555 0164"]],
  ["(212) 555-0164", ["2125550164", "212-555-0164", "+1 (212) 555-0164", "+1 (212) 555\u20110164", "+12125550164", "1-212-555-0164", "5550164"]],
  ["+1 212 555 0164", ["2125550164", "+1 212 555 0164"]],
  ["SSE 50-17865", ["SSE5017865", "sse 50 17865", "SSE-50-17865", "SSE 5017865"]],
  ["DEMO-GL-1042", ["DEMOGL1042", "demo gl 1042", "GL-1042", "gl1042"]],
  ["DEMOGL1042", ["DEMO-GL-1042", "demo-gl 1042"]],
  ["Rosen, Dana", ["dana rosen", "Rosen,", "Rosen, Dana"]],
  // Names as phones type them, or as people leave out what is hard to type.
  ["Zoë O'Brien", ["Zoe OBrien", "zoë o’brien", "O'BRIEN", "ZOË"]],
  ["Zoe O’Brien", ["Zoë", "O'Brien", "obrien"]],
  ["Smith & Sons", ["smith and sons", "Smith & Sons", "smith sons"]],
] as [string, string[]][])
  for (const query of typed) assert.ok(finds(query, saved), `${query} should find ${saved}`);

for (const [saved, typed] of [
  ["555-0164", ["5550165", "555-0165", "0165"]],
  // Words are looked for as typed, so not across the space between two others.
  ["5 cartons of tar", ["softar"]],
  ["Zoë", ["Zoa", "Zoes"]],
  // A date is not a policy number.
  ["2026-12-09", ["20261209", "261209"]],
] as [string, string[]][])
  for (const query of typed) assert.ok(!finds(query, saved), `${query} should not find ${saved}`);
// Two numbers side by side are still two numbers.
assert.ok(!finds("016410523", "555-0164", "10523"));
assert.ok(finds("0164 10523", "555-0164", "10523"));
assert.ok(finds("  ", "anything"));

// Before a client is added again, their name is found however it is joined or spaced.
for (const [saved, typed] of [
  ["A1 Plumbing", ["A-1", "A 1 Plumbing", "a.1"]],
  ["A-1 Plumbing", ["A1", "a1 plumbing"]],
  ["Smith Jones Ltd", ["Smith-Jones", "smithjones"]],
  ["Smith-Jones Ltd", ["Smith Jones", "smithjones ltd"]],
] as [string, string[]][])
  for (const query of typed) assert.ok(searchName(query)(saved), `${query} should find ${saved}`);
for (const query of ["--", "A-2", "Smith-Johns"]) assert.ok(!searchName(query)("A1 Plumbing", "Smith-Jones Ltd"), query);

let made = 0;
const record = <K extends AmsKind>(kind: K, data: object, more: object = {}) =>
  ({
    kind, id: `${kind}-${++made}4417`, archivedAt: null, updatedAt: "2026-11-01T12:00:00.000Z",
    data: AMS_DATA_SCHEMAS[kind].parse(data), ...more,
  }) as unknown as AmsRecord<K>;
const bakery = record("accounts", { name: "Fixture Bakery", status: "active", phone: "212-555-0100", externalId: "C-20418", address: { city: "Elmsford" } });
const garage = record("accounts", { name: "Example Garage", status: "active" });
const dana = record("contacts", { accountId: bakery.id, name: "Dana Rosen", phone: "555-0164" });
const policy = record("policies", {
  accountId: bakery.id, number: "SSE 50-17865", line: "Property", carrier: "Fixture Mutual", status: "active",
  effectiveDate: "2026-02-01", expirationDate: "2027-02-01", premiumCents: 125_000,
});
const task = record("tasks", { accountId: bakery.id, title: "Ask about the oven", dueDate: "2026-12-30", ownerId: "sam-4417" });
const commission = record("commissions", {
  accountId: bakery.id, policyId: policy.id, carrier: "Fixture Mutual", transaction: "renewal", transactionDate: "2026-02-01",
  premiumCents: 125_000, expectedCents: 12_500,
});
const renewal = record("renewals", { accountId: bakery.id, title: "Next term", expirationDate: "2027-02-01", policyIds: [policy.id] });
const book = { accounts: [bakery, garage], contacts: [dana], policies: [policy], tasks: [task], commissions: [commission], renewals: [renewal] };

// Accounts are found by anyone and anything on file for them.
const accounts = (query: string) => [...matchingAccountIds(book, query, ["accounts", "contacts", "policies", "tasks", "commissions", "renewals"])];
for (const query of ["5550164", "(555) 0164", "SSE5017865", "dana rosen", "c20418", "oven", "elmsford"])
  assert.deepEqual(accounts(query), [bakery.id], query);
// The names of fields are not in it, nor what the program keeps for itself.
for (const query of ["carrier", "city", "expirationDate", "accountId", "4417", "null", "false"])
  assert.deepEqual(accounts(query), [], query);

// Money is found as it reads.
const has = (query: string, row: AmsRecord) => searchFor(query)(row);
assert.ok(has("1,250", policy) && has("1250.00", policy) && has("$1,250.00", policy));
assert.ok(!has("$1,251", policy));
assert.ok(has("$0.50", { ...policy, data: { ...policy.data, premiumCents: 50 } }));
// Two numbers of one person are still two.
const two = { ...dana, data: { ...dana.data, mobile: "555-0199" } };
assert.ok(has("5550164", two) && has("5550199", two) && !has("01645550199", two));

// A row is also found by its client, the client's number, and its policy's number.
const related = relatedText(book);
const row = (query: string, item: AmsRecord) => searchFor(query)(item, ...related(item));
for (const item of [commission, renewal]) assert.ok(row("SSE5017865", item) && row("bakery 5550100", item), item.kind);
assert.ok(row("fixture oven", task) && row("2125550100", task) && !row("garage", task));
// An account joined into another goes by both names.
const joined = record("accounts", { name: "Old Fixture Name", status: "active" });
(joined.data as { consolidation: unknown }).consolidation = { targetId: bakery.id };
const moved = record("tasks", { accountId: joined.id, title: "Moved over", dueDate: "2026-12-30" });
const both = relatedText({ ...book, archivedAccounts: [joined] })(moved);
assert.ok(searchFor("old fixture")(...both) && searchFor("bakery")(...both));

// Within an account, a kind of record is a word too. Policies for a file go by the same rule.
assert.deepEqual(searchAccount(book, "contact 5550164").map(({ id }) => id), [dana.id]);
assert.deepEqual(findPolicies(indexPolicies(book), "sse-5017865 fixture").map(({ policy: { id } }) => id), [policy.id]);

// A saved change is searched as saved.
assert.ok(!row("Westchester", bakery));
assert.ok(row("Westchester", { ...bakery, data: { ...bakery.data, notes: "Westchester" } }));

console.log("A search finds phone and policy numbers however they are written, and only what people can read.");
