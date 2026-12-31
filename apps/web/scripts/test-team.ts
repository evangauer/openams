// The Team page inside the workspace: an invitation link is shown only once, so nothing the
// page does may take it away. Fictional people and agencies, and an API that lives here.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { click, DomEvent, get, getAll, mount, press, settle, type, type DomElement } from "./dom";
import { act, createElement } from "react";

// React asks the window where the caret is in an email field.
Object.assign(globalThis, { getSelection: () => ({}) });
registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});

const member = (id: string, name: string, role: string) =>
  ({ id, name, role, active: true, email: `${id}@fixture-agency.example` });
let members = [member("riley", "Riley Fixture", "admin"), member("jordan", "Jordan Example", "member")];
let invitations: { id: string; email: string; status: string; createdAt: string; expiresAt: string }[] = [];
let listLimit = Infinity;
/** What was asked, and what the next save waits for. */
const asked: string[] = [];
let held: Promise<void> | undefined;
let mail = false;
let actionError: string | undefined;
let actionReply: Promise<void> | undefined;
let membersUnavailable = false;
let waitForMembers: Promise<void> | undefined;
const initialList = Promise.withResolvers<void>();
let nextList: Promise<void> | undefined = initialList.promise;
function answer(path: string, body?: { email?: string; role?: string }): unknown {
  if (path === "/api/agency/session") return {
    workspaceName: "Fixture Agency", timeZone: "America/New_York", calendarConfigured: true,
    actor: { userId: "riley", tenantId: "agency", role: "admin", name: "Riley Fixture" },
    members, readableKinds: ["accounts", "tasks", "workspace"], writableKinds: ["accounts", "tasks", "workspace"],
  };
  if (path === "/api/identity/members") return {
    members: members.map((row) => ({ ...row, secondFactor: row.id === "jordan" })),
  };
  const change = path.match(/^\/api\/identity\/members\/(\w+)\/(role|deactivate|reactivate)$/);
  if (change) {
    const [, id, action] = change;
    const update = action === "role" ? { role: body!.role! } : { active: action === "reactivate" };
    members = members.map((each) => each.id === id ? { ...each, ...update } : each);
    return { member: members.find((each) => each.id === id), sessionsRevoked: true };
  }
  if (path === "/api/identity/invitations" && body) {
    const invitation = { id: `invite-${invitations.length}`, email: body.email!, role: body.role!, status: "pending", createdAt: "2026-12-01T15:00:00.000Z", expiresAt: "2026-12-08T15:00:00.000Z" };
    invitations = [...invitations, invitation];
    return { invitation, emailed: mail, ...(mail ? {} : { token: `secret-${invitation.id}` }) };
  }
  const action = path.match(/^\/api\/identity\/invitations\/(invite-\d+)\/(resend|revoke)$/);
  if (action) {
    const invitation = invitations.find((item) => item.id === action[1])!;
    if (action[2] === "revoke") {
      invitation.status = "revoked";
      return {};
    }
    invitation.createdAt = new Date(Date.parse(invitation.createdAt) + 1000).toISOString();
    return { invitation, emailed: mail, ...(mail ? {} : { token: `replacement-${invitation.id}` }) };
  }
  if (path === "/api/identity/invitations") return { invitations: invitations.slice(0, listLimit) };
  return path.startsWith("/api/agency/records/") ? { items: [], nextCursor: null } : {};
}
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const path = String(url);
  asked.push(path);
  // Each answer takes a moment, so the page is drawn as it is in between.
  await new Promise((done) => setTimeout(done));
  if (init?.method === "POST") await held;
  if (path === "/api/identity/members") await waitForMembers;
  if (membersUnavailable && path === "/api/identity/members") throw new Error("Members unavailable.");
  if (actionError && /\/(resend|revoke)$/.test(path)) {
    return Response.json({ error: actionError, message: "Invitation changed." }, { status: 409 });
  }
  const response = Response.json(answer(path, init?.body ? JSON.parse(String(init.body)) : undefined));
  if (/\/(resend|revoke)$/.test(path)) await actionReply;
  // Capture the current list. Its response can arrive even after the client cancels it.
  if (nextList && path === "/api/identity/invitations" && !init?.body) {
    const wait = nextList;
    nextList = undefined;
    await wait;
  }
  return response;
}) as typeof fetch;

history.replaceState(null, "", "#team");
const { AgencyWorkspace } = await import("../src/features/agency/workspace");
const mountTeam = () => mount(createElement(AgencyWorkspace, { local: false, hosted: { signOut: async () => {} } }));
let { container, unmount } = await mountTeam();
const settled = async () => { for (let turn = 0; turn < 20; turn++) await settle(); };
await settled();

