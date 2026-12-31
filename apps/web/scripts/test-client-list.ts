// An ordinary client list, with no IDs and its own words, and the policy list that goes with
// it: how the rows are read, how a client is found by name, and the import window itself.
// scripts/first-load.test.mjs sends such lists to the real server. Fictional data only.
import assert from "node:assert/strict";
import { choose as pick, click, get, getAll, mount, settle, type, DomEvent } from "./dom";
import "./screens";
import { act, createElement, useState } from "react";
import { AmsAccountSchema, type AmsRecord } from "@openams/contracts";
import { clientWord, importSources, sourceClients } from "../src/features/agency/import-clients";
import { formatCsvRow, type ImportKind } from "../src/features/agency/import-csv";
import {
  checkImportMapping, describeMappingIssues, readImportTable, suggestImportField, suggestImportMapping,
} from "../src/features/agency/import-mapping";
import { clientNotes, readImportRows, unsaid, type ImportAnswers } from "../src/features/agency/import-rows";
import { acceptableDrafts, reconcileMigration } from "../src/features/agency/migration-model";
import type { AgencySession, Book } from "../src/features/agency/model";

// Columns: an ID by any of its names, and the likelier of two.
for (const kind of ["accounts", "contacts", "exposures", "notes", "tasks"] as const)
  for (const header of ["ID", "Record ID", "Source record ID", "ID in the old system"])
    assert.equal(suggestImportField(kind, header), "external_id", `${kind}: ${header}`);
assert.equal(suggestImportField("policies", "Account source ID"), "account_external_id");
assert.deepEqual(suggestImportMapping("accounts", ["ID", "Client ID", "Client"]), [null, "external_id", "name"]);
assert.deepEqual(suggestImportMapping("accounts", ["First Name", "Last name", "Company"]), ["first_name", "last_name", "name"]);
for (const short of ["Client", "Customer", "Insured"])
  assert.deepEqual(suggestImportMapping("accounts", [short, `${short} name`]), [null, "name"], short);
for (const header of ["Client name", "Named Insured", "Customer", "account_name"])
  for (const kind of ["policies", "contacts", "exposures", "notes", "tasks"] as const)
    assert.equal(suggestImportField(kind, header), "account_name", `${kind}: ${header}`);
assert.equal(suggestImportField("policies", "Company"), "carrier");
assert.equal(suggestImportField("contacts", "Company"), "account_name");
assert.equal(suggestImportField("contacts", "Name"), "name");
assert.equal(suggestImportField("policies", "Name"), "account_name");

// A column called Type says either thing, so its words decide.
const typed = (...words: string[]) =>
  suggestImportMapping("accounts", ["Name", "Type"], words.map((word) => ["Example", word]))[1];
assert.equal(typed("Personal", "", "Commercial"), "type");
assert.equal(typed("Client", "Prospect"), "status");
assert.equal(typed("Habitational", "Garage"), null);
assert.equal(typed("", ""), "type");
assert.deepEqual(
  suggestImportMapping("accounts", ["Type", "Status"], [["Customer", "Active"], ["Lead", "Inactive"]]),
  [null, "status"],
);
// In a list with a row for each policy, Status is the policy's.
assert.deepEqual(suggestImportMapping("accounts", ["Client", "Policy #", "Status"], [["One", "FX-1", "Active"]]), ["name", null, null]);
assert.deepEqual(suggestImportMapping("accounts", ["Client", "Policy", "Client status"], [["One", "FX-1", "Active"]]), ["name", null, "status"]);

for (const [word, type] of [
  ["Personal", "person"], ["PERSONAL LINES", "person"], ["PL", "person"], ["Individual", "person"], ["household", "person"],
  ["Commercial", "business"], ["Commercial Lines", "business"], ["LLC", "business"], ["Sole Proprietor", "business"],
  ["Non-profit", "business"], ["Corp.", "business"], ["P", null], ["Both", null], ["", null],
] as const)
  assert.equal(clientWord("type", word), type, word);
for (const [word, status] of [
  ["Active", "active"], ["Client", "active"], ["Current customer", "active"], ["Prospect", "prospect"], ["New lead", "prospect"],
  ["Quoted", "prospect"], ["Inactive", "inactive"], ["Former Client", "inactive"], ["Cancelled", "inactive"], ["canceled", "inactive"],
  ["Archived", null], ["Pending", null],
] as const)
  assert.equal(clientWord("status", word), status, word);

const read = (kind: ImportKind, lines: string[], answers?: ImportAnswers) => {
  const table = readImportTable(lines.join("\n"));
  const mapping = suggestImportMapping(kind, table.headers, table.rows);
  const check = checkImportMapping(kind, table, mapping);
  assert.equal(check.ready, true, describeMappingIssues(check).join(" "));
  return readImportRows(kind, table, mapping, "month_first", false, answers);
};
const ids = (rows: ReturnType<typeof read>) => rows.map((row) => row.problem ?? row.values?.externalId);

// A list without IDs is ready as it is. The same row has the same ID however a spreadsheet
// left it: capitals, punctuation, accents, the zero in front of a ZIP and the four after it.
const plain = [
  "Name,Phone,City,State,ZIP,Type",
  "Fixture & Sons,555-0101,Boston,MA,02139,Commercial",
  "Zoë Example,555-0102,Columbus,OH,43215-1234,Personal",
  "Example Garage,555-0103,Columbus,OH,,Commercial",
];
assert.deepEqual(ids(read("accounts", plain)), ["fixture and sons 02139", "zoe example 43215", "example garage"]);
assert.deepEqual(
  ids(read("accounts", ["Client name,Zip Code", '"FIXTURE AND SONS",2139', "Zoe Example,43215", "Example  Garage.,"])),
  ids(read("accounts", plain)),
);
assert.deepEqual(read("accounts", plain).map((row) => row.values?.type), ["business", "person", "business"]);
// Only name and ZIP are identity fields here. Offices can share a phone or email.
const again = (row: number) =>
  `This looks like the same client as row ${row}. If it's someone else, add them by hand before you import policies, or theirs go to that client.`;
