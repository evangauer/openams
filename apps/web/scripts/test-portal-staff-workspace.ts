import assert from "node:assert/strict";
import { setWorkspaceTenant } from "../src/features/agency/workspace-tenant";
import { api, attachFile, downloadIdCardPreview } from "../src/features/portal/api";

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
  await assert.rejects(
    api("/api/agency/portal/invitations/fixture-invitation/revoke", {}),
    /refused/,
  );
  await assert.rejects(downloadIdCardPreview("fixture-policy", "cards.pdf"), /refused/);
  await assert.rejects(
    attachFile(
      { accountId: "fixture-account", kind: "message", title: "Fixture" } as never,
      "fixture-upload",
      new File(["fixture"], "fixture.txt"),
    ),
    /refused/,
  );
  assert.equal(sent.length, 5);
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
} finally {
  globalThis.fetch = realFetch;
  setWorkspaceTenant(null);
}
console.log("Client portal staff requests name the displayed agency; client requests do not.");
