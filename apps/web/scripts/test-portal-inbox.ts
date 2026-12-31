// The service inbox, where staff answer clients: Back closes the open request and asks about a
// reply that wasn't sent, and the list is then as it was. The client's own portal keeps the
// browser's usual Back. Fictional clients.
import assert from "node:assert/strict";
import { choose, click, enterAddress, get, getAll, goBack, mount, question, reply, settle, type, type DomElement } from "./dom";
import "./screens";
import { createElement } from "react";

const request = (id: string, title: string) => ({
  id, title, kind: "message", accountId: "account-1", policyId: null, clientName: "Dana Example", status: "open", ownerId: null,
  version: 1, createdAt: "2026-12-01T15:00:00.000Z", updatedAt: "2026-12-01T15:00:00.000Z",
  messages: [{ id: `${id}-1`, author: "Dana Example", audience: "client", body: "Can you help?", at: "2026-12-01T15:00:00.000Z" }],
});
const requests = [request("oven", "New oven"), request("van", "Second van")];
const page = {
  agencyName: "Fixture Agency", client: null, actor: null, accounts: [{ id: "account-1", name: "Fixture Bakery" }],
  policies: [], documents: [], members: [], grants: [], nextCursor: null,
};
globalThis.fetch = (async (url: string) => {
  const one = new URL(url, "https://workspace.example").searchParams.get("requestId");
  return Response.json({ ...page, requests: requests.filter(({ id }) => !one || id === one) });
}) as typeof fetch;

const { PortalTeam } = await import("../src/features/portal/portal-team");
const { RequestConversation } = await import("../src/features/portal/request-panels");
const { KeptLists } = await import("../src/features/agency/list-filters");
const kept = new Map<string, unknown>();
const inbox = async (requestId?: string) => {
  const shown = await mount(createElement(KeptLists, { value: kept },
    createElement(PortalTeam, { route: "inbox", requestId, navigate() {}, hosted: false, role: "admin" })));
  await settle();
  return shown;
};
const value = (field: DomElement) => (field as unknown as HTMLInputElement).value;
const rows = (container: DomElement) => getAll(container, ".cp-table-title").map((row) => row.textContent);
const windows = (container: DomElement) => getAll(container, "[role='dialog']").length;
const search = "[aria-label='Search this page of requests']";

{
  const { container, unmount } = await inbox();
  await click(get(container, search));
  await type("oven");
  assert.deepEqual(rows(container), ["New oven"]);
  await click(get(container, ".cp-table-title"));
  await settle();
  const message = get(container, "textarea");
  await click(message);
  await type("On its way");
  await goBack();
  assert.equal(question(), "Discard what you typed?");
  await reply("Keep editing");
  assert.deepEqual([windows(container), value(message)], [1, "On its way"]);
  await goBack();
  await reply("Discard");
  assert.deepEqual([windows(container), rows(container)], [0, ["New oven"]]);
  await unmount();
}
// After a trip to another page the list is as it was left.
{
  const { container, unmount } = await inbox();
  assert.deepEqual([value(get(container, search)), rows(container)], ["oven", ["New oven"]]);
  await choose(get(container, "[aria-label='Request status']"), "completed");
  assert.deepEqual(rows(container), []);
  await unmount();
}
{
  const { container, unmount } = await inbox();
  assert.deepEqual([value(get(container, "[aria-label='Request status']")), rows(container)], ["completed", []]);
  await unmount();
}
// One opened from elsewhere in the app goes back there. A saved link gives way to the list.
for (const saved of [false, true]) {
  if (saved) history.replaceState({}, "", "#portal/inbox/van");
  else {
    await enterAddress("#renewals");
    await enterAddress("#portal/inbox/van");
  }
  const { container, unmount } = await inbox("van");
  assert.equal(windows(container), 1);
  await click(get(container, "[aria-label='Close panel']"));
  await settle(5);
  assert.equal(location.hash, saved ? "#portal" : "#renewals");
  await unmount();
}

// The client's own portal.
const client = (onClose: () => void) => createElement(RequestConversation, {
  request: requests[0], data: page, team: false, onClose, onSaved() {},
} as never);
{
  let closed = 0;
  await enterAddress("#first");
  await enterAddress("#second");
  const { container, unmount } = await mount(client(() => closed++));
  await click(get(container, "textarea"));
  await goBack();
  assert.deepEqual([closed, location.hash], [0, "#first"]);
  await unmount();
}

console.log("Service inbox: Back closes a request, asks about an unsent reply, and keeps the list.");
