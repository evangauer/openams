// A connected app open without core access (openWhilePending) when the deployment's
// app list is set at run time (AMS_APPS_SOURCE=external) rather than read from AMS_APPS:
// the flag is accepted, stored, read back, and honored by every entitlement check.
// Fictional origins and agencies only.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { issueConnectedAppGrant } from "@openams/contracts/connected-app-grant";
import { appRegistryFromEnv, createAppRegistry, createAppRegistryApi } from "../dist/firebase/connected-app-registry.js";
import { createAccessControl } from "../dist/firebase/external-access.js";
import { createFirebaseAuthenticate, createIdentityRouter } from "../dist/firebase/identity.js";
import { requestLimitOptions } from "../dist/firebase/rate-limit.js";

const origin = "https://workspace.example";

/** Just enough of Firestore for the identity, access and registry reads used here. */
function memoryDb(documents) {
  const snapshot = (path) => ({
    exists: documents.has(path),
    data: () => documents.get(path),
    get: (field) => documents.get(path)?.[field],
  });
  const ref = (path) => ({
    path,
    collection: (segment) => ref(`${path}/${segment}`),
    doc: (segment) => ref(`${path}/${segment}`),
    limit: () => ref(path),
    where: () => ({ where: () => ({ get: async () => ({ docs: [] }) }) }),
    get: async () => snapshot(path),
  });
  return {
    collection: ref,
    runTransaction: async (work) => work({
      get: async (target) => snapshot(target.path),
      set: (target, value) => documents.set(target.path, structuredClone(value)),
    }),
  };
}

