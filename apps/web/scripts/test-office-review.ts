// The hosted app's office steps (hosted-identity.tsx), mounted whole with a stand-in API:
// reviewing assigned offices, and replacing a saved office that was removed. Fictional data only.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { click, get, getAll, mount, settle, type DomElement } from "./dom";
import { createElement } from "react";
import type { IdentityMe } from "../src/features/agency/identity-model";
import type { AgencySession } from "../src/features/agency/model";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
// The browser bundle inlines these. No sign-in happens here, so nothing uses them.
for (const name of ["API_KEY", "AUTH_DOMAIN", "PROJECT_ID", "APP_ID"])
  process.env[`NEXT_PUBLIC_FIREBASE_${name}`] = "fixture";
const { HostedAgency } = await import("../src/features/agency/hosted-identity");
const { TENANT_CHANGED_KEY } = await import("../src/features/agency/workspace-tenant");

type Call = { path: string; body?: unknown; workspace: string | null };
type Answer = { status?: number; body: unknown };
const session: AgencySession = {
  actor: { userId: "fixture-owner", tenantId: "fixture-office", name: "Fixture owner", role: "admin" },
  workspaceName: "Juniper Bay Agency", members: [], readableKinds: [], writableKinds: [],
};
/** Answers each expected request in turn, then the workspace's session. Its other requests stay open. */
function serve(answers: [path: string, answer: Answer | Promise<Answer>][]) {
  const calls: Call[] = [];
  const waiting = [...answers];
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    calls.push({
      path, workspace: new Headers(init?.headers).get("X-OpenAMS-Workspace"),
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
    });
    if (waiting[0]?.[0] !== path) {
      assert.ok(!/^\/api\/(identity|auth)\//.test(path), `unexpected ${path}`);
      return path === "/api/agency/session" ? Response.json(session) : new Promise(() => {});
    }
    const { status = 200, body } = await waiting.shift()![1];
    return Response.json(body, { status });
  };
  return { calls, done: () => assert.deepEqual(waiting.map(([path]) => path), []) };
}
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const ME = "/api/identity/me", OFFICES = "/api/identity/offices", ACTIVE = "/api/auth/active-tenant";
const terms = { version: "fixture-1", url: "https://workspace.example/terms" };
const offices = [
  { id: "bay-1", appId: "directory", name: "Juniper Bay Agency", city: "Lake Vale", street: "100 Fern Street" },
  { id: "bay-2", appId: "directory", name: "Juniper Bay Agency", city: "Mesa Point", street: "20 Alder Road" },
  { id: "bay-3", appId: "directory", name: "Juniper Bay Agency" },
];
const access = { state: "active" as const, message: null };
const office = (tenantId: string, officeLabel: string) =>
  ({ tenantId, agencyName: "Juniper Bay Agency", officeLabel, role: "admin" as const, access });
const lake = office("fixture-lake", "Lake Vale, 100 Fern Street");
const mesa = office("fixture-mesa", "Mesa Point, 20 Alder Road");
const base: IdentityMe = {
  uid: "fixture-owner", email: "owner@example.test", setupAvailable: true, signup: "open", terms,
  membership: null, memberships: [], pendingInvitations: [],
};
const offered: IdentityMe = { ...base, officeOffer: { offer: "fixture-offer", offices } };
const inOffice = (entry: typeof lake, memberships = [entry]): IdentityMe =>
  ({ ...base, memberships, access, membership: { ...entry, active: true, name: "Fixture owner" } });

const boxes = (page: DomElement) => getAll(page, "input") as (DomElement & { checked: boolean })[];
const primary = (page: DomElement) => get(page, ".primary");
const heading = (page: DomElement) => get(page, "h1").textContent;

// The review: every office starts selected, and the count follows the selection everywhere.
{
  const accepted = later<Answer>();
  const api = serve([
    [ME, { body: offered }],
    [OFFICES, { status: 409, body: { error: "selection_changed", message: "Fixture conflict." } }],
    [OFFICES, accepted.promise],
    [ME, { body: inOffice(lake) }],
  ]);
  const { container: page, unmount } = await mount(createElement(HostedAgency));
  await settle();
  assert.equal(heading(page), "Juniper Bay Agency");
  const text = (selected: number, noun: string) => {
    assert.equal(get(page, "legend").textContent, `Offices · ${selected} of 3 selected`);
    assert.equal(get(page, ".agency-terms").textContent, `I agree to the terms for ${selected} ${noun}.`);
    assert.equal(primary(page).textContent, `Manage ${selected} ${noun}`);
  };
  const names = getAll(page, "label").slice(0, 3).map((label) => label.textContent);
  assert.deepEqual(names, ["Lake Vale, 100 Fern Street", "Mesa Point, 20 Alder Road", "bay-3"]);
  assert.deepEqual(boxes(page).map(({ checked }) => checked), [true, true, true, false]);
  text(3, "offices");
  // Nothing is accepted before the terms are.
  assert.ok(primary(page).disabled);
  await click(primary(page));
  const consent = () => boxes(page)[3]!;
  await click(consent());
  assert.ok(consent().checked && !primary(page).disabled);

  // Leaving an office out changes what the consent covers, so it is asked again; so does adding.
  await click(getAll(page, "label")[1]!);
  text(2, "offices");
  assert.ok(!consent().checked && primary(page).disabled);
  await click(consent());
  await click(boxes(page)[1]!);
  text(3, "offices");
  assert.ok(!consent().checked && primary(page).disabled);
  // With no office there is nothing to agree to.
  for (const box of boxes(page).slice(0, 3)) await click(box);
  text(0, "offices");
  assert.ok(consent().disabled && primary(page).disabled);
  await click(boxes(page)[0]!);
  text(1, "office");
  await click(boxes(page)[2]!);
  text(2, "offices");
  await click(consent());
  assert.equal(api.calls.length, 1, "nothing was sent while reviewing");

  // A refusal is shown and leaves the selection for another try.
  assert.equal(getAll(page, ".primary").length, 1);
  await click(primary(page));
  await settle();
  assert.equal(get(page, "[role='alert']").textContent, "Fixture conflict.");
  text(2, "offices");

  // One action accepts them all: one request, however often the button is pressed.
  await click(primary(page));
  assert.equal(primary(page).textContent, "Opening…");
  await click(primary(page));
  await click(boxes(page)[1]!);
  assert.ok(boxes(page).every(({ disabled }) => disabled));
  const sent = api.calls.filter(({ path }) => path === OFFICES);
  assert.equal(sent.length, 2, "the refused request and one more");
  assert.deepEqual(sent[1]!.body, { offer: "fixture-offer", ids: ["bay-1", "bay-3"], acceptTerms: "fixture-1" });
  localStorage.removeItem(TENANT_CHANGED_KEY);
  accepted.resolve({ body: { membership: { tenantId: "fixture-lake" } } });
  await settle();
  api.done();
  assert.ok(localStorage.getItem(TENANT_CHANGED_KEY), "other tabs are told");
  assert.equal(get(page, ".agency-switcher-name").textContent, "Lake Vale, 100 Fern Street");
  await unmount();
}