const value = (element: DomElement) => (element as unknown as HTMLInputElement).value;
const form = () => get(container, ".agency-team-invite");
const field = () => get(form(), "input");
const link = () => getAll(container, "[aria-label='Invitation link']").map(value);
const notice = () => getAll(container, ".agency-team-notice").map((note) => note.textContent);
const send = () => act(async () => { form().dispatchEvent(new DomEvent("submit")); });
const address = async (text: string) => {
  await act(async () => field().focus());
  while (value(field())) await press("Backspace");
  await type(text);
};
const records = () => asked.filter((path) => path.startsWith("/api/agency/")).length;
const stats = () => getAll(get(container, ".agency-team-stats"), "strong").map((count) => Number(count.textContent));

// Inviting someone shows their link, and the book isn't read again for it.
const before = records();
assert.ok(before > 1, "the workspace read its records");
assert.equal(nextList, undefined);
members = [...members, member("alex", "Alex Fixture", "member")];
await address("casey@fixture-agency.example");
await send();
await settled();
assert.deepEqual(link(), ["https://workspace.example/join#i=invite-0&t=secret-invite-0"]);
assert.match(get(container, ".agency-team-link").textContent, /No email was sent to casey@fixture-agency\.example\. Use “Copy invitation”/);
assert.equal(value(field()), "");
assert.match(container.textContent, /Waiting to join 1/);
assert.equal(records(), before);

// The original response must not roll either list back after the save.
assert.match(container.textContent, /Alex Fixture/);
assert.deepEqual(stats(), [3, 1, 0]);
await act(async () => initialList.resolve());
await settled();
assert.match(container.textContent, /Waiting to join 1/);
assert.ok(get(container, "button", "Resend"));
assert.ok(get(container, "button", "Revoke"));
assert.match(container.textContent, /Alex Fixture/);

// Changing a colleague's role updates the shared roster and keeps the link.
const menu = get(container, "[aria-label='Role for Jordan Example']");
// The browser puts a menu back to what the page last said once the change is handled.
let shown = "manager";
Object.defineProperty(menu, "value", { get: () => shown });
await act(async () => {
  menu.dispatchEvent(new DomEvent("change"));
  shown = "member";
});
await settled();
assert.equal(members[1]!.role, "manager");
assert.deepEqual(stats(), [3, 2, 0]);
assert.deepEqual(notice(), ["Jordan Example is now manager."]);
assert.ok(get(container, "button", "Reset authenticator"));
assert.deepEqual(link(), ["https://workspace.example/join#i=invite-0&t=secret-invite-0"]);
assert.equal(records(), before, "a role change needs no book reload");

// The next address can be typed while an invitation is on its way.
let release = () => {};
held = new Promise((done) => { release = done; });
mail = true;
await address("sam@fixture-agency.example");
await send();
await address("dana@fixture-agency.example");
await act(async () => release());
held = undefined;
await settled();
assert.match(notice()[0]!, /^Invitation emailed to sam@fixture-agency\.example\./);
assert.equal(value(field()), "dana@fixture-agency.example");
// Sam's email and Dana's manual invitation must both leave Casey's link available.
const casey = "https://workspace.example/join#i=invite-0&t=secret-invite-0";
const dana = "https://workspace.example/join#i=invite-2&t=secret-invite-2";
assert.deepEqual(link(), [casey]);
mail = false;
await send();
await settled();
assert.deepEqual(link().sort(), [casey, dana]);
const card = (who: string) => getAll(container, ".agency-team-link").find((item) => item.textContent.includes(who))!;
const manage = async (who: string, action: "Resend" | "Revoke") => {
  const list = get(container, ".agency-team-invitations");
  const row = getAll(list, "div").find((item) => item.textContent.includes(who))!;
  await click(get(row, "button", action));
  await settled();
};

// Copy and resend affect only the chosen recipient. The new link starts uncopied.
const copies: string[] = [];
Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => copies.push(text) } });
await click(get(card("casey@"), "button", "Copy invitation"));
assert.ok(copies[0]?.endsWith(casey));
assert.match(copies[0]!, /casey@fixture-agency\.example/);
assert.ok(get(card("casey@"), "button", "Copied"));
assert.ok(get(card("dana@"), "button", "Copy invitation"));