assert.deepEqual(ids(read("accounts", ["Name,ZIP", "Sam Example,43215", "Sam Example,43085", "Sam Example,43215"])), [
  "sam example 43215", "sam example 43085", again(2),
]);
assert.deepEqual(
  ids(read("accounts", [
    "Name,ZIP,Phone,Email", "Maria Example,43215,614-555-0101,", "MARIA EXAMPLE,,(614) 555-0101,", "Maria Example,43085,+1 614 555 0101,",
    "Maria Example,43017,614-555-0102,maria@example.test", "Maria Example,43016,614-555-0103,Maria@Example.test", "Maria Example,,,",
    "Maria Example,43014,,other.maria@example.test",
  ])),
  ["maria example 43215", again(2), "maria example 43085", "maria example 43017", "maria example 43016", again(2), "maria example 43014"],
);
// "Example, Sam" is Sam Example here too.
assert.deepEqual(
  ids(read("accounts", ["Name,ZIP", '"Example, Sam",43215', "Sam Example,43215", '"EXAMPLE, SAM",43085', "Sam Example,43085"])),
  ["example sam 43215", again(2), "example sam 43085", again(4)],
);
// A row that can't come in itself doesn't keep a good one out.
assert.deepEqual(ids(read("accounts", ["Name,ZIP,Status", "Sam Example,43215,Unknown", "Sam Example,43215,Active"])), [
  "Client or prospect must say Active, Inactive or Prospect.", "sam example 43215",
]);

// A name in two columns is one name, unless the row has the name of a business.
assert.deepEqual(
  read("accounts", ["First Name,Last Name,Business name,ZIP", "Dana,Example,,43215", ",Example,,43215", "Riley,Fixture,Example Garage,2139", ",,,43215"])
    .map((row) => row.values?.name ?? row.problem),
  ["Dana Example", "Example", "Example Garage", "Name is blank."],
);
assert.deepEqual(
  read("contacts", ["First,Last,Client ID", "Dana,Example,1001"]).map(({ values }) => [values?.name, values?.externalId]),
  [["Dana Example", "1001 dana example"]],
);
assert.equal(checkImportMapping("accounts", readImportTable("Name\nOne"), ["first_name"]).ready, true);
assert.deepEqual(checkImportMapping("contacts", readImportTable("A,B\nOne,Two"), ["first_name", "last_name"]).missing, ["account_name"]);
// The zero a spreadsheet drops comes back in the address too.
assert.deepEqual(
  read("accounts", ["Name,ZIP", "One,2139", "Two,2139-1234", "Three,43215", "Four,K1A 0B1"])
    .map(({ values }) => (values?.address as { postalCode: string }).postalCode),
  ["02139", "02139-1234", "43215", "K1A 0B1"],
);
// The end of a list or a page is not a client, whatever column the number is in. One with the
// word in the name is, and so is one called by a number who has a phone.
assert.deepEqual(
  ids(read("accounts", [
    "Name,City,Phone", "Total,,", "Grand Total: 412,,", "Subtotal,,", "Total clients: 412,,", "Page 1 of 3,,", "Total clients,,412", 'Total,"1,204",',
    "Clients: 412,,", "Record count: 412,,", "412,,", "End of report,,",
    "Total Roofing,,", "Total,Dayton,", "Total clients,,614-555-0101", "Page Example,,", "Count Fixture,,", "1904,,614-555-0101", "All Clients,,",
  ])),
  [...Array(11).fill("This looks like a total or a page number, not a client."),
    "total roofing", "total", "total clients", "page example", "count fixture", "1904", "all clients"],
);
assert.match(String(ids(read("accounts", ["Name", `${"long ".repeat(60)}one`]))[0]), /^(long ){40}\d+$/);
assert.notEqual(...(ids(read("accounts", ["Name", `${"long ".repeat(60)}one`, `${"long ".repeat(60)}two`])) as [string, string]));

// What the list doesn't say is asked, and the answer goes on those rows only.
const partly = readImportTable("Name,Status,Type\nOne,Active,\nTwo,,Personal\nThree,Unknown word,Commercial");
const partlyMapped = suggestImportMapping("accounts", partly.headers, partly.rows);
assert.deepEqual(unsaid("accounts", partly, partlyMapped, "status"), { rows: 1, all: false });
assert.deepEqual(unsaid("accounts", partly, partlyMapped, "type"), { rows: 1, all: false });
const answered = readImportRows("accounts", partly, partlyMapped, "month_first", false, { status: "inactive", type: "business" });
assert.deepEqual(answered.map((row) => [row.values?.status, row.values?.type]), [
  ["active", "business"], ["inactive", "person"], [undefined, undefined],
]);
assert.equal(answered[2]!.problem, "Client or prospect must say Active, Inactive or Prospect.");
const silent = readImportTable("Name\nOne\nTwo");
assert.deepEqual(unsaid("accounts", silent, ["name"], "status"), { rows: 2, all: true });
assert.equal(unsaid("policies", silent, ["name"], "status").rows, 0);
// Nobody is asked about a row without a name or the sum under the list.
const summed = readImportTable("First,Last,Type,Office\nDana,Example,Personal,Main\n,,,Main\nTotal,,,\nRiley,Fixture,,Main");
const half = ["first_name", "last_name", "type", "__ignore__"];
assert.deepEqual(unsaid("accounts", summed, half, "type"), { rows: 1, all: false });
assert.deepEqual(unsaid("accounts", summed, half, "status"), { rows: 2, all: true });
assert.equal(unsaid("accounts", { ...summed, rows: summed.rows.slice(0, 3) }, half, "type").rows, 0);
assert.equal(read("accounts", ["Name,Type", "One,Personal", "Two,Whatever"])[1]!.problem, "Person or business must say Person or Business.");