// A transient outage leaves a different membership available without selecting it.
{
  const api = serve([[ME, { body: { ...base, memberships: [mesa], officesUnavailable: true } }]]);
  const { container: page, unmount } = await mount(createElement(HostedAgency));
  await settle();
  assert.match(page.textContent, /couldn’t verify your offices/);
  assert.deepEqual(api.calls.map(c => c.path), [ME]);
  await unmount();
}

// A saved office that was removed: another one is saved before the workspace asks for records.
{
  const activated = later<Answer>();
  const api = serve([
    [ME, { body: { ...base, memberships: [mesa, lake] } }],
    [ACTIVE, activated.promise],
    [ME, { body: inOffice(mesa, [mesa, lake]) }],
  ]);
  window.history.replaceState(null, "", "/#accounts/fixture-removed-record");
  const { container: page, unmount } = await mount(createElement(HostedAgency));
  await settle();
  assert.equal(page.textContent, "Opening your agency…");
  assert.deepEqual(api.calls.map(({ path }) => path), [ME, ACTIVE]);
  assert.deepEqual(api.calls[1]!.body, { tenantId: "fixture-mesa" });
  activated.resolve({ body: {} });
  await settle();
  api.done();
  assert.equal(get(page, ".agency-switcher-name").textContent, "Mesa Point, 20 Alder Road");
  assert.equal(window.location.hash, "", "the removed office's record isn't opened in this one");
  const records = api.calls.slice(3);
  assert.ok(records.length, "the workspace is open");
  for (const call of records) assert.equal(call.workspace, "fixture-mesa", call.path);
  await unmount();
}

// The replacement is refused: no workspace opens, and trying again starts from the current list.
{
  const api = serve([
    [ME, { body: { ...base, memberships: [mesa, lake] } }],
    [ACTIVE, { status: 403, body: { error: "tenant_not_allowed", message: "Fixture refusal." } }],
    [ME, { body: { ...base, memberships: [lake] } }],
    [ACTIVE, { body: {} }],
    [ME, { body: inOffice(lake) }],
  ]);
  const { container: page, unmount } = await mount(createElement(HostedAgency));
  await settle();
  assert.match(page.textContent, /Fixture refusal\./);
  assert.equal(api.calls.length, 2);
  await click(get(page, "button", "Try again"));
  await settle();
  api.done();
  assert.deepEqual(api.calls[3]!.body, { tenantId: "fixture-lake" });
  assert.equal(get(page, ".agency-switcher-name").textContent, "Lake Vale, 100 Fern Street");
  await unmount();
}

// A new offer is reviewed first. Skipping it replaces the removed office and doesn't ask again.
{
  const officeOffer = offered.officeOffer;
  const api = serve([
    [ME, { body: { ...offered, memberships: [mesa] } }],
    [ACTIVE, { body: {} }],
    [ME, { body: { ...inOffice(mesa), officeOffer } }],
  ]);
  const { container: page, unmount } = await mount(createElement(HostedAgency));
  await settle();
  assert.equal(heading(page), "Juniper Bay Agency");
  assert.equal(api.calls.length, 1);
  await click(get(page, "button", "Skip for now"));
  await settle();
  api.done();
  assert.deepEqual(api.calls[1]!.body, { tenantId: "fixture-mesa" });
  assert.equal(get(page, ".agency-switcher-name").textContent, "Mesa Point, 20 Alder Road");
  await unmount();
}

// A valid selection stays, and an agency that isn't an assigned office is never picked for the person.
{
  const kept = serve([[ME, { body: inOffice(lake, [mesa, lake]) }]]);
  const first = await mount(createElement(HostedAgency));
  await settle();
  kept.done();
  assert.equal(get(first.container, ".agency-switcher-name").textContent, "Lake Vale, 100 Fern Street");
  await first.unmount();
  const plain = serve([[ME, { body: { ...base, memberships: [{ ...mesa, officeLabel: undefined }] } }]]);
  const second = await mount(createElement(HostedAgency));
  await settle();
  plain.done();
  assert.equal(get(second.container, ".agency-switcher-name").textContent, "Select an agency");
  await second.unmount();
}

console.log("Hosted offices: review, consent, one acceptance and stale office replacement verified.");