// A shorter agency lifetime changes the message, even when the link is unchanged.
invitations[0]!.expiresAt = new Date(2026, 11, 2, 12).toISOString();
mail = true;
await manage("sam@", "Resend");
await click(get(card("casey@"), "button", "Copy invitation"));
assert.match(copies[1]!, /works until December 2:/);
assert.ok(copies[1]?.endsWith(casey));
mail = false;
// The old link stops working before the response arrives. Only Dana's can be copied.
const resent = Promise.withResolvers<void>();
actionReply = resent.promise;
await manage("casey@", "Resend");
assert.deepEqual(link(), [dana]);
assert.ok(get(card("dana@"), "button", "Copy invitation"));
await act(async () => resent.resolve());
actionReply = undefined;
await settled();
assert.deepEqual(link().sort(), [casey.replace("secret-", "replacement-"), dana]);
assert.ok(get(card("casey@"), "button", "Copy invitation"));
mail = true;
await manage("casey@", "Resend");
assert.deepEqual(link(), [dana]);

// Revoking Sam's manual invitation leaves Dana's. Done only hides Dana's link.
mail = false;
await manage("sam@", "Resend");
assert.equal(link().length, 2);
const revoked = Promise.withResolvers<void>();
actionReply = revoked.promise;
await manage("sam@", "Revoke");
assert.deepEqual(link(), [dana]);
await act(async () => revoked.resolve());
actionReply = undefined;
await settled();
assert.deepEqual(link(), [dana]);
await manage("casey@", "Resend");
await click(get(card("dana@"), "button", "Done"));
assert.deepEqual(link(), [casey.replace("secret-", "replacement-")]);
assert.match(container.textContent, /Waiting to join 2/);

// Another visit to the server can reveal that a recipient already accepted.
invitations[0]!.status = "accepted";
await manage("dana@", "Resend");
assert.deepEqual(link(), [dana.replace("secret-", "replacement-")]);
assert.match(container.textContent, /Waiting to join 1/);

// A capped response might omit a perfectly good link. A later response can show
// the same pending invitation was resent by another manager with a new secret.
listLimit = 2;
await address("chris@fixture-agency.example");
await send();
await settled();
const chris = "https://workspace.example/join#i=invite-3&t=secret-invite-3";
assert.deepEqual(link().sort(), [dana.replace("secret-", "replacement-"), chris]);
listLimit = Infinity;
invitations[2]!.createdAt = "2026-12-02T15:00:00.000Z";
mail = true;
await address("lee@fixture-agency.example");
await send();
await settled();
assert.match(container.textContent, /Waiting to join 3/);
assert.deepEqual(link(), [chris]);

// A closed invitation loses its link and actions. An unrelated conflict keeps them.
mail = false;
await manage("lee@", "Resend");
const lee = "https://workspace.example/join#i=invite-4&t=replacement-invite-4";
actionError = "other_conflict";
await manage("chris@", "Resend");
assert.deepEqual(link().sort(), [chris, lee]);
actionError = "invitation_not_pending";
for (const [name, action] of [["chris@", "Resend"], ["lee@", "Revoke"]] as const) {
  await manage(name, action);
  assert.equal(get(container, ".agency-team-error").textContent, "Invitation changed.");
  assert.ok(!get(container, ".agency-team-invitations").textContent.includes(name));
  assert.deepEqual(link(), action === "Resend" ? [lee] : []);
}
actionError = undefined;
// A lost response can mean the server already replaced or revoked the link. Read
// the list again, but do not copy the old link or automatically repeat the action.
for (const who of ["taylor", "kelly"]) {
  await address(who + "@fixture-agency.example");
  await send();
  await settled();
}
const taylor = link()[1];
for (const action of ["Resend", "Revoke"] as const) {
  const lost = Promise.withResolvers<void>();
  actionReply = lost.promise;
  const before = asked.length;
  await manage("kelly@", action);
  await act(async () => lost.reject(new Error("Connection lost.")));
  actionReply = undefined;
  await settled();
  assert.deepEqual(link(), [taylor]);
  assert.equal(asked.slice(before).filter((path) => path.endsWith("/" + action.toLowerCase())).length, 1);
  assert.equal(get(container, ".agency-team-invitations").textContent.includes("kelly@"), action === "Resend");
  assert.match(get(container, ".agency-team-error").textContent, /could not be confirmed/i);
}
await manage("taylor@", "Resend");
await click(get(card("taylor@"), "button", "Done"));
assert.deepEqual(link(), []);
assert.doesNotMatch(container.textContent, /Copy invitation/);