// The clients an agency has. "Own" ones came from this source.
let made = 0;
const account = (data: Record<string, unknown>, more: object = {}) => ({
  kind: "accounts", id: `account-${++made}`, version: "v1", revision: 1, archivedAt: null,
  createdAt: `2026-01-${String(made).padStart(2, "0")}T15:00:00.000Z`, updatedAt: "2026-01-09T15:00:00.000Z", createdBy: "me",
  data: AmsAccountSchema.parse({ source: "Old list", ...data }), ...more,
}) as unknown as AmsRecord<"accounts">;
const zip = (postalCode: string) => ({ address: { postalCode } });
const bakery = account({ name: "Fixture Bakery", legalName: "Fixture Baking Company LLC", externalId: "1001", ...zip("43215") });
const north = account({ name: "Example Dental", externalId: "2001", ...zip("43215") });
const south = account({ name: "Example Dental", externalId: "2002", ...zip("43085") });
const byHand = account({ name: "Hand Typed Florist", source: "" });
const kept = account({ name: "Joined Garage", source: "" });
const joined = account({ name: "Joined Garage & Tire", externalId: "3001" });
Object.assign(joined.data, { consolidation: { targetId: kept.id } });
const gone = account({ name: "Closed Example", externalId: "4001" }, { archivedAt: "2026-01-09T15:00:00.000Z" });
const later = account({ name: "Later Example", source: "Newer list", externalId: "1" });
const book: Book = { accounts: [bakery, north, south, byHand, kept, joined, later], archivedAccounts: [gone] };
assert.deepEqual(importSources(book), ["Newer list", "Old list"]);
assert.deepEqual(importSources(null), []);
assert.deepEqual(importSources({ accounts: [bakery, account({ name: "One", source: "OLD LIST", externalId: "6001" })] }), ["OLD LIST"]);
const clients = sourceClients(book, " old LIST ");
assert.deepEqual(["1001", "4001", "1"].map(clients.has), [true, true, false]);
assert.deepEqual(clients.named("fixture bakery"), ["1001"]);
assert.deepEqual(clients.named("Fixture Baking Company, LLC"), ["1001"]);
assert.deepEqual(clients.named("Example Dental"), ["2001", "2002"]);
assert.deepEqual(clients.named("Example Dental", "43085-0001"), ["2002"]);
assert.deepEqual(clients.named("Example Dental", "90210"), []);
// An address saved without the zero in front is the same place.
const boston = account({ name: "Boston Example", externalId: "5001", ...zip("2139") });
assert.deepEqual(sourceClients({ accounts: [boston] }, "Old list").named("Boston Example", "02139"), ["5001"]);
// Accounts that were joined are one client, under either name.
assert.deepEqual([clients.named("Joined Garage"), clients.named("Joined Garage and Tire")], [["3001"], ["3001"]]);
assert.deepEqual([clients.named("Hand Typed Florist"), clients.named("Closed Example"), clients.named("")], [[], [], []]);
assert.deepEqual(
  ["Hand Typed Florist", "LATER EXAMPLE", "Example Dental", "Joined Garage", "Nobody"].map((name) => clients.anyone(name).length),
  [1, 1, 2, 1, 0],
);

// A client the agency has keeps their ID, from a list that had IDs or one that had none.
assert.deepEqual(
  ids(read("accounts", [
    "Name,ZIP", "Fixture Bakery,43215", "Fixture Bakery,", "Fixture Bakery,90210", "Example Dental,", "New Example,43215",
  ], { clients })),
  ["1001", again(2), "fixture bakery 90210",
    "More than one client already has this name. Add this one by hand if it is new.", "new example 43215"],
);
// A shared phone does not join a new office to either of two existing ones.
assert.deepEqual(
  ids(read("accounts", ["Name,ZIP,Phone", "Example Dental,43215,555-0101", "Example Dental,43085,555-0101", "Example Dental,43017,555-0101"], { clients })),
  ["2001", "2002", "example dental 43017"],
);
// A new ID never takes over an existing client by name, in either row order.
const first = account({ name: "Sam Example", externalId: "sam example 43215", ...zip("43215") });
const since = sourceClients({ accounts: [first] }, "Old list");
const conflictId = /another ID/;
for (const order of [["77", "78"], ["78", "77"]]) {
  const rows = read("accounts", ["ID,Name,ZIP", ...order.map((id) => id + ",Sam Example,43215")], { clients: since });
  assert.deepEqual(rows.map((row) => row.identity), order);
  for (const row of rows) assert.match(row.problem!, conflictId);
}
assert.deepEqual(ids(read("accounts", ["ID,Name,ZIP", "78,Sam Example,43085"], { clients: since })), ["78"]);
assert.deepEqual(ids(read("accounts", ["Name", '"Example, Sam"'], { clients: since })), ["sam example 43215"]);

// Another system has a 1001 as well. Nothing goes to a client with somebody else's name, and
// sharing the trade or the last name isn't enough.
const elsewhere = (name: string) =>
  `The client with this ID is called ${name} here. If this list is from another system, change “Where this list is from”. If the ID is right, correct the name.`;
assert.deepEqual(
  ids(read("accounts", ["ID,Name", "1001,Zed Plumbing LLC", "2001,Dana Example", "2002,Harbor Dental", "1003,New Example"], { clients })),
  [elsewhere("Fixture Bakery"), elsewhere("Example Dental"), elsewhere("Example Dental"), "1003"],
);
assert.deepEqual(
  [["1001", "Zed Plumbing"], ["3001", "Zed Plumbing"], ["4001", "The Zed Company"], ["1001", "Bakery, The Fixture"], ["1001", "Fixture Baking Co"],
    ["1001", "Fixture Bakery of Ohio Inc."], ["3001", "Joined Garage"], ["1001", "The Company"], ["9", "Zed Plumbing"]]
    .map(([id, name]) => clients.otherwise(id, name)),
  ["Fixture Bakery", "Joined Garage", "Closed Example", "Fixture Bakery", "Fixture Bakery", "Fixture Bakery", null, "Fixture Bakery", null],
);

// Policies and the rest find their client by name, or by an ID that is known.
const shared =
  "More than one client has this name. If they're the same, join them under Details on the client's page. If not, give the row the right one's external record ID (see Edit account), or add this one by hand. Don't rename one of them instead: the other would get every policy with this name.";
const oneArchived =
  "Two clients have this name, and one of them is archived. If they're the same, restore that one from Accounts and join the two under Details on the client's page. If not, give the row the right one's external record ID (see Edit account), or add this one by hand.";
const archived = (what: string) =>
  `The client with this ${what} is archived here. Restore them from Accounts first, or leave the row out.`;
