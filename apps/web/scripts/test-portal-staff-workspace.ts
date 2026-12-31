import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setWorkspaceTenant } from "../src/features/agency/workspace-tenant";
import {
  api,
  attachFile,
  downloadIdCardPreview,
  downloadIdCards,
} from "../src/features/portal/api";
import { PortalAccent } from "../src/features/portal/portal-theme";
import { RequestsPage } from "../src/features/portal/service-pages";
import { NotificationSettings } from "../src/features/portal/notification-settings";

const attach = () =>
  attachFile(
    { accountId: "fixture-account", kind: "message", title: "Fixture" } as never,
    "fixture-upload",
    new File(["fixture"], "fixture.txt"),
  );

// A staff tab names the agency it displays on every client portal request, so the API
// can refuse a tab left open across an agency switch. A client's requests never do.
const sent: { url: string; workspace: string | null }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  sent.push({
    url: String(input),
    workspace: new Headers(init?.headers).get("X-OpenAMS-Workspace"),
  });
  // Refused, so the download helper stops before it needs a browser document.
  return Response.json({ message: "refused" }, { status: 409 });
}) as typeof fetch;

try {
  setWorkspaceTenant("fictional-agency-a");
  await assert.rejects(api("/api/agency/portal/brand"), /refused/);
  await assert.rejects(api("/api/agency/portal/brand", { name: "Fictional Agency" }), /refused/);
  await assert.rejects(api("/api/agency/portal/notifications", {
    version: 0, unassignedMemberIds: ["member"],
  }), /refused/);
  await assert.rejects(
    api("/api/agency/portal/invitations/fixture-invitation/revoke", {}),
    /refused/,
  );
  await assert.rejects(downloadIdCardPreview("fixture-policy", "cards.pdf"), /refused/);
  await assert.rejects(attach(), /refused/);
  assert.equal(sent.length, 6);
  for (const call of sent)
    assert.equal(call.workspace, "fictional-agency-a", `${call.url} names the displayed agency`);

  sent.length = 0;
  await assert.rejects(api("/api/portal/snapshot"), /refused/);
  await assert.rejects(api("/api/portal/requests", { kind: "message" }), /refused/);
  assert.deepEqual(sent.map((call) => call.workspace), [null, null]);

  // Local evaluation and single-agency tabs that never set one send nothing extra.
  sent.length = 0;
  setWorkspaceTenant(null);
  await assert.rejects(api("/api/agency/portal/brand"), /refused/);
  assert.equal(sent[0]?.workspace, null);

  // Without a connection, or when an error page answers, people read plain words.
  globalThis.fetch = () => Promise.reject(new TypeError("Load failed"));
  await assert.rejects(api("/api/portal/snapshot"), /Check your connection and try again/);
  await assert.rejects(downloadIdCards("fixture-policy", "cards.pdf"), /Check your connection/);
  await assert.rejects(attach(), /Check your connection/);
  // The same when it drops halfway through an answer.
  globalThis.fetch = async () =>
    new Response(new ReadableStream({ pull: (body) => body.error(new TypeError("terminated")) }));
  await assert.rejects(api("/api/portal/snapshot"), /Check your connection/);
  await assert.rejects(downloadIdCards("fixture-policy", "cards.pdf"), /Check your connection/);
  globalThis.fetch = async () => new Response("<!DOCTYPE html>", { status: 502 });
  await assert.rejects(api("/api/portal/snapshot"), { status: 502, message: /^Something went wrong/ });
  await assert.rejects(attach(), /fixture\.txt could not be attached/);
} finally {
  globalThis.fetch = realFetch;
  setWorkspaceTenant(null);
}

// The team's list is one of the workspace's pages: the shared search box, and a menu for the
// status under the page's own tabs.
const list = renderToStaticMarkup(
  createElement(
    PortalAccent.Provider,
    { value: "workspace" },
    createElement(RequestsPage, { data: { requests: [], accounts: [] } as never, select() {} }),
  ),
);
assert.match(list, /<label class="agency-search">.*<select aria-label="Request status">.*All on this page \(0\).*Waiting on client \(0\)/s);
assert.doesNotMatch(list, /cp-tabs|cp-search|aria-pressed/);

// Admins can prepare a private recipient list while mail is off. A removed
// recipient leaves a visible warning, never an apparent return to the default.
const notifications = (ids: string[] | null, readOnly = false) => renderToStaticMarkup(
  createElement(NotificationSettings, {
    options: {
      settings: { version: 1, unassignedMemberIds: ids },
      mailEnabled: false,
      readOnly,
      members: [{ id: "team", name: "Avery", role: "member", email: "avery@example.test" }],
    },
    changed: async () => {},
  }),
);
assert.match(notifications(null), /All eligible team members \(1\)/);
assert.match(notifications(["team"]), /Avery/);
assert.match(notifications(["team"]), /Portal email is off/);
assert.match(notifications(["missing", "team"]), /no longer eligible/);
assert.match(notifications(["missing"]), /No eligible recipients/);
assert.doesNotMatch(notifications(["missing"]), /All eligible team members/);
assert.match(notifications(null, true), /View recipients/);

console.log("Client portal staff requests name the displayed agency; client requests do not. Failures read plainly.");
