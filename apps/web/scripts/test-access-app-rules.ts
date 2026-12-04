// The external access proxy refuses connected-app rules for apps this deployment doesn't
// register, before anything reaches the API. Fictional origins only.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
Object.assign(process.env, {
  AMS_AUTH_MODE: "firebase",
  // Nothing listens here: a request that got past the check would fail with 503.
  AMS_API_URL: "http://127.0.0.1:9",
  AMS_APP_URL: "https://workspace.example",
  AMS_APPS: JSON.stringify([{ id: "sample-app", label: "Sample", url: "https://tool.example/work" }]),
  AMS_APPS_SIGNING_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
});
const { PUT } = await import("../src/app/api/internal/access/[...path]/route");

const put = (path: string, body: unknown) => PUT(
  new Request(`https://workspace.example/api/internal/access/${path}`, {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer fixture" },
    body: JSON.stringify(body),
  }),
  { params: Promise.resolve({ path: path.split("/") }) },
);

const refused = await put("v1/agencies/agency_fixture/apps", { apps: [{ id: "sample-app", roles: [] }, { id: "sample-ap", roles: ["admin"] }] });
assert.equal(refused.status, 400);
const body = await refused.json();
assert.equal(body.error, "unknown_app");
assert.match(body.message, /sample-ap\b/);
assert.doesNotMatch(body.message, /sample-app/);

// Registered ids, null, and other paths go on to the API (unreachable here: 503).
for (const [path, payload] of [
  ["v1/agencies/agency_fixture/apps", { apps: [{ id: "sample-app", roles: ["admin"] }] }],
  ["v1/agencies/agency_fixture/apps", { apps: null }],
  ["v1/agencies/agency_fixture", { state: "active", message: null, apps: [{ id: "unknown" }] }],
] as const)
  assert.equal((await put(path, payload)).status, 503, JSON.stringify(payload));

console.log("External access app rules: unregistered apps are refused before the API.");
