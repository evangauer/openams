import assert from "node:assert/strict";
import { applicationRows, fieldText, type AmsItem } from "@openams/contracts";
import { certificateFields, templateMapping } from "../src/features/agency/certificate-model";

type Input = Parameters<typeof certificateFields>[0];
const address = { line1: "", line2: "", city: "", state: "", postalCode: "", country: "US" };
const vehicle = (id: string, name: string, vin: string) =>
  ({ id, data: { kind: "vehicle", name, address, description: "", values: { vin } } }) as unknown as AmsItem;
const items = [vehicle("one", "2022 Example Hauler", "TEST-1"), vehicle("two", "2024 Example Cargo", "TEST-2"), vehicle("three", "2025 Example Mover", "TEST-3")];
const auto = {
  number: "CA-1",
  line: "Commercial auto",
  carrier: "Evergreen Example Mutual",
  effectiveDate: "2026-12-22",
  expirationDate: "2027-12-22",
  coverages: [
    { name: "Combined single limit", limit: "$1,000,000", deductible: "", notes: "" },
    { name: "Collision", limit: "", deductible: "$1,000", notes: "", exposureIds: ["two"] },
  ],
  exposureIds: ["one", "two"],
  interests: [{ id: "lien", type: "lienholder", name: "Example Credit Union", address: { ...address, line1: "1 Sample Plaza", city: "Albany", state: "NY", postalCode: "12207" }, email: "", reference: "LN-1", exposureIds: ["two"] }],
};
const template = (fields: [key: string, extra?: object][], mapping?: string[]) =>
  ({ name: "Practice", edition: "1", fields: fields.map(([pdfKey, extra]) => ({ pdfKey, label: pdfKey, type: "text", multiline: false, ...extra })), ...(mapping && { mapping }) }) as unknown as Input["template"];
const fill = (form: Input["template"], policies: object[] = [auto], on = items) =>
  certificateFields({
    template: form,
    certificate: { holderName: "Example Credit Union", holderAddress: { ...address, line1: "1 Sample Plaza", city: "Albany", state: "NY", postalCode: "12207" }, holderEmail: "liens@example.test", description: "2024 Example Cargo\nLienholder" } as unknown as Input["certificate"],
    account: { name: "Fictional Bakery", legalName: "", address } as unknown as Input["account"],
    agency: "Fictional Agency",
    policies: policies as Input["policies"],
    items: on,
    date: "2026-12-22",
  });

// The agency's own mapping fills limits, vehicles and the lienholder.
const mapped = template(
  [["csl"], ["ded"], ["units", { multiline: true }], ["units_line"], ["payee"], ["vin"], ["signature"], ["agreed", { type: "checkbox" }], ["insured"]],
  ["auto.combined", "vehicle.2.collision", "vehicle.all", "vehicle.all", "interest.1.block", "vehicle.2.vin", "manual", "manual", "manual"],
);
const keys = mapped.mapping!;
const filled = fill(mapped);
assert.deepEqual(filled.unlisted, [], `Everything fits (${keys.join(", ")})`);
assert.equal(filled.fields.csl, "1,000,000");
assert.equal(filled.fields.ded, "1,000");
assert.match(filled.fields.units, /^2022 Example Hauler.*TEST-1\n2024 Example Cargo.*TEST-2$/);
assert.match(filled.fields.units_line, /TEST-1, 2024/, "One line where the PDF has one");
assert.equal(filled.fields.payee, "Example Credit Union, 1 Sample Plaza, Albany, NY 12207");
assert.equal(filled.fields.vin, "TEST-2");
for (const left of ["signature", "agreed", "insured"]) assert.ok(!(left in filled.fields), `${left} is left to a person, even with a name we know`);

// A form with too few places says so.
const short = template([["v1"], ["v2"]], ["vehicle.1.vin", "vehicle.2.vin"]);
const long = fill(short, [{ ...auto, exposureIds: ["one", "two", "three"] }]);
assert.deepEqual(long.unlisted, [{ many: "vehicles", places: 2, listed: 3 }]);

// Two auto policies: neither one's number or limits go in for the other.
const both = fill(template([["n"], ["csl"]], ["auto.number", "auto.combined"]), [auto, { ...auto, number: "CA-2" }]);
assert.deepEqual(both.fields, {});

// Until it is mapped, a template fills the plain names it always did, and never a limit.
const plain = template([["insured"], ["holder"], ["date"], ["policies", { multiline: true }], ["limit"], ["insured_by", { type: "checkbox" }]]);
assert.deepEqual(templateMapping(plain), ["insured.name", "cert.holderName", "cert.date", "manual", "manual", "manual"]);
assert.deepEqual(fill(plain).fields, {
  insured: "Fictional Bakery",
  holder: "Example Credit Union",
  date: "12/22/2026",
  policies: "CA-1 | Evergreen Example Mutual | 12/22/2026 to 12/22/2027",
});

// A field name a form shares with an object's own properties is not a known name.
assert.deepEqual(templateMapping(template([["constructor"]])), ["manual"]);

// The same rule fits an application's answers to one-line fields.
assert.equal(fieldText("Example Credit Union\n1 Sample Plaza\r\nAlbany, NY 12207"), "Example Credit Union, 1 Sample Plaza, Albany, NY 12207");
assert.equal(fieldText("Bakes bread.\n\nSells at retail.\n"), "Bakes bread. Sells at retail.");
assert.equal(fieldText("One\nTwo", true), "One\nTwo");
const rows = applicationRows(
  { fields: [{ key: "lien", page: 1 }, { key: "box", page: 1, multiline: true }], approval: { mapping: [{ source: "interest.1.block" }, { source: "interest.1.block" }] } } as never,
  { "interest.1.block": "Example Credit Union\nAlbany, NY" },
  {},
);
assert.deepEqual(rows.map(({ value, problem }) => [value, problem]), [["Example Credit Union, Albany, NY", ""], ["Example Credit Union\nAlbany, NY", ""]]);
console.log("Certificate fields: the policy fills what the agency mapped, and a person the rest.");
