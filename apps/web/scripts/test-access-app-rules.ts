// The external access proxy refuses connected-app rules for apps this deployment doesn't
// register, and says so only to the caller the API accepts. Fictional origins only.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";

// A stand-in API: only "Bearer controller" is the access service account.
const seen: string[] = [];
const api = createServer((request, response) => {
  seen.push(`${request.method} ${request.url}`);
  const authorized = request.headers.authorization === "Bearer controller";
  response.writeHead(authorized ? 200 : 404, { "Content-Type": "application/json" });
  response.end(JSON.stringify(authorized ? { tenantId: "agency_fixture" } : { error: "not_found", message: "Not found." }));
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
const { port } = api.address() as { port: number };

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
Object.assign(process.env, {
  AMS_AUTH_MODE: "firebase",
  AMS_API_URL: `http://127.0.0.1:${port}`,
  AMS_APP_URL: "https://workspace.example",
  AMS_APPS: JSON.stringify([{ id: "sample-app", label: "Sample", url: "https://tool.example/work" }]),
  AMS_APPS_SIGNING_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
});
const { PUT } = await import("../src/app/api/internal/access/[...path]/route");

const put = (path: string, body: unknown, bearer = "controller") => PUT(
  new Request(`https://workspace.example/api/internal/access/${path}`, {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }),
  { params: Promise.resolve({ path: path.split("/") }) },
);
const unknownRules = { apps: [{ id: "sample-app", roles: [] }, { id: "sample-ap", roles: ["admin"] }] };

// The authorized caller is told which ids aren't registered, and nothing is stored.
seen.length = 0;
const refused = await put("v1/agencies/agency_fixture/apps", unknownRules);
assert.equal(refused.status, 400);
const body = await refused.json();
assert.equal(body.error, "unknown_app");
assert.match(body.message, /sample-ap\b/);
assert.doesNotMatch(body.message, /sample-app/);
assert.deepEqual(seen, ["GET /internal/access/v1/agencies/agency_fixture"]);

// Anyone else gets the API's answer and learns nothing about the endpoint or the registry.
const stranger = await put("v1/agencies/agency_fixture/apps", unknownRules, "stranger");
assert.equal(stranger.status, 404);
assert.doesNotMatch(await stranger.text(), /sample|AMS_APPS/);

// Registered ids, null, and other paths go straight on to the API.
seen.length = 0;
for (const [path, payload] of [
  ["v1/agencies/agency_fixture/apps", { apps: [{ id: "sample-app", roles: ["admin"] }] }],
  ["v1/agencies/agency_fixture/apps", { apps: null }],
  ["v1/agencies/agency_fixture", { state: "active", message: null }],
] as const)
  assert.equal((await put(path, payload)).status, 200, JSON.stringify(payload));
assert.deepEqual(seen.map(line => line.split(" ")[0]), ["PUT", "PUT", "PUT"]);

api.close();
console.log("External access app rules: unregistered apps are refused, and only to the authorized caller.");