const policies = (...lines: string[]) => [
  "Insured,Policy #,LOB,Carrier,Effective,Expiration,Premium",
  ...lines.map((name, index) => `${name},FX-${index},Property,Fixture Mutual,1/1/2026,1/1/2027,100`),
];
assert.deepEqual(
  read("policies", policies("Fixture Bakery", "FIXTURE BAKING COMPANY LLC", "Example Dental", "Hand Typed Florist", "", '"Bakery, Fixture"', "Closed Example"), { clients })
    .map((row) => row.values?.accountExternalId ?? row.problem),
  ["1001", "1001", shared,
    "The client with this name was added by hand. Import them from this source too, then join the two under Details on the client's page.",
    "Client name is blank.", "1001", archived("name")],
);
// A rename leaves only the client's current, legal and trade names available.
const renamed = sourceClients({ accounts: [account({ name: "Renamed Since", externalId: "sam example 43215" })] }, "Old list");
assert.deepEqual(
  read("policies", policies("Sam Example", "Renamed Since"), { clients: renamed }).map((row) => row.values?.accountExternalId),
  [undefined, "sam example 43215"],
);
const fromNewer =
  "The client with this name came from “Newer list”. If this list did too, change “Where this list is from”. If not, import them from this source too, then join the two under Details on the client's page.";
assert.equal(read("policies", policies("Later Example"), { clients })[0]!.problem, fromNewer);
const notHere = "No client from this source has this name. Import the client first, or use the name they have here.";
assert.equal(read("policies", policies("Nobody"), { clients })[0]!.problem, notHere);
// Two with one name are two wherever the second came from: a father from the list, and his son,
// whom it was asked about and who was then added by hand.
const father = account({ name: "Sam Example", externalId: "sam example 43215", ...zip("43215") });
const son = account({ name: "Sam Example", source: "", ...zip("43215") });
const closed = (record: AmsRecord<"accounts">) => ({ ...record, archivedAt: "2026-01-09T15:00:00.000Z" });
const madeUp = (accounts: AmsRecord[] = [], archivedAccounts: AmsRecord<"accounts">[] = []) =>
  sourceClients({ accounts, archivedAccounts }, "Old list");
const whose = (...some: Parameters<typeof madeUp>) => {
  const [row] = read("policies", policies("Sam Example"), { clients: madeUp(...some) });
  return row!.values?.accountExternalId ?? row!.problem;
};
assert.deepEqual([whose([father]), whose([father, son])], ["sam example 43215", shared]);
// They stay two when one is archived, wherever that one came from, or their policies would go to
// the other.
const second = account({ name: "Sam Example", externalId: "78", ...zip("43085") });
const cousin = account({ name: "Sam Example", source: "Newer list", externalId: "78" });
assert.deepEqual([second, son, cousin].map((other) => whose([father], [closed(other)])), Array(3).fill(oneArchived));
assert.deepEqual(
  [whose([], [closed(second)]), whose([son], [closed(second)]), whose([], [closed(son)])],
  [archived("name"), archived("name"), notHere],
);

// An ID nobody has is not looked up by name, because that finds the other one of two.
const lines = (rows: string[], from = clients) => {
  const table = readImportTable(["Client ID,Client,Contact name", ...rows].join("\n"));
  return readImportRows("contacts", table, suggestImportMapping("contacts", table.headers), "month_first", false, { clients: from })
    .map((row) => row.values?.accountExternalId ?? row.problem);
};
const unknown = "No client from this source has this ID. Import the client first, or correct the ID.";
// A join must not change a generated record ID on replay. Retain both source
// IDs so the file can name the original one, regardless of account order.
const merged = { ...father, data: { ...father.data, consolidation: { targetId: second.id } } };
for (const accounts of [[merged, second], [second, merged]]) {
  const directory = madeUp(accounts);
  for (const [kind, heading, data] of [
    ["contacts", "Contact Name", "Rowan Fixture"],
    ["tasks", "Title,Due Date", "Call back,2026-12-10"],
    ["notes", "Occurred At,Body", "2026-12-10,Fixture note"],
    ["exposures", "Kind,Name", "vehicle,Fixture van"],
  ] as const) {
    const file = ["Client ID,Client Name," + heading, ",Sam Example," + data];
    const original = read(kind, file, { clients: madeUp([father]) })[0]!;
    assert.ok(original.values?.externalId);
    const replay = read(kind, file, { clients: directory })[0]!;
    assert.equal(replay.values, null);
    assert.match(replay.problem!, /original client ID/);
    file[1] = father.data.externalId + file[1];
    assert.equal(read(kind, file, { clients: directory })[0]!.values?.externalId, original.values.externalId);
  }
}
// Two shared words are not enough, even when an ID is supplied.
const east = account({ name: "Fixture Park East", externalId: "11", dba: "Fixture East" });
const west = account({ name: "Fixture Park West", externalId: "12" });
const parks = madeUp([east, west]);
assert.deepEqual(lines(["11,Fixture Park West,One", "11,Fixture East,Two"], parks), [
  elsewhere("Fixture Park East"), "11",
]);
const policyWithId = (name: string) => read("policies",
  policies(name).map((row, i) => (i ? "11," : "Client ID,") + row), { clients: parks })[0]!;
assert.equal(policyWithId("Fixture Park West").values, null);
const eastRow = policyWithId("Fixture Park East").values!;
assert.equal(eastRow.matchedAccountName, "Fixture Park East");
assert.equal(eastRow.suppliedAccountId, "11");
assert.deepEqual(
  lines(["2001,Example Dental,Known ID", "55,Fixture Bakery,Unknown ID", "56,Nobody,Neither", ",Fixture Bakery,Only a name", "57,,Only an ID", "1001,Zed Plumbing,Another system's", "4001,Closed Example,Archived", "58,Later Example,From elsewhere"]),
  ["2001", unknown, unknown, "1001", unknown, elsewhere("Fixture Bakery"), archived("ID"), unknown],
);
const florist = account({ name: "Florist", externalId: "florist" });
assert.deepEqual(lines(["13,Florist,One"], madeUp([], [closed(florist)])), [unknown]);
// Someone joined into a client who was archived since is archived with them.
const primary = account({ name: "Example Holdings", source: "" });
const folded = account({ name: "Sam Example", externalId: "79" });
Object.assign(folded.data, { consolidation: { targetId: primary.id } });
assert.deepEqual(
  [[primary, folded], [folded]].map((here) => {
    const from = here.length === 2 ? madeUp(here) : madeUp(here, [closed(primary)]);
    return [lines(["79,Sam Example,One", ",Example Holdings,Two"], from), from.double("Sam Example")];
  }),
  [
    [["79", "79"], { name: "Sam Example (here as Example Holdings)", archived: false }],
    [[archived("ID"), archived("name")], { name: "Sam Example (archived as Example Holdings)", archived: true }],
  ],
);
// A supplied ID is never evidence of a former name, even if it is lowercase
// or contains a space. A generated ID cannot take a different client's key.
const opaque = madeUp([
  account({ name: "Fixture Bakery", externalId: "west" }),
  account({ name: "Fixture Laundry", externalId: "old 19" }),
]);
assert.deepEqual(lines([",West,One", "new-99,Fixture Laundry,Two"], opaque), [
  notHere, unknown,
]);
assert.match(read("accounts", ["Name", "West"], { clients: opaque })[0]!.problem!, /already has the ID/);
const generated = read("accounts", ["Name", "Fixture Garden", "Fixture Mill"]);
const garden = madeUp(generated.map(({ name, identity }) => account({ name, externalId: identity })));
const conflict = ["900,Fixture Garden,One", "900,Fixture Mill,Two"];
// The same unknown ID is rejected whether files arrive together or separately.
for (const file of [conflict, ...conflict.map((row) => [row])])
  assert.deepEqual(lines(file, garden), file.map(() => unknown));
