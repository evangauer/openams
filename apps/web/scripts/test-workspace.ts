// The workspace as a person uses it: what My day opens on, what is late, what Back does, what
// a list remembers, and what a save says. Fictional records, and an API that lives here.
import assert from "node:assert/strict";
import {
  choose, click, dom, DomEvent, enterAddress, get, getAll, goBack, goForward, jumpBack, mount, press, question, reply, settle,
  type, type DomElement,
} from "./dom";
import "./screens";
import { act, createElement, useState } from "react";
import {
  AmsAccountSchema, AmsCarrierSchema, AmsClaimSchema, AmsContactSchema, AmsDocumentSchema, AmsOpportunitySchema,
  AmsPolicySchema, AmsRenewalSchema, AmsTaskSchema, type AmsCommand, type AmsRecord,
} from "@openams/contracts";
import type { AgencySession, Book } from "../src/features/agency/model";

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const day = (offset: number) => new Date(Date.parse(today) + offset * 86_400_000).toISOString().slice(0, 10);
let made = 0;
const record = (kind: string, data: unknown) => ({
  kind, id: `${kind}-${++made}`, version: "v1", revision: 1, archivedAt: null,
  createdAt: `${day(-30)}T15:00:00.000Z`, updatedAt: `${day(-30)}T15:00:00.000Z`, createdBy: "me", data,
}) as unknown as AmsRecord;

const bakery = record("accounts", AmsAccountSchema.parse({ name: "Fixture Bakery", status: "active" }));
const garage = record("accounts", AmsAccountSchema.parse({ name: "Example Garage", status: "active" }));
const policy = record("policies", AmsPolicySchema.parse({
  accountId: bakery.id, number: "FX-100", line: "Property", carrier: "Fixture Mutual", status: "active",
  effectiveDate: day(-100), expirationDate: day(265), premiumCents: 100_000,
}));
const task = (title: string, dueDate: string, more: object = {}) =>
  record("tasks", AmsTaskSchema.parse({ accountId: bakery.id, title, dueDate, ownerId: "me", ...more }));
const claim = (description: string, followUpDate: string | null, more: object = {}) =>
  record("claims", AmsClaimSchema.parse({
    accountId: bakery.id, policyId: policy.id, dateOfLoss: day(-40), reportedDate: day(-39),
    description, followUpDate, ownerId: "me", status: "open", ...more,
  }));
const deal = record("opportunities", AmsOpportunitySchema.parse({
  accountId: bakery.id, producerId: "me", title: "New oven", targetYear: 2027, line: "Equipment", stage: "submitted",
  markets: [{
    id: "west", carrier: "Fixture West", status: "submitted", submittedOn: day(-20),
    tracking: { activityId: "event_west", followUpOn: day(-1), lastContactOn: day(-20) },
  }],
}));
const van = record("opportunities", AmsOpportunitySchema.parse({
  accountId: garage.id, producerId: "other", title: "New van", targetYear: 2028, line: "Auto", stage: "quoted",
  markets: ["North", "South"].map((name) => ({ id: name, carrier: `Example ${name}`, status: "quoted", submittedOn: day(-20), premiumCents: 90_000 })),
}));
const carrier = (name: string) => record("carriers", AmsCarrierSchema.parse({ name }));
const photo = record("documents", AmsDocumentSchema.parse({
  accountId: bakery.id, name: "Oven photo.jpg", mediaType: "image/jpeg", bytes: 9, sha256: "a".repeat(64), storageKey: "photo",
}));
const records = [
  bakery, garage, policy, deal, van, photo, carrier("Fixture Mutual"), carrier("Example Specialty"),
  record("contacts", AmsContactSchema.parse({ accountId: bakery.id, name: "Dana Example", phone: "555-555-0164 x12", primary: true })),
  task("Ask about the oven", day(-3)),
  task("Send the photos", day(0), { documentIds: [photo.id] }),
  task("Order the report", day(-9), { status: "done" }),
  task("Call the garage", day(-2), { accountId: garage.id, ownerId: "other" }),
  task("Renew the permit", day(-1), { ownerId: null }),
  claim("Water in the store room", day(-5), { claimNumber: "FX-123" }),
  claim("Cracked window", null),
  claim("Dented van", day(-20), { status: "closed" }),
];
const session = {
  workspaceName: "Fixture Agency", timeZone: "America/New_York", calendarConfigured: true,
  actor: { userId: "me", tenantId: "agency", role: "admin", name: "Riley Fixture" },
  members: [
    { id: "me", name: "Riley Fixture", role: "admin", active: true },
    { id: "other", name: "Jordan Example", role: "member", active: true },
  ],
  readableKinds: ["accounts", "contacts", "policies", "tasks", "claims", "documents", "renewals", "renewalsheets", "opportunities", "carriers"],
  writableKinds: ["accounts", "policies", "tasks", "claims", "renewalsheets", "opportunities"],
} as unknown as AgencySession;