test("openWhilePending round-trips through the run-time app list and gates access from it", async (t) => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  // The starting list (AMS_APPS) registers the same app without the flag: the stored list must win.
  const starting = { id: "listing", label: "Sample listing", url: "https://listing.example/", authorization: true };
  const env = {
    AMS_APP_URL: origin, AMS_APPS_SIGNING_KEY: key, AMS_ACCESS_CONTROL: "external",
    AMS_APPS_SOURCE: "external", AMS_APPS: JSON.stringify([starting]),
  };
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const member = { role: "member", name: "Fictional member", email: "member@example.invalid", active: true };
  const access = { state: "pending", apps: [{ id: "listing", roles: ["admin", "manager", "member"] }] };
  const documents = new Map([
    ["identity_users/fictional-user", { tenantId: "fictional-agency" }],
    ["identity_agencies/fictional-agency", { name: "Fictional Agency" }],
    ["identity_agencies/fictional-agency/members/fictional-user", member],
    ["agency_access/fictional-agency", access],
  ]);
  const db = memoryDb(documents);
  const auth = {
    verifySessionCookie: async () => ({ uid: "fictional-user", email: member.email, email_verified: true }),
  };
  const registry = createAppRegistry({ db, config: appRegistryFromEnv(env) });
  const controls = createAccessControl({ db, enabled: true, actor: (response) => response.locals.amsActor });
  const app = express();
  app.use(express.json());
  app.use(createIdentityRouter({
    auth, db, access: { view: controls.access }, connectedApps: async () => (await registry.read()).apps,
  }));
  app.use(createAppRegistryApi({
    registry, db, enabled: true,
    authorize: (request, response, next) =>
      request.headers.authorization === "Bearer controller" ? next() : response.status(404).json({ error: "not_found" }),
  }));
  app.use("/ams/session", rateLimit(requestLimitOptions(200)), createFirebaseAuthenticate({ auth, db }), controls.gate, (_request, response) => response.sendStatus(200));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const host = `http://127.0.0.1:${server.address().port}`;

  const grant = issueConnectedAppGrant({ app: "listing", user: "fictional-user", agency: "fictional-agency", role: "member" }, key, origin);
  const check = () => fetch(`${host}/identity/connected-apps/listing/authorization`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ grant }),
  });
  const session = { Authorization: `Bearer ${"x".repeat(40)}` };
  const freeAppIds = async () => (await (await fetch(`${host}/identity/me`, { headers: session })).json()).freeAppIds;
  const core = async () => (await fetch(`${host}/ams/session`, { headers: session })).status;
  const apps = (method = "GET", body) => fetch(`${host}/internal/access/v1/apps`, {
    method,
    headers: { authorization: "Bearer controller", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

  // Until a list is stored, AMS_APPS applies: no free app, so a pending agency gets nothing.
  assert.equal((await check()).status, 403);
  assert.deepEqual(await freeAppIds(), []);

  // The shape an outside console sends: no position, the flag set.
  const sent = {
    id: "listing", label: "Sample listing", url: "https://listing.example/",
    roles: ["admin", "manager", "member"], agencies: "listed", authorization: true, openWhilePending: true, entryLinks: true,
  };
  const put = await apps("PUT", { apps: [sent], expectedRevision: 0 });
  assert.equal(put.status, 200);
  assert.deepEqual((await put.json()).apps, [sent]);
  assert.deepEqual(documents.get("deployment_settings/connected_apps").apps, [sent]);
  assert.deepEqual((await (await apps()).json()).apps, [sent]);
  assert.deepEqual((await (await fetch(`${host}/internal/connected-apps`)).json()).apps, [sent]);

  // Honored from the stored list: open while pending, active or read-only; core stays gated.
  for (const state of ["pending", "active", "read_only"]) {
    access.state = state;
    controls.forget("fictional-agency");
    assert.deepEqual(await (await check()).json(), { access: "active", coreAccess: state }, state);
    assert.deepEqual(await freeAppIds(), ["listing"], state);
    assert.equal(await core(), state === "pending" ? 402 : 200, state);
  }
  // Suspension closes it, and so does the agency's own rule.
  access.state = "suspended";
  controls.forget("fictional-agency");
  assert.equal((await check()).status, 403);
  assert.deepEqual(await freeAppIds(), []);
  assert.equal(await core(), 402);
  access.state = "pending";
  access.apps = [{ id: "listing", roles: ["admin"] }];
  controls.forget("fictional-agency");
  assert.equal((await check()).status, 403);
  assert.deepEqual(await freeAppIds(), []);
  access.apps = [{ id: "listing", roles: ["member"] }];
  controls.forget("fictional-agency");
  assert.deepEqual(await freeAppIds(), ["listing"]);

  // The flag's earlier name is still accepted, and is read back under the current one.
  const { openWhilePending: _current, ...unflagged } = sent;
  const legacy = await apps("PUT", { apps: [{ ...unflagged, availableWithoutPlan: true }] });
  assert.equal(legacy.status, 200);
  assert.deepEqual((await legacy.json()).apps, [sent]);
  assert.deepEqual(documents.get("deployment_settings/connected_apps").apps, [sent]);
  assert.deepEqual(await freeAppIds(), ["listing"]);
  // Both names, disagreeing, are refused and change nothing.
  assert.equal((await apps("PUT", { apps: [{ ...sent, availableWithoutPlan: false }] })).status, 400);
  assert.deepEqual(documents.get("deployment_settings/connected_apps").apps, [sent]);

  // Clearing the flag at run time applies at once; a list without it reads as before.
  const { openWhilePending: _flag, ...withoutFlag } = sent;
  const cleared = await apps("PUT", { apps: [{ ...withoutFlag, openWhilePending: false }] });
  assert.equal(cleared.status, 200);
  assert.deepEqual((await cleared.json()).apps, [withoutFlag]);
  assert.deepEqual(documents.get("deployment_settings/connected_apps").apps, [withoutFlag]);
  assert.equal((await check()).status, 403);
  assert.deepEqual(await freeAppIds(), []);

  // A flag that isn't a boolean is refused and changes nothing.
  assert.equal((await apps("PUT", { apps: [{ ...sent, openWhilePending: "true" }] })).status, 400);
  assert.equal((await apps("PUT", { apps: [{ ...sent, entryLinks: false }] })).status, 400);
  assert.deepEqual(documents.get("deployment_settings/connected_apps").apps, [withoutFlag]);
});