assert.deepEqual(lines([",Fixture Garden,One", ",Fixture Mill,Two"], garden), ["fixture garden", "fixture mill"]);

// Never let the first client take a shared source ID, even across API batches.
const sharedId = ["900,Fixture Garden", "900,Fixture Mill"];
const separators = Array.from({ length: 250 }, (_, i) => `id-${i},Fictional client ${i}`);
for (const order of [sharedId, [...sharedId].reverse()]) {
  for (const from of [madeUp(), madeUp([account({ name: "Fixture Garden", externalId: "fixture garden" })])]) {
    const rows = read("accounts", ["ID,Name", order[0]!, ...separators, order[1]!], { clients: from });
    for (const row of [rows[0]!, rows.at(-1)!]) {
      assert.match(row.problem!, /same ID to different clients/);
      assert.equal(row.values, null);
    }
    assert.equal(rows.filter((row) => !row.problem).length, 250);
  }
}

// An archived client also needs review when a new ID appears.
assert.deepEqual(ids(read("accounts", ["Name", "Closed Example"], { clients })), ["4001"]);
assert.match(read("accounts", ["ID,Name", "13,Florist"], { clients: madeUp([], [closed(florist)]) })[0]!.problem!, conflictId);

// Somebody left out can be taken for the client who has the same name, unless two have it or
// they are here already.
const notesOn = (list: string[], refused: number[], ...some: Parameters<typeof madeUp>) => {
  const from = madeUp(...some);
  const checked = read("accounts", list, { clients: from });
  return clientNotes(
    checked,
    checked.map(({ line, identity, problem }) => ({
      line, status: problem || refused.includes(line) ? "error" : from.has(identity) ? "existing" : "ready",
    })),
    from,
  );
};
const noted = (rows: string[], ...rest: [number[], ...Parameters<typeof madeUp>]) =>
  notesOn(["Name,ZIP,Phone,Email", ...rows], ...rest);
const sams = ["Sam Example,43215,614-555-0101,", '"EXAMPLE, SAM",43085,614-555-0202,not an email', "Dana Example,43215,,", "Total,,,"];
assert.deepEqual(noted(sams, [3]), { doubles: [], mistakable: ["EXAMPLE, SAM"] });
assert.deepEqual(noted(sams, [3], [father]).mistakable, ["EXAMPLE, SAM"]);
assert.deepEqual(noted(sams, [3], [father, second]).mistakable, []);
assert.deepEqual(noted(sams, [2], [father]).mistakable, []);
assert.deepEqual(noted(sams, []), { doubles: [], mistakable: [] });
assert.deepEqual(noted([...sams, "Sam Example,43017,,"], [3]).mistakable, []);
assert.deepEqual(noted([...sams, "Sam Example,43215,614-555-0303,"], []).mistakable, []);
// Nor when an archived one has it, because that holds the policies.
assert.deepEqual([son, father].map((other) => noted(sams, [3], [], [closed(other)]).mistakable), [[], []]);
// A comma too many or too few leaves them out too, and so does an ID that is somebody else's.
// The one who has the row's ID and its name is the same client.
const wide = "Sam Example,43085,614-555-0202,,one too many";
assert.deepEqual(
  [noted([sams[0]!, wide], []), noted([wide], [], [father]), noted(["Sam Example,43085"], [], [father]), noted([wide], []), noted([wide], [], [father, second])]
    .map(({ mistakable }) => mistakable),
  [["Sam Example"], ["Sam Example"], ["Sam Example"], [], []],
);
const oven = account({ name: "Fixture Bakery", externalId: "12" });
assert.deepEqual(
  ["12,Sam Example,43017", "12,Sam Example,43017,one too many", "78,Sam Example,43085,one too many", "13,Sam Example,43017,one too many"]
    .map((row) => notesOn(["ID,Name,ZIP", row], [], [second, oven]).mistakable),
  [["Sam Example"], ["Sam Example"], [], ["Sam Example"]],
);
// Only exact names (including legal names and DBAs) produce duplicate warnings.
const group = account({ name: "Riley Fixture Group", externalId: "7", phone: "(614) 555-0177" });
const partners = account({ name: "Harbor Dental", legalName: "Harbor Partners LLC", source: "Newer list", externalId: "8", phone: "614-555-0166" });
const former = account({ name: "Zed Fixture Jr", source: "", email: "zed@example.test" });
assert.deepEqual(
  noted([
    "Riley Fixture,,555-0177,", "Riley Newname,,614-555-0177,", "Ryley Fixture,,614-555-0177,", "Dana Example,,614-555-0177,", "The Dana Group LLC,,614-555-0188,",
    "The Example LLC,,614-555-0166,", "Harbor Partners LLC,,,", "Harbor Dental,,,", "Zed Newname,,,ZED@example.test", "Zed Fixture,,,", "Sam Example,43017,,", "New Example,,,",
  ], [], [group, partners], [closed(former), closed(second)]).doubles.map(({ name, archived }) => [name, archived]),
  [
    ["Harbor Partners LLC (here as Harbor Dental)", false], ["Harbor Dental", false],
    ["Sam Example (archived)", true],
  ],
);
const nobody = checkImportMapping("policies", readImportTable("Policy #,LOB\nFX-1,Property"), ["policy_number", "line"]);
assert.match(describeMappingIssues(nobody)[0]!, /required field: Client name, or their ID in the old system; Carrier; /);
// Two notes of one moment are two. What they say stays out of their IDs.
const notes = ids(read("notes", [
  "Client,Date,Note", "Fixture Bakery,2026-01-10T15:00:00Z,Asked about the oven", "Fixture Bakery,2026-01-10T15:00:00Z,Asked about the van",
], { clients }));
assert.equal(new Set(notes).size, 2);
for (const id of notes) assert.match(String(id), /^1001 2026 01 10t15 00 00z \d+$/);