const answer = (path: string, body?: AmsCommand): unknown => {
  if (path === "session") return session;
  if (body) {
    const index = records.findIndex(({ id }) => id === body.recordId);
    const before = records[index]!;
    return { records: [records[index] = { ...before, revision: before.revision + 1, version: `v${before.revision + 1}`, data: { ...before.data, ...body.data } } as AmsRecord] };
  }
  const kind = path.match(/^records\/(\w+)\?/)?.[1];
  return { items: records.filter((row) => row.kind === kind && !path.includes("includeArchived=only")), nextCursor: null };
};
/** Whether a colleague has changed the record that is saved next, and what a save waits for. */
let changed = false, held: Promise<void> | undefined;
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (!init?.body) return Response.json(answer(url.replace("/api/agency/", "")));
  await held;
  return changed
    ? Response.json({ error: "stale_record" }, { status: 409 })
    : Response.json(answer(url.replace("/api/agency/", ""), JSON.parse(String(init.body))));
}) as typeof fetch;
// "Saved" stays for five seconds. Here they pass sooner.
const { setTimeout: later } = globalThis;
globalThis.setTimeout = ((run: () => void, wait?: number, ...rest: []) =>
  later(run, wait === 5000 ? 40 : wait, ...rest)) as typeof setTimeout;

const { AgencyWorkspace } = await import("../src/features/agency/workspace");
const { container, unmount } = await mount(createElement(AgencyWorkspace, { local: true }));
for (let turn = 0; turn < 5; turn++) await settle();

const starting = (selector: string, text: string, within: DomElement = container) => {
  const found = getAll(within, selector).find((element) => element.textContent.startsWith(text));
  assert.ok(found, `No ${selector} starting with ${text} in: ${within.textContent}`);
  return found;
};
/** Opens a page from the menu. The less used ones are under Tools. */
const menu = async (label: string) => {
  const side = get(container, ".agency-sidebar");
  if (getAll(side, "button").some((button) => button.textContent.startsWith(label))) await click(starting("button", label, side));
  else {
    await click(starting("button", "Tools", side));
    // On a wide screen the list floats beside the menu.
    await click(starting(".brand-tools-item", label, dom.body));
  }
  await settle();
};
const typed = (field: DomElement) => (field as unknown as HTMLInputElement).value;
type Typed = { enter: (value: string) => void };
const titles = () => getAll(container, ".agency-record-link").map((row) => row.querySelector("strong")!.textContent);
const open = (title: string) => click(getAll(container, ".agency-record-link").find((row) => row.querySelector("strong")!.textContent === title)!);
const windows = () => getAll(container, "[role='dialog']").map((window) => window.querySelector("h2")!.textContent);
const late = (within: DomElement = container) => getAll(within, ".agency-overdue").map((date) => date.textContent);
const main = get(container, "main");
const message = () => getAll(container, ".agency-save-message").map((note) => note.textContent);

// My day opens on your own work, claims included, and remembers the choice of another tab.
const work = () => getAll(container, ".portal-row-title").map((row) => row.textContent);
assert.ok(work().some((row) => row.includes("Water in the store room")), work().join());
assert.ok(!work().some((row) => row.includes("Call the garage")));
// Late work that nobody has is on nobody's own list, so it is said there.
const more = () => getAll(container, ".portal-more").map((line) => line.textContent);
assert.deepEqual(more(), ["Show 1 overdue item nobody is assigned to"]);
// Its search says when the match is in a colleague's work, and one press shows it.
const find = async (text: string) => {
  const box = get(container, "[aria-label='Search your work']");
  await click(box);
  while (typed(box)) await press("Backspace");
  await type(text);
};
await find("the");
assert.deepEqual([work().length, more()], [3, ["Show 2 more matches in All"]]);
await find("garage");
assert.deepEqual([work(), more()], [[], ["Show 1 match in All"]]);
assert.match(get(container, ".portal-rows-empty").textContent, /^No match under “Assigned to you”/);
await click(get(get(container, ".portal-more"), "button"));
assert.deepEqual([work(), more()], [["Call the garage"], []]);
await find("nobody");
assert.match(get(container, ".portal-rows-empty").textContent, /^No matching work/);
await find("");
assert.ok(work().some((row) => row.includes("Call the garage")));
await menu("Tasks");
await menu("My day");
assert.ok(work().some((row) => row.includes("Call the garage")));

