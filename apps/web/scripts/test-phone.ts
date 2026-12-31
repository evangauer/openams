// Numbers to tap: what is dialed for the ways people type one, and whose number it is.
// Fictional names and numbers.
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AmsAccountSchema, AmsContactSchema, type AmsRecord } from "@openams/contracts";
import { PhoneLink, clientNumber, dial } from "../src/features/agency/phone";

const numbers: [string, string | undefined][] = [
  ["(555) 555-0164", "tel:5555550164"],
  ["(202) 555\u20110123", "tel:2025550123"],
  ["+1 555.555.0164", "tel:+15555550164"],
  ["555-0164", "tel:5550164"],
  // An extension follows after a pause.
  ["555-555-0164 x12", "tel:5555550164,12"],
  ["555-555-0164, ext. 12", "tel:5555550164,12"],
  ["(555) 555-0164 Extension 12", "tel:5555550164,12"],
  ["555-555-0164 #12", "tel:5555550164,12"],
  ["202-555-0123 ext. #24", "tel:2025550123,24"],
  ["202-555-0123;ext=24", "tel:2025550123,24"],
  ["2025550123,24", "tel:2025550123,24"],
  // The first number, whatever else is written there.
  ["2025550123,5550199", "tel:2025550123"],
  ["2025550123,555-0199", "tel:2025550123"],
  ["2025550123,24/7", "tel:2025550123"],
  ["Office 555-555-0164 / 555-555-0199", "tel:5555550164"],
  ["555-555-0164 (cell)", "tel:5555550164"],
  ["555-555-0164 555-555-0199", "tel:5555550164"],
  ["555-0164\n555-0199", "tel:5550164"],
  ["call after 5 555-555-0164", "tel:5555550164"],
  ["555/555-0164 (x12)", "tel:5555550164,12"],
  ["(202)/555-0123", "tel:2025550123"],
  ["202-555-0123 (9-5)", "tel:2025550123"],
  ["202-555-0123 - 24/7", "tel:2025550123"],
  ["+44 20 7946 0018 (9-5)", "tel:+442079460018"],
  ["1-555-555-0164", "tel:15555550164"],
  ["15555550164x12", "tel:15555550164,12"],
  // Another country's numbers, by their code or as they are written there.
  ["+44 (0)20 7946 0018", "tel:+442079460018"],
  ["+49 30 1234567", "tel:+49301234567"],
  ["+49 (30) 1234567", "tel:+49301234567"],
  ["+44 20 79 46 00 18", "tel:+442079460018"],
  ["+44 20 79 46 00 18 24/7", undefined],
  ["+44 20 7946 0018 9-5", undefined],
  ["+44 20 7946 0018 24/7", undefined],
  ["020 7946 0018", "tel:02079460018"],
  ["020 7946 0018 x123", "tel:02079460018,123"],
  ["Office (202) 555-0123, mobile +44 7700 900123", "tel:2025550123"],
  ["Office +1 202-555-0100 / +44 20 7946 0018", "tel:+12025550100"],
  ["+44 20 7946 0018 - 8am to 5pm", "tel:+442079460018"],
  ["+44 20 7946 0018 - 08:00 to 17:00", "tel:+442079460018"],
  ["+44 20 7946 0018 - 8:00am to 5pm", "tel:+442079460018"],
  ["+44 20 7946 0018 202-555-0123", undefined],
  ["+44 20 7946 0018 / 202-555-0123", "tel:+442079460018"],
  ["+44 20 7946 0018 ext 24", "tel:+442079460018,24"],
  ["+44 (0)20 7946 0018 (weekdays)", "tel:+442079460018"],
  ["+1 202 555 012", undefined],
  ["+44 20 7946 0018-12345", undefined],
  ["555-0164 12", "tel:5550164"],
  // A part of one would reach somebody else.
  ["555-555-ROOF", undefined],
  ["1-800-555-ROOF", undefined],
  ["555-555-01", undefined],
  ["202-555-0123-99", undefined],
  ["0164", undefined],
  ["Ask for Dana", undefined],
  ["", undefined],
];
for (const [typed, dialed] of numbers) assert.equal(dial(typed), dialed, typed);

const link = (number: string) => renderToStaticMarkup(createElement(PhoneLink, { number }));
assert.equal(link("555-555-0164 x12"), '<a href="tel:5555550164,12">555-555-0164 x12</a>');
assert.equal(link("Ask for Dana"), "Ask for Dana");
assert.equal(link("202-555-0123-99"), "202-555-0123-99");

let made = 0;
const record = (kind: string, data: unknown, more: object = {}) =>
  ({ kind, id: `${kind}-${++made}`, archivedAt: null, data, ...more }) as unknown as AmsRecord;
const account = (phone: string, more: object = {}) =>
  record("accounts", { ...AmsAccountSchema.parse({ name: "Fixture Bakery", status: "active", phone }), ...more }) as AmsRecord<"accounts">;
const contact = (of: AmsRecord, name: string, data: object, more: object = {}) =>
  record("contacts", AmsContactSchema.parse({ accountId: of.id, name, ...data }), more);

// The client's own number, or else the main contact's, or else the first with one.
const own = account("555-555-0100"), bakery = account(""), joined = account("", { consolidation: { targetId: bakery.id } });
const book = (...contacts: AmsRecord[]) => ({ accounts: [own, bakery, joined], contacts });
// Do not read the contact list when the client's number is already known.
assert.deepEqual(clientNumber({
  get contacts(): never { throw new Error("Unnecessary contacts lookup"); },
}, own), { name: "Fixture Bakery", number: "555-555-0100" });

const alex = contact(bakery, "Alex", { phone: "555-555-0101" });
const dana = contact(bakery, "Dana", { mobile: "555-555-0102", primary: true });
assert.deepEqual(clientNumber(book(contact(own, "Riley", { phone: "555-555-0103", primary: true })), own), { name: "Fixture Bakery", number: "555-555-0100" });
assert.deepEqual(clientNumber(book(alex, dana), bakery), { name: "Dana", number: "555-555-0102" });
assert.deepEqual(clientNumber(book(contact(bakery, "Sam", { phone: "ask Alex", primary: true }), alex), bakery), { name: "Alex", number: "555-555-0101" });
assert.equal(clientNumber(book(
  contact(own, "Riley", { phone: "555-555-0103" }),
  contact(bakery, "Gone", { phone: "555-555-0104" }, { archivedAt: "2026-01-01T00:00:00.000Z" }),
), bakery), undefined);
// Someone at an account that was joined into this one is at this one.
assert.deepEqual(clientNumber(book(contact(joined, "Jo", { phone: "555-555-0105" })), bakery), { name: "Jo", number: "555-555-0105" });

console.log("Numbers dial as typed, extensions included, and a client without one gets the main contact's.");