// An ID-less follow-up belongs to one policy term. Case alone does not
// change the term, but another number, carrier or effective date does.
for (const kind of ["notes", "tasks"] as const) {
  const follow = (term: string) => ids(read(kind, [
    `Client ID,${kind === "notes" ? "Body,Date" : "Title,Due date"},Policy number,Policy carrier,Policy effective date`,
    `1001,Check renewal,11/1/2026,${term}`,
  ]))[0];
  const key = follow("FX-1,Fixture Mutual,1/1/2026");
  assert.equal(key, follow("fx-1,FIXTURE MUTUAL,01/01/2026"));
  for (const term of ["FX1,Fixture Mutual,1/1/2026", "FX-1,Other Mutual,1/1/2026", "FX-1,Fixture Mutual,1/1/2027"])
    assert.notEqual(key, follow(term));
}

// The result names the client, not the ID.
const session = {
  workspaceName: "Fixture Agency", timeZone: "America/New_York",
  actor: { userId: "me", tenantId: "agency", role: "admin", name: "Riley Fixture" },
  members: [{ id: "me", name: "Riley Fixture", role: "admin", active: true }],
  readableKinds: ["accounts", "policies"], writableKinds: ["accounts", "policies"],
} as unknown as AgencySession;
// A client renamed after review must no longer qualify for bulk acceptance.
const draft = { kind: "policies", id: "draft", data: {
  ...eastRow, accountId: east.id, status: "draft", sourceReference: "Fixture list",
} } as unknown as AmsRecord;
for (const name of ["Fixture Park East", "Fixture River"]) {
  const report = reconcileMigration({
    accounts: [{ ...east, data: { ...east.data, name } }, west], policies: [draft],
  }, session, "Old list", [{ kind: "policies", name: "terms.csv", rows: [eastRow] }], "batch")!;
  assert.equal(acceptableDrafts(report.rows).length, Number(name === east.data.name));
}
// A name-only preview taken before a join must not become acceptable when
// the same name now covers two different source IDs.
const namedRow = read("policies", policies("Sam Example"), { clients: madeUp([father]) })[0]!.values!;
const previouslyMatched = { ...draft, data: { ...draft.data, ...namedRow, accountId: father.id } };
for (const accounts of [[father], [merged, second]]) {
  const report = reconcileMigration({ accounts, policies: [previouslyMatched] } as Book,
    session, "Old list", [{ kind: "policies", name: "terms.csv", rows: [namedRow] }], "batch")!;
  assert.equal(acceptableDrafts(report.rows).length, accounts.length === 1 ? 1 : 0);
}
// The other draft may be outside the batch being compared.
const joinedEast = { ...east, data: { ...east.data, consolidation: { targetId: west.id } } };
const anotherDraft = { ...draft, id: "other", data: { ...draft.data, accountId: west.id } };
const joinedReport = reconcileMigration({
  accounts: [joinedEast, west], policies: [draft, anotherDraft],
} as Book, session, "Old list", [{ kind: "policies", name: "terms.csv", rows: [eastRow] }], "batch")!;
assert.equal(acceptableDrafts(joinedReport.rows).length, 0);
assert.match(joinedReport.rows[0].checks.join(" "), /joined/i);
const compared = reconcileMigration(book, session, "Old list", [
  { kind: "accounts", name: "clients.csv", rows: [{ externalId: "1001", name: "Fixture Bakery" }] },
  { kind: "policies", name: "policies.csv", rows: read("policies", policies("Fixture Bakery"), { clients }).map((row) => row.values!) },
])!;
assert.deepEqual(compared.rows.map((row) => row.title), [
  "Fixture Bakery", "Example Dental", "Example Dental", "Joined Garage & Tire", "Closed Example", "FX-0 · Fixture Bakery",
]);

// The window, with an API that lives here.
const saved = new Map<string, Record<string, unknown>>();
const sent: { path: string; body: { source: string; kind: string; rows: Record<string, string>[]; lines: number[] } }[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const path = url.replace("/api/agency/", "");
  const { input, ...plan } = JSON.parse(String(init!.body));
  const body = input ?? plan;
  sent.push({ path, body });
  const rows = body.rows.map((row: Record<string, string>, index: number) => {
    const key = `${body.source}:${row.externalId ?? row.number}`;
    const status = saved.has(key) ? "existing" : (row.email || "@").includes("@") ? "ready" : "error";
    if (path === "import/apply") saved.set(key, row);
    return { line: body.lines[index], identity: row.externalId, status: path === "import/apply" && status === "ready" ? "created" : status, message: "" };
  });
  return Response.json(path === "import/apply"
    ? { stopped: false, created: rows.length, outcomes: rows }
    : { fingerprint: "f", premiumCents: 0, rows });
}) as typeof fetch;

const { ImportDialog } = await import("../src/features/agency/import-dialog");
/** The window, with the records it has once an import is done. */
const show = (current: Book | null, loading = false, after = current) => {
  const Window = () => {
    const [book, setBook] = useState(current);
    return createElement(ImportDialog, { book, loading, session, close() {}, done: () => setBook(after), saved() {} });
  };
  return mount(createElement(Window));
};
type Page = Awaited<ReturnType<typeof show>>["container"];
const choose = async (page: Page, name: string, lines: string[]) => {
  const input = get(page, "[type='file']");
  Object.assign(input, { files: [new File([lines.join("\n")], name)] });
  await act(async () => { input.dispatchEvent(new DomEvent("change")); });
  await settle();
};
const question = (page: Page, label: string) =>
  getAll(page, "label").find((each) => each.textContent.startsWith(label))?.querySelector("select");