// Late work is red wherever it is listed, and finished work never is.
await menu("Opportunities");
assert.deepEqual(late(), ["1 day overdue"]);
assert.match(starting("button", "New oven").textContent, /Fixture West follow-up · 1 day overdue$/);
await menu("My day");
await menu("Tasks");
assert.deepEqual(late().sort(), ["1 day overdue", "2 days overdue", "3 days overdue"]);
await menu("Claims");
assert.deepEqual(late(), ["5 days overdue"]);
assert.ok(getAll(container, "td").some((cell) => cell.textContent.startsWith("No date")));
await open("Water in the store room");
assert.deepEqual(late(get(container, "[role='dialog']")), ["5 days overdue"]);

// Back closes the window and stays. The next one leaves the page.
await goBack();
assert.deepEqual([windows(), location.hash], [[], "#claims"]);
await goBack();
assert.equal(location.hash, "#tasks");

// A window belongs to its page: it is gone after a jump further back.
await open("Ask about the oven");
assert.equal(windows().length, 1);
await jumpBack(2);
assert.deepEqual([windows(), location.hash], [[], "#home"]);
// So it is when another address is typed over it.
await menu("Tasks");
await open("Ask about the oven");
await enterAddress("#claims");
assert.deepEqual([windows(), location.hash], [[], "#claims"]);
await menu("My day");
await menu("Tasks");
// Chosen again, the page you are on is not one more to go back through. It still closes a
// phone's menu.
await menu("Tasks");
const phoneMenu = get(container, ".portal-menu-button");
const menuOpen = () => phoneMenu.getAttribute("aria-expanded");
await click(phoneMenu);
assert.equal(menuOpen(), "true");
await menu("Tasks");
assert.equal(menuOpen(), "false");

// Closed with its button, the keyboard is back on the row and one Back leaves the page.
await open("Ask about the oven");
const row = dom.activeElement;
assert.equal(row.getAttribute("role"), "dialog");
await click(get(container, "[aria-label='Close']"));
await settle();
assert.match(dom.activeElement.textContent, /^Ask about the oven/);
await goBack();
assert.equal(location.hash, "#home");
// One that opened without a press has no step to go back from, and is gone with its page too.
await act(async () => starting(".portal-row-title", "Water in the store room").click());
assert.equal(windows().length, 1);
await goBack();
assert.deepEqual([windows(), location.hash], [[], "#claims"]);
// A file goes back to the task it was opened from. Forward closes them both.
await menu("Tasks");
const openPhoto = async () => {
  await open("Send the photos");
  await click(get(container, "button", "Oven photo.jpg"));
  assert.deepEqual(windows(), ["Oven photo.jpg"]);
};
await openPhoto();
await goBack();
assert.deepEqual(windows(), ["Send the photos"]);
await click(get(container, "[aria-label='Close']"));
await menu("Claims");
await goBack();
assert.deepEqual([windows(), location.hash], [[], "#tasks"]);
await openPhoto();
await goForward();
assert.deepEqual([windows(), location.hash], [[], "#claims"]);

// A window says who it is about: one tap calls them, another opens their page, which has
// the same number to call. Back is then the list.
await menu("Tasks");
await open("Ask about the oven");
const about = get(get(container, "[role='dialog']"), ".client-line");
assert.equal(about.textContent, "Fixture Bakery555-555-0164 x12 · Dana Example");
assert.equal(get(about, "a").getAttribute("href"), "tel:5555550164,12");
await click(get(about, "button"));
await settle();
assert.deepEqual([windows(), location.hash], [[], `#accounts/${bakery.id}`]);
const call = get(get(container, ".account-heading-actions"), "a");
assert.equal(call.textContent, "Call Dana Example");
assert.deepEqual([call.getAttribute("aria-label"), call.getAttribute("href")], ["Call Dana Example, 555-555-0164 x12", "tel:5555550164,12"]);
await goBack();
assert.deepEqual([windows(), location.hash], [[], "#tasks"]);
await menu("Claims");
await open("Water in the store room");
assert.equal(get(get(container, "[role='dialog']"), ".client-line").textContent, about.textContent);
await goBack();
await menu("My day");

// A menu closes the same way.
const tools = () => getAll(dom.body, ".brand-tools-panel").length;
await click(starting("button", "Tools", get(container, ".agency-sidebar")));
assert.equal(tools(), 1);
await goBack();
assert.deepEqual([tools(), location.hash], [0, "#home"]);
await menu("Accounts");
await open("Fixture Bakery");
await settle();
const choices = () => getAll(container, "[role='menuitem']").map((item) => item.textContent);
await click(get(container, "button", "Add"));
assert.ok(choices().includes("Claim"), choices().join());
await goBack();
assert.deepEqual([choices(), location.hash], [[], `#accounts/${bakery.id}`]);
// What it opens takes its place.
await click(get(container, "button", "Add"));
await click(get(container, "[role='menuitem']", "Claim"));
assert.deepEqual([choices(), windows()], [[], ["New claim"]]);
await goBack();
assert.deepEqual([windows(), location.hash], [[], `#accounts/${bakery.id}`]);