// Either list can succeed while the other is slow or unavailable.
const delayed = Promise.withResolvers<void>();
nextList = delayed.promise;
await click(getAll(container, "button").find((button) => button.textContent === "Deactivate")!);
await settled();
assert.deepEqual(stats(), [2, 1, 1]);
assert.ok(get(container, "button", "Reactivate"));
await act(async () => delayed.reject(new Error("Invitations unavailable.")));
await settled();
assert.equal(get(container, ".agency-team-error").textContent, "Invitations unavailable.");
assert.ok(get(container, "button", "Reactivate"));
assert.deepEqual(stats(), [2, 1, 1]);

membersUnavailable = true;
await address("ren@fixture-agency.example");
await send();
await settled();
assert.equal(get(container, ".agency-team-error").textContent, "Members unavailable.");
assert.match(get(container, ".agency-team-invitations").textContent, /ren@fixture-agency/);
assert.deepEqual(stats(), [2, 1, 1]);
// A confirmed member change remains visible if the following roster read fails.
await click(get(container, "button", "Reactivate"));
await settled();
assert.equal(get(container, ".agency-team-error").textContent, "Members unavailable.");
assert.deepEqual(stats(), [3, 2, 0]);
assert.equal(getAll(container, "button").filter((item) => item.textContent === "Reactivate").length, 0);
await click(getAll(container, "button").find((item) => item.textContent === "Deactivate")!);
await settled();
assert.deepEqual(stats(), [2, 1, 1]);
assert.ok(get(container, "button", "Reactivate"));
membersUnavailable = false;
mail = true;
await unmount();

// An initial read can fail while the save is pending. Its error is obsolete as soon
// as the post-save read succeeds. Conversely, a read must not erase a save error.
for (const fail of ["read", "save"]) {
  const read = Promise.withResolvers<void>();
  const save = Promise.withResolvers<void>();
  nextList = read.promise;
  held = save.promise;
  ({ container, unmount } = await mountTeam());
  await settled();
  assert.equal(nextList, undefined);
  await address("pat@fixture-agency.example");
  await send();
  await settled();
  if (fail === "read") {
    await act(async () => read.reject(new Error("Could not load invitations.")));
    assert.equal(get(container, ".agency-team-error").textContent, "Could not load invitations.");
    await act(async () => save.resolve());
    await settled();
    assert.match(notice()[0]!, /Invitation emailed to pat@/);
    assert.equal(getAll(container, ".agency-team-error").length, 0);
  } else {
    await act(async () => save.reject(new Error("Could not save invitation.")));
    await act(async () => read.resolve());
    await settled();
    assert.equal(get(container, ".agency-team-error").textContent, "Could not save invitation.");
  }
  await unmount();
}
// The roster in Settings and the owner picker must follow Team without a book reload.
const move = async (page: string) => {
  await act(async () => {
    history.replaceState(null, "", "#" + page);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await settled();
};
members = members.slice(0, 2).map((row) => ({ ...row, active: true }));
invitations = [];
held = undefined;
({ container, unmount } = await mountTeam());
await settled();
const original = records();
await address("ash@fixture-agency.example");
await send();
await settled();
invitations[0]!.status = "accepted";
members = [...members, member("ash", "Ash Fixture", "member")];
await address("kira@fixture-agency.example");
await send();
await settled();
assert.equal(stats()[0], 3);
assert.equal(records(), original);
await move("settings");
assert.match(container.textContent, /Agency team3 active members/);
assert.match(get(container, "[aria-label='Default servicing owner']").textContent, /Ash Fixture/);
await move("team");

// Another manager reactivates Jordan while the invitation response is outstanding.
const overlap = Promise.withResolvers<void>();
nextList = overlap.promise;
await click(getAll(container, "button").find((button) => button.textContent === "Deactivate")!);
await settled();
assert.equal(stats()[0], 2);
members = members.map((row) => ({ ...row, active: true }));
await act(async () => overlap.resolve());
await settled();
assert.equal(stats()[0], 3);
assert.doesNotMatch(container.textContent, /Reactivate|can no longer open/);

// The invitations snapshot still lists the recipient who joined before the roster read.
const roster = Promise.withResolvers<void>();
waitForMembers = roster.promise;
mail = false;
await address("tess@fixture-agency.example");
await send();
await settled();
assert.equal(link().length, 1);
invitations.at(-1)!.status = "accepted";
members = [...members, member("tess", "Tess Fixture", "member")];
await act(async () => roster.resolve());
await settled();
assert.match(container.textContent, /Tess Fixture/);
assert.doesNotMatch(get(container, ".agency-team-invitations").textContent, /tess@/);
assert.deepEqual(link(), []);
await unmount();
console.log("Team page checks passed for delayed reads, invitation links, roles and drafts.");
process.exit(0);