// Where the list is from: a menu of the systems there are, or a box for the name of a new one.
const where = (page: Page) => question(page, "Where this list is from");
const naming = (page: Page) => getAll(page, "[placeholder^='Your old system']")[0];
const from = (page: Page) => (naming(page) as unknown as HTMLInputElement).value;
const validate = async (page: Page) => {
  await click(get(page, "button", "Validate without importing"));
  for (let turn = 0; turn < 4; turn++) await settle();
};
const alerts = (page: Page) => getAll(page, ".agency-form-error").map((each) => each.textContent);
/** The bar at the bottom, which stays in view: Validate, then what there is to import. */
const bar = (page: Page) => getAll(get(page, "footer"), "button").map((each) => each.textContent);

// A first list: named after its file, ready without an ID, and nothing is guessed.
{
  const { container, unmount } = await show({ accounts: [byHand] });
  assert.deepEqual(bar(container), ["Close", "Validate without importing"]);
  await validate(container);
  assert.deepEqual(alerts(container), ["Choose a CSV file first."]);
  await choose(container, "clients.xlsx", ["PK"]);
  assert.deepEqual(alerts(container), ["Save this spreadsheet as a CSV file first, then choose that file."]);
  await choose(container, "clients 2026.csv", ["Name,Phone,ZIP", "Fixture Bakery,555-0101,43215", "Hand Typed Florist,555-0102,43215"]);
  assert.deepEqual([from(container), !!where(container)], ["clients 2026", false]);
  assert.match(container.textContent, /This list has no IDs, so each client gets one made from their name and ZIP\./);
  await validate(container);
  assert.deepEqual(alerts(container), ["Say whether these are current clients or prospects."]);
  await pick(question(container, "Are these current clients or prospects?")!, "active");
  await validate(container);
  assert.deepEqual(alerts(container), ["Say whether these are people or businesses."]);
  await pick(question(container, "Are these people or businesses?")!, "person");
  assert.equal(sent.length, 0);
  await validate(container);
  assert.deepEqual(alerts(container), []);
  assert.deepEqual(sent[0]!.body.rows.map((row) => [row.externalId, row.status, row.type]), [
    ["fixture bakery 43215", "active", "person"], ["hand typed florist 43215", "active", "person"],
  ]);
  assert.equal(sent[0]!.body.source, "clients 2026");
  // Someone the agency typed in is pointed out before they are added a second time.
  assert.match(
    container.textContent,
    /You may already have Hand Typed Florist\. Importing adds another one\. If it’s the same, join the two afterwards under Details on the client’s page\.(?! Restore)/,
  );
  assert.deepEqual(bar(container), ["Close", "Download reconciliation", "Import 2 reviewed records"]);
  await pick(question(container, "Are these people")!, "business");
  assert.deepEqual(bar(container), ["Close", "Validate without importing"]);
  await validate(container);
  await click(get(container, "button", "Import 2 reviewed records"));
  for (let turn = 0; turn < 4; turn++) await settle();
  assert.match(container.textContent, /Import complete\. 2 created, 0 already present\./);
  assert.deepEqual(bar(container), ["Close", "Download reconciliation"]);
  // Again, under the name the browser gives a second copy: nobody is added twice.
  await choose(container, "clients 2026 (1).csv", ["Name,Phone,ZIP", "FIXTURE BAKERY,555-0101,43215", "Hand Typed Florist,555-0102,43215"]);
  assert.equal(from(container), "clients 2026");
  for (const [label, value] of [["Are these current", "active"], ["Are these people", "person"]] as const)
    await pick(question(container, label)!, value);
  await validate(container);
  assert.match(container.textContent, /Nothing new to import: every row is already present/);
  await unmount();
}

// A later file with IDs cannot silently discard the new one.
{
  saved.set("Old list:sam example 43215", first.data);
  const { container, unmount } = await show({ accounts: [first] });
  await choose(container, "numbered.csv", ["ID,Name,Type,Status", "991,Sam Example,Person,Active"]);
  await pick(where(container)!, "Old list");
  await validate(container);
  assert.match(container.textContent, conflictId);
  assert.ok(!bar(container).some((label) => label.startsWith("Import ")));
  await unmount();
}