// Typed text is asked about before Back throws it away, however often it is pressed. The window
// under it stays.
await menu("Tasks");
await open("Ask about the oven");
await click(get(container, "button", "Edit record"));
assert.equal(windows().length, 2);
const field = getAll(container, "[role='dialog']").at(-1)!.querySelectorAll("input").find((input) => typed(input) === "Ask about the oven")!;
await click(field);
await type(" again");
for (let press = 0; press < 2; press++) {
  await goBack();
  assert.deepEqual([question(), windows().length], ["Discard what you typed?", 2]);
}
await reply("Keep editing");
assert.deepEqual([question(), windows().length, typed(field)], [null, 2, "Ask about the oven again"]);
await goBack();
await reply("Discard");
assert.deepEqual([question(), windows().length, location.hash], [null, 1, "#tasks"]);

// A save says so, where a screen reader hears it, and the message goes by itself.
const region = getAll(container, "[role='status']").find((element) => element.getAttribute("aria-live") === "polite" && main.contains(element))!;
assert.equal(region.textContent, "");
await click(get(container, "button", "Complete task"));
await click(get(getAll(container, "[role='dialog']").at(-1)!, "button", "Complete task"));
for (let turn = 0; turn < 3; turn++) await settle();
assert.deepEqual(message(), ["Saved"]);
assert.ok(region.textContent.includes("Saved"));
await settle(80);
assert.deepEqual(message(), []);
while (windows().length) await goBack();
assert.equal(location.hash, "#tasks");
// The next press takes it away sooner, so it never stands beside what that press did.
await open("Send the photos");
await click(get(container, "button", "Complete task"));
await click(get(getAll(container, "[role='dialog']").at(-1)!, "button", "Complete task"));
for (let turn = 0; turn < 3; turn++) await settle();
assert.deepEqual(message(), ["Saved"]);
await press("Tab");
assert.deepEqual(message(), []);
while (windows().length) await goBack();

// A search belongs to its page. It is kept for Back, and gone when the page is opened again.
const search = (name: string) => get(container, `[aria-label="Search ${name}"]`);
await click(search("tasks"));
await type("garage");
assert.deepEqual(titles(), ["Call the garage"]);
await click(getAll(container, ".agency-text-link")[0]!);
await settle();
assert.equal(location.hash, `#accounts/${garage.id}`);
await goBack();
assert.deepEqual([typed(search("tasks")), titles()], ["garage", ["Call the garage"]]);
await menu("Claims");
assert.deepEqual([typed(search("claims")), titles().length], ["", 3]);
await menu("Tasks");
assert.deepEqual([typed(search("tasks")), titles().length], ["", 5]);

// A page is there at once on Back. The browser scrolls it then, and says hashchange later.
history.replaceState(history.state, "", "#claims");
await act(async () => { dispatchEvent(new DomEvent("popstate", { bubbles: false, state: history.state }) as unknown as Event); });
assert.equal(titles().length, 3);

// Accounts and Renewals have searches of their own, which do the same.
for (const [page, box, text] of [["Accounts", "accounts", "bakery"], ["Renewals", "expirations", "mutual"]] as const) {
  await menu(page);
  await click(search(box));
  await type(text);
  // On the way back from one that was opened in it, by Back or by the menu, it is still there.
  for (const back of [goBack, () => menu(page)]) {
    await click(page === "Accounts" ? getAll(container, ".agency-record-link")[0]! : get(get(container, "tbody"), "a"));
    await settle();
    assert.notEqual(location.hash, `#${page.toLowerCase()}`);
    await back();
    assert.deepEqual([location.hash, typed(search(box))], [`#${page.toLowerCase()}`, text]);
  }
  await menu("Tasks");
  await menu(page);
  assert.equal(typed(search(box)), "");
}

// When a search hides everything, the page says that and offers the way out.
await menu("Tasks");
await click(search("tasks"));
await type("nothing like it");
assert.match(main.textContent, /No matching tasks/);
await click(get(main, "button", "Show all"));
assert.deepEqual([typed(search("tasks")), titles().length], ["", 5]);

// A number is found however it is typed: a client by a contact's phone, work by its policy.
await menu("Accounts");
await click(search("accounts"));
await type("555.555.0164");
assert.deepEqual(titles(), ["Fixture Bakery"]);
// So is it before someone who calls is added a second time.
await click(get(main, "button", "New account"));
const lookup = () => get(get(container, "[role='dialog']"), "[aria-label='Search accounts']");
await click(lookup());
for (const [text, match] of [["+1 555 555 0164", "Contact: Dana Example"], ["example dana", "Contact: Dana Example"], ["Báker", ""], ["555-0165", null]] as const) {
  while (typed(lookup())) await press("Backspace");
  await type(text);
  const found = getAll(container, "[role='option']").map((option) => option.textContent);
  if (match === null) assert.match(found.join(), /^New account for “555-0165”Nothing in your book matches/);
  else assert.ok(found[0]!.includes("Fixture Bakery") && found[0]!.includes(match) && found.length === 2, found.join());
}
await click(get(container, "[aria-label='Close']"));
await menu("Claims");
await click(search("claims"));
await type("fx100");
assert.equal(titles().length, 3);
// A search by carrier number should show which claim matched, alongside the loss.
while (typed(search("claims"))) await press("Backspace");
await type("fx123");
assert.deepEqual(titles(), ["Water in the store room"]);
assert.equal(get(get(container, ".agency-record-link"), "small").textContent, "Claim FX-123");
await menu("My day");
await click(search("your work"));
await type("fx100");
assert.deepEqual(work(), ["Water in the store room", "Cracked window"]);
await menu("Tasks");

// A window with an address of its own closes to the page it was opened on, by Back or by its
// button, and the next Back leaves that page.
const shut = async () => { await click(get(container, "[aria-label='Close']")); await settle(5); };
await menu("Claims");
await menu("My day");
for (const leave of [goBack, shut]) {
  await click(starting("button", "Fixture West · Fixture Bakery"));
  await settle();
  assert.deepEqual([windows(), location.hash], [["Fixture West"], `#opportunities/${deal.id}/west`]);
  await leave();
  assert.deepEqual([windows(), location.hash], [[], "#home"]);
}
await goBack();
assert.equal(location.hash, "#claims");
// A window with its own URL follows the chosen destination past its opener.
await menu("My day");
await click(starting("button", "Fixture West · Fixture Bakery"));
await settle();
await choose(get(container, "form").querySelector("select")!, "schedule");
await act(async () => (get(container, "[name='followUpOn']") as unknown as Typed).enter(day(3)));
await jumpBack(3);
assert.equal(question(), "Discard the details entered for this activity?");
await reply("Discard");
await settle(5);
assert.deepEqual([windows(), location.hash], [[], "#claims"]);
// A history destination chosen while editing stays pending through the discard question.
await menu("Opportunities");
await click(starting("button", "New oven"));
await click(get(container, "[name='title']"));
await type(" draft");
await jumpBack(2);
assert.deepEqual([question(), location.hash], ["Discard unsaved opportunity changes?", "#opportunities"]);
await reply("Discard");
await settle(5);
assert.deepEqual([windows(), location.hash], [[], "#claims"]);
// One opened inside another goes back to that one first.
await menu("Opportunities");
await click(search("opportunities"));
await type("oven");
await click(starting("button", "New oven"));
assert.deepEqual(windows(), ["New oven"]);
await click(get(container, "button", "Market activity"));
assert.deepEqual(windows(), ["Fixture West"]);
// What was wrong with one entry isn't said about the next. Nothing leaves while it saves.
const wrong = () => getAll(container, ".op-error").map((line) => line.textContent);
const refused = async (button: string) => {
  let arrive = () => {};
  held = new Promise((done) => { arrive = done; });
  changed = true;
  const before = windows();
  await click(get(container, "button", button));
  await goBack();
  assert.deepEqual([question(), windows()], [null, before]);
  arrive();
  await settle();
  changed = false;
  held = undefined;
  assert.deepEqual(wrong(), ["This record changed. Refresh agency records, review it, and try again."]);
};
const activity = get(container, "form").querySelector("select")!;
await choose(activity, "schedule");
await act(async () => (get(container, "[name='followUpOn']") as unknown as Typed).enter(day(3)));
await refused("Save date");
await choose(activity, "follow_up");
assert.deepEqual([question(), typed(activity)], ["Discard the details entered for this activity?", "schedule"]);
await reply("Discard");
assert.deepEqual([typed(activity), wrong()], ["follow_up", []]);
await goBack();
assert.deepEqual(windows(), ["New oven"]);
// So does an outcome that is being recorded, which asks about what was typed.
await click(get(container, "button", "Record outcome"));
assert.deepEqual(windows(), ["Record outcome"]);
await goBack();
assert.deepEqual(windows(), ["New oven"]);
await click(get(container, "button", "Record outcome"));
await click(get(container, "[name='reason']"));
await type("Too");
await goBack();
assert.deepEqual([question(), windows()], ["Discard unsaved opportunity changes?", ["Record outcome"]]);
await reply("Keep editing");
for (const [name, value] of [["stage", "lost"], ["lossReason", "price"], ["mode", "do_not_contact"]] as const)
  await choose(get(container, `[name='${name}']`), value);