// Every later list is asked where it is from, because the wrong guess can put a policy under
// another system's client. The answer finds the clients.
{
  const { container, unmount } = await show(book);
  await pick(get(container, "[aria-label='Import type']"), "policies");
  const choices = () => getAll(where(container)!, "option").map((option) => option.textContent);
  for (const name of ["policies.csv", "policies (1).csv"]) {
    await choose(container, name, policies("Fixture Bakery"));
    assert.deepEqual([choices(), !!naming(container)], [["Choose…", "Newer list", "Old list", "Another system"], false]);
    const before: number = sent.length;
    await validate(container);
    assert.deepEqual([alerts(container), sent.length], [["Say where this list is from."], before]);
    await pick(where(container)!, "Old list");
    assert.deepEqual([alerts(container), choices()], [[], ["Newer list", "Old list", "Another system"]]);
  }
  assert.ok(!question(container, "Are these"));
  await pick(where(container)!, "Newer list");
  await validate(container);
  assert.match(container.textContent, /The client with this name came from “Old list”\. If this list did too, change “Where this list is from”\./);
  await pick(where(container)!, "Old list");
  await validate(container);
  assert.deepEqual(sent.at(-1)!.body.rows.map((row) => row.accountExternalId), ["1001"]);
  assert.equal(sent.at(-1)!.body.source, "Old list");
  await unmount();
}
// A system it hasn't had a list from gets a name, which a person types: the file of a second
// system can be called what the first one's was. A name in the menu is one of those there are, and
// under it this list's policies would go to that system's clients.
{
  const office = ["Client ID,Name,Status,Type", "1001,Zed Plumbing,Client,Business"];
  const added = account({ name: "Zed Plumbing", source: "OLD list 2", externalId: "1001" });
  const { container, unmount } = await show(book, false, { ...book, accounts: [...book.accounts!, added] });
  const picked = () => [(where(container) as unknown as HTMLSelectElement).value, naming(container) && from(container)];
  const name = async (text: string) => {
    naming(container)!.focus();
    await type(text);
    await validate(container);
  };
  await choose(container, "Old list.csv", office);
  await pick(where(container)!, " ");
  assert.deepEqual(picked(), [" ", ""]);
  const before = sent.length;
  await validate(container);
  assert.deepEqual(alerts(container), ["Say where this list is from."]);
  await name("OLD list");
  assert.deepEqual(
    [alerts(container), picked(), sent.length],
    [["You already have clients from “Old list”. If this list is from there too, choose it above. If not, give this system another name."], [" ", "OLD list"], before],
  );
  await name(" 2");
  assert.deepEqual([alerts(container), picked(), sent.at(-1)!.body.source, sent.at(-1)!.body.rows.length], [[], [" ", "OLD list 2"], "OLD list 2", 1]);
  // Once its clients are in, it is one of the systems there are.
  await click(get(container, "button", "Import 1 reviewed record"));
  for (let turn = 0; turn < 4; turn++) await settle();
  assert.match(container.textContent, /Import complete\. 1 created/);
  assert.deepEqual(picked(), ["OLD list 2", undefined]);
  // The next file is asked about again.
  await choose(container, "more.csv", office);
  assert.deepEqual(picked(), ["", undefined]);
  await unmount();
}
// A second system's list. Its clients share IDs with others, so nothing is ready until it is clear
// where the list is from, and the one row that could go in waits for a choice.
{
  const { container, unmount } = await show({ accounts: [bakery] });
  const wrongly = async (name: string, lines: string[]) => {
    await choose(container, name, lines);
    await pick(where(container)!, "Old list");
    await validate(container);
  };
  const before = sent.length;
  await wrongly("other system.csv", ["Client ID,Name,Status,Type", "1001,Zed Plumbing,Client,Business", "1003,New Example,Client,Business"]);
  assert.match(container.textContent, /1 rowThe client with this ID is called Fixture Bakery here\. If this list is from another system/);
  assert.equal(getAll(container, "button").filter((each) => each.textContent.startsWith("Import 1")).length, 0);
  // No save until the user has seen the errors and explicitly left them out.
  await click(get(get(container, ".import-leave"), "input"));
  assert.ok(bar(container).includes("Import 1 reviewed record"));
  // A new mapping invalidates the review and sends nothing on its own.
  await pick(question(container, "OpenAMS field for column Client ID")!, "__ignore__");
  assert.deepEqual(bar(container), ["Close", "Validate without importing"]);
  assert.deepEqual(sent.slice(before).map((request) => request.path), ["import/validate"]);
  // A skipped name still needs attention if it could be mistaken for a saved one.
  await wrongly("two.csv", ["Name,ZIP,Email,Status,Type", "New Example,43215,,Lead,Person", "New Example,43085,not an email,Lead,Person"]);
  assert.match(
    container.textContent,
    /There is also a client called New Example\. If this row is someone else, correct it and import it before the policies, or theirs go to that client\./,
  );
  await unmount();
}
// Someone archived has to be restored before the two can be joined.
{
  const { container, unmount } = await show({ accounts: [bakery], archivedAccounts: [closed(later)] });
  await choose(container, "clients.csv", ["Name,Status,Type", "Later Example,Client,Person"]);
  await pick(where(container)!, "Old list");
  await validate(container);
  assert.match(
    container.textContent,
    /You may already have Later Example \(archived\)\. .* Details on the client’s page\. Restore an archived one from Accounts first\./,
  );
  await unmount();
}
// A list that gives only IDs, before the clients it goes with are in. Another system has the same
// ones, and none of the policies go to its clients.
{
  const { container, unmount } = await show({ accounts: [bakery] });
  await pick(get(container, "[aria-label='Import type']"), "policies");
  await choose(container, "bare.csv", ["Client ID,Policy #,LOB,Carrier,Effective,Expiration,Premium", "1001,FX-9,Property,Fixture Mutual,1/1/2026,1/1/2027,100"]);
  const before = sent.length;
  await validate(container);
  assert.deepEqual([alerts(container), sent.length], [["Say where this list is from."], before]);
  await pick(where(container)!, " ");
  naming(container)!.focus();
  await type("Newer list");
  await validate(container);
  assert.match(container.textContent, /No client from this source has this ID\. Import the client first, or correct the ID\./);
  assert.match(container.textContent, /Nothing new can be imported from this file yet\. Correct the rows above in your file, then choose it again\./);
  assert.equal(sent.length, before);
  await unmount();
}
// Corrected, the same file can be chosen again: its box is empty by then, or the browser wouldn't
// say so. Choosing none keeps the one there was.
{
  globalThis.DataTransfer = class {
    files: File[] = [];
    items = { add: (file: File) => this.files.push(file) };
  } as unknown as typeof DataTransfer;
  const { container, unmount } = await show({});
  await choose(container, "clients.csv", ["Name", "One"]);
  const input = get(container, "[type='file']");
  const box = input as unknown as HTMLInputElement;
  const chosen = () => [...box.files!].map(({ name }) => name);
  assert.deepEqual(chosen(), ["clients.csv"]);
  await click(input);
  assert.deepEqual(chosen(), []);
  await act(async () => { box.oncancel!(new Event("cancel")); });
  assert.deepEqual(chosen(), ["clients.csv"]);
  assert.equal(from(container), "clients");
  await unmount();
}
// The first list of an agency is named after its file, without the number of a second copy.
{
  const { container, unmount } = await show({});
  await choose(container, "clients (2026) (1).csv", ["Name", "One"]);
  assert.equal(from(container), "clients (2026)");
  await unmount();
}
// Clients can't be found before they are loaded, or while newer ones are on their way. The
// systems there are can be chosen meanwhile.
for (const [current, loading] of [[null, false], [book, true]] as const) {
  const { container, unmount } = await show(current, loading);
  await choose(container, "clients.csv", ["Name,Status,Type", "One,Client,Personal"]);
  if (loading) await pick(where(container)!, "Old list");
  await validate(container);
  assert.deepEqual(alerts(container), ["Your records are still loading. Try again in a moment."]);
  await unmount();
}

console.log("Ordinary client and policy lists import without IDs, and nobody is added twice.");