await refused("Save outcome");
await click(get(container, "button", "Back"));
await reply("Discard");
assert.deepEqual([windows(), wrong()], [["New oven"], []]);
// What it links to opens in its place, and Back is then the list as it was.
await click(get(container, "button", "Open account"));
await settle();
assert.deepEqual([windows(), location.hash], [[], `#accounts/${bakery.id}`]);
await goBack();
assert.deepEqual([windows(), location.hash, typed(search("opportunities"))], [[], "#opportunities", "oven"]);
// A sale that was thrown away starts fresh the next time. Forward closes both it and the window.
await click(starting("button", "New oven"));
const policyNumber = () => getAll(container, "label").find((label) => label.textContent.startsWith("Policy number"))!.querySelector("input")!;
for (const leave of [goBack, () => click(get(container, "button", "Back"))]) {
  await click(get(container, "button", "Record sale"));
  assert.deepEqual([windows(), typed(policyNumber())], [["Record sale"], ""]);
  await click(policyNumber());
  await type("FIX-9");
  await leave();
  assert.deepEqual([question(), windows()], ["Discard unsaved opportunity changes?", ["Record sale"]]);
  await reply("Discard");
  assert.deepEqual([question(), windows()], [null, ["New oven"]]);
}
// So is one with only its length chosen, which is a press and not a field.
await click(get(container, "button", "Record sale"));
await click(get(container, "button", "6 months"));
await goForward();
assert.deepEqual([question(), windows(), location.hash], ["Discard unsaved opportunity changes?", ["Record sale"], "#opportunities"]);
await reply("Discard");
await settle(5);
assert.deepEqual([windows(), location.hash], [[], `#accounts/${bakery.id}`]);
await goBack();
await click(starting("button", "New oven"));
await click(get(container, "button", "Record sale"));
await goForward();
assert.deepEqual([windows(), location.hash], [[], `#accounts/${bakery.id}`]);
await goBack();
assert.deepEqual([windows(), location.hash, typed(search("opportunities"))], [[], "#opportunities", "oven"]);
// The list is also as it was after a change to one of them.
await click(starting("button", "New oven"));
await click(get(container, "[name='title']"));
await type(" again");
await click(get(container, "button", "Save changes"));
for (let turn = 0; turn < 3; turn++) await settle();
assert.deepEqual([windows(), typed(search("opportunities"))], [[], "oven"]);
starting("button", "New oven again");
// The year it shows is still there when its last opportunity moves to another.
const year = () => get(container, "[aria-label='Filter by target year']");
await choose(year(), "2027");
await click(starting("button", "New oven again"));
await act(async () => (get(container, "[name='targetYear']") as unknown as Typed).enter("2028"));
await click(get(container, "button", "Save changes"));
for (let turn = 0; turn < 3; turn++) await settle();
assert.deepEqual([windows(), typed(year()), getAll(container, ".op-row").length], [[], "2027", 0]);
await choose(year(), "");
starting("button", "New oven again");
// The quote chosen for a sale that was thrown away isn't the client's choice the next time.
await click(search("opportunities"));
while (typed(search("opportunities"))) await press("Backspace");
await click(starting("button", "New van"));
await click(get(container, "button", "Record sale"));
const quotes = () => getAll(container, "[name='quote']");
const taken = () => quotes().map((quote) => (quote as unknown as HTMLInputElement).checked);
assert.deepEqual(taken(), [false, false, false]);
await click(quotes()[1]!);
assert.deepEqual(taken(), [false, true, false]);
await goBack();
await reply("Discard");
await click(get(container, "button", "Record sale"));
assert.deepEqual([windows(), taken()], [["Record sale"], [false, false, false]]);
while (windows().length) await goBack();

// The carrier directory stays as it is behind its windows, and after them.
await menu("Carriers & markets");
await click(search("carriers and markets"));
await type("special");
for (const leave of [goBack, shut]) {
  await click(starting("button", "Example Specialty"));
  await settle();
  assert.equal(windows().length, 1);
  assert.equal(typed(search("carriers and markets")), "special");
  await leave();
  assert.deepEqual([windows(), location.hash, typed(search("carriers and markets"))], [[], "#carriers", "special"]);
}
await goBack();
assert.equal(location.hash, "#opportunities");
await menu("Carriers & markets");
assert.equal(typed(search("carriers and markets")), "");

// So does My day, for a trip to the client of what was found.
await menu("My day");
await find("permit");
await click(starting(".portal-row-title", "Renew the permit"));
await click(get(get(container, ".client-line"), "button"));
await settle();
assert.deepEqual([windows(), location.hash], [[], `#accounts/${bakery.id}`]);
await goBack();
assert.deepEqual([location.hash, work()], ["#home", ["Renew the permit"]]);
await menu("Tasks");
await menu("My day");
assert.ok(work().length > 1);
await menu("Tasks");

// A renewal sheet with something unsaved asks before the page is left, by the menu or by Back.
// Whatever they were going to do goes on once they say to discard it.
const sheet = `#renewals/sheet/${bakery.id}/${day(265)}`;
await enterAddress(sheet);
await settle();
const note = () => getAll(main, "label").find((label) => label.textContent.startsWith("Commission split"))!.querySelector("input")!;
for (const [leave, next] of [
  [() => menu("Accounts"), "#accounts"],
  [goBack, "#tasks"],
  [goForward, "#home"],
] as const) {
  await menu("Tasks");
  await enterAddress(sheet);
  await enterAddress("#home");
  await goBack();
  await settle();
  await click(note());
  await type("half");
  for (const answer of ["Keep editing", "Discard"]) {
    await leave();
    assert.deepEqual([question(), location.hash, typed(note())], ["Discard unsaved changes?", sheet, "half"]);
    await reply(answer);
    await settle(5);
  }
  assert.deepEqual([question(), location.hash], [null, next]);
}
await menu("Tasks");

// The import opens on the clients there are now. A colleague has brought some in since this page
// was opened, so their system can be chosen for the next list. The page stays up behind it.
records.push(
  ...Array.from({ length: 9 }, (_, i) => task(`Inspection ${i}`, day(-18))),
  task("Inspection for a colleague", day(-1), { ownerId: "other" }),
  record("accounts", AmsAccountSchema.parse({ name: "Zed Fixture", status: "active", source: "Old system", externalId: "7" })),
  record("renewals", AmsRenewalSchema.parse({
    accountId: bakery.id, title: "Next term", policyIds: [policy.id], expirationDate: day(265), ownerId: "other",
    stage: "collecting", nextAction: "Ask for the drivers", followUpDate: day(-4),
  })),
);
await click(get(container, ".agency-person"));
await settle();
const importing = get(container, "button", "Import agency records");
// The previous book is still on screen. Neither a failed nor an unfinished read can be used.
const fetchRecords = globalThis.fetch;
for (const failed of ["session", "records/accounts?"]) {
  globalThis.fetch = (async (url: string, init?: RequestInit) =>
    url.startsWith("/api/agency/" + failed)
      ? Response.json({ message: "Could not refresh " + failed }, { status: 500 })
      : fetchRecords(url, init)) as typeof fetch;
  await click(importing);
  await settle();
  assert.deepEqual(windows(), []);
  assert.ok(get(container, ".agency-alert").textContent.includes("Could not refresh " + failed));
}
const sessionRead = Promise.withResolvers<void>();
const clientsRead = Promise.withResolvers<void>();
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (url === "/api/agency/session") await sessionRead.promise;
  if (url.startsWith("/api/agency/records/accounts?")) await clientsRead.promise;
  return fetchRecords(url, init);
}) as typeof fetch;
await click(importing);
await settle();
assert.deepEqual(windows(), []);
sessionRead.resolve();
await settle();
assert.deepEqual(windows(), []);
clientsRead.resolve();
globalThis.fetch = fetchRecords;
for (let turn = 0; turn < 6; turn++) await settle();
assert.deepEqual(windows(), ["Bring your book with you."]);
assert.deepEqual(
  getAll(get(container, "[role='dialog']"), "option").map((option) => option.textContent).filter((name) => /system|Choose/.test(name)),
  ["Choose…", "Old system", "Another system"],
);
await click(get(container, "[aria-label='Close']"));
await settle();
assert.ok(dom.activeElement === importing);
// A policy's window says so when its renewal is waiting for someone.
await menu("Policy terms");
await open("FX-100");
assert.deepEqual(late(get(container, "[role='dialog']")), ["4 days overdue"]);
assert.match(get(container, "[role='dialog']").textContent, /Renewal open, follow up \w+ \d+, \d+ · 4 days overdue\. Ask for the drivers\./);
await goBack();
await menu("Tasks");

// The skip link moves the keyboard. The address names the page, so it doesn't change.
get(container, ".agency-skip").focus();
await press("Enter");
await click(get(container, ".agency-skip"));
assert.ok(dom.activeElement === main);
assert.equal(location.hash, "#tasks");

// The shortcuts reveal the requested work even when older tasks fill the first page.
await menu("My day");
const mine = () => click(starting("button", "Assigned to you", get(container, ".portal-tabs")));
await mine();
assert.equal(work().length, 8);
await click(starting("button", "Show 1 overdue item nobody is assigned to"));
assert.equal(work()[0], "Renew the permit");
assert.equal(dom.activeElement.textContent, "Renew the permit");
await mine();
await find("inspection");
await click(starting("button", "Show more ·"));
assert.equal(work().length, 9);
await click(starting("button", "Show 1 more match in All"));
assert.deepEqual([work()[0], work().length], ["Inspection for a colleague", 10]);
await find("");
assert.match(work()[0]!, /^Inspection \d/);

await unmount();

// A validated policy uses one snapshot of the agency. Another client of the same name
// invalidates both a finished review and any validation still waiting for its response.
const { ImportDialog } = await import("../src/features/agency/import-dialog");
for (const delayed of [false, true]) {
  const client = (externalId: string) => record("accounts", AmsAccountSchema.parse({
    name: "Zed Fixture", status: "active", source: "Old system", externalId,
  }));
  const first = client("7");
  const pending = Promise.withResolvers<void>();
  if (!delayed) pending.resolve();
  const requests: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push(url);
    if (url.endsWith("import/apply")) return Response.json({
      stopped: false, created: 1, outcomes: [{ line: 2, status: "created", message: "" }],
    });
    const { lines, rows } = JSON.parse(String(init?.body));
    await pending.promise;
    return Response.json({
      fingerprint: "checked", premiumCents: rows[0].premiumCents,
      rows: [{ line: lines[0], identity: "FX-0", status: "ready", message: "" }],
    });
  }) as typeof fetch;
  let update!: (book: Book) => void;
  function Window() {
    const [book, setBook] = useState<Book>({ accounts: [first] });
    const [refreshError, setRefreshError] = useState("");
    update = setBook;
    return createElement(ImportDialog, {
      book, loading: false, refreshError, session, close() {}, saved() {},
      done() {
        if (!refreshError) setRefreshError("Records unavailable.");
        else {
          setBook({ ...book });
          setRefreshError("");
        }
      },
    });
  }
  const dialog = await mount(createElement(Window));
  const page = dialog.container;
  await choose(get(page, "[aria-label='Import type']"), "policies");
  const input = get(page, "[type='file']");
  const csv = "Insured,Policy #,LOB,Carrier,Effective,Expiration,Premium\nZed Fixture,FX-0,Property,Fixture Mutual,1/1/2026,1/1/2027,100";
  Object.assign(input, { files: [new File([csv], "policies.csv")] });
  await act(async () => { input.dispatchEvent(new DomEvent("change")); });
  await settle();
  await choose(starting("label", "Where this list is from", page).querySelector("select")!, "Old system");
  const validate = () => click(get(page, "button", "Validate without importing"));
  const apply = () => getAll(page, "button").some((b) => b.textContent === "Import 1 reviewed record");
  await validate();
  await settle();
  assert.deepEqual(requests, ["/api/agency/import/validate"]);
  assert.equal(apply(), !delayed);
  await act(async () => update({ accounts: [first, client("8")] }));
  pending.resolve();
  await settle();
  assert.equal(apply(), false);
  await validate();
  await settle();
  assert.match(page.textContent, /More than one client has this name/);
  assert.deepEqual(requests, ["/api/agency/import/validate"]);
  if (!delayed) {
    // A refresh failure after saving should retry only the read, keeping the receipt.
    await act(async () => update({ accounts: [first] }));
    await validate();
    await settle();
    await click(get(page, "button", "Import 1 reviewed record"));
    await settle();
    assert.match(page.textContent, /Import complete\. 1 created/);
    await click(get(page, "button", "Retry loading records"));
    await settle();
    assert.doesNotMatch(page.textContent, /Records unavailable/);
    assert.match(page.textContent, /Import complete\. 1 created/);
    assert.equal(apply(), false);
    assert.equal(requests.filter((url) => url.endsWith("import/apply")).length, 1);
  }
  await dialog.unmount();
}
globalThis.fetch = fetchRecords;

// Leaving a demo with a dirty sheet must ask once, then switch session and page together.
const previousFetch = globalThis.fetch;
const switches: unknown[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (url === "/api/agency/session" && !switches.length)
    return Response.json({ ...session, demo: { tenantId: "fixture-demo" } });
  if (url === "/api/agency/local-session" && init?.method === "POST") {
    switches.push(JSON.parse(String(init.body)));
    return Response.json({});
  }
  return previousFetch(url, init);
}) as typeof fetch;
const demo = await mount(createElement(AgencyWorkspace, { local: true }));
for (let turn = 0; turn < 5; turn++) await settle();
await enterAddress(sheet);
await settle();
const split = starting("label", "Commission split", demo.container).querySelector("input")!;
await click(split);
await type("half");
const leaveDemo = () => click(starting("button", "Leave demo", get(demo.container, ".agency-demo-banner")));
await leaveDemo();
assert.deepEqual([question(), location.hash, switches], ["Discard unsaved changes?", sheet, []]);
await reply("Keep editing");
assert.deepEqual([location.hash, typed(split), switches], [sheet, "half", []]);
await leaveDemo();
await reply("Discard");
for (let turn = 0; turn < 5; turn++) await settle();
assert.deepEqual(switches, [{ role: "admin", mode: "agency" }]);
assert.deepEqual([question(), location.hash, getAll(demo.container, ".agency-demo-banner").length], [null, "#home", 0]);
await demo.unmount();
globalThis.fetch = previousFetch;
console.log("My day, late work, Back, lists and saves behave across the workspace.");
