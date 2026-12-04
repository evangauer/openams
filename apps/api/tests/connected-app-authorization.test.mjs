import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { issueConnectedAppGrant } from "@openams/contracts/connected-app-grant";
import { createAccessControl } from "../dist/firebase/external-access.js";
import { createFirebaseAuthenticate, createIdentityRouter } from "../dist/firebase/identity.js";
import { requestLimitOptions } from "../dist/firebase/rate-limit.js";

test("a connected app grant tracks current membership and agency access", async (t) => {
  const origin = "https://workspace.example";
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const entry = { id: "sample-app", label: "Sample app", url: "https://tool.example", authorization: true };
  const config = { AMS_APP_URL: origin, AMS_APPS_SIGNING_KEY: key, AMS_APPS: JSON.stringify([entry]) };
  const previous = Object.fromEntries(Object.keys(config).map((name) => [name, process.env[name]]));
  Object.assign(process.env, config);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const member = { role: "member", name: "Fictional member", email: "member@example.invalid", active: true };
  const access = { state: "active" };
  const documents = new Map([
    ["identity_users/fictional-user", { tenantId: "fictional-agency" }],
    ["identity_agencies/fictional-agency", { name: "Fictional Agency" }],
    ["identity_agencies/fictional-agency/members/fictional-user", member],
    ["agency_access/fictional-agency", access],
  ]);
  const ref = (path) => ({
    collection: (segment) => ref(`${path}/${segment}`),
    doc: (segment) => ref(`${path}/${segment}`),
    limit: () => ref(path),
    where: () => ({ where: () => ({ get: async () => ({ docs: [] }) }) }),
    get: async () => ({
      exists: documents.has(path),
      data: () => documents.get(path),
      get: (field) => documents.get(path)?.[field],
    }),
  });
  const db = { collection: ref };
  const auth = {
    verifySessionCookie: async () => ({ uid: "fictional-user", email: member.email, email_verified: true }),
  };
  const controls = createAccessControl({ db, enabled: true, actor: (response) => response.locals.amsActor });
  const app = express();
  app.use(express.json());
  app.use(createIdentityRouter({ auth, db, access: { view: controls.access } }));
  app.use("/ams/session", rateLimit(requestLimitOptions(200)), createFirebaseAuthenticate({ auth, db }), controls.gate, (_request, response) => response.sendStatus(200));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/identity/connected-apps`;
  const grant = issueConnectedAppGrant({
    app: entry.id, user: "fictional-user", agency: "fictional-agency", role: "member",
  }, key, origin);
  const call = (appId = entry.id, value = grant) => fetch(`${url}/${appId}/authorization`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ grant: value }),
  });

  assert.deepEqual(await (await call()).json(), { access: "active" });
  access.state = "read_only";
  assert.deepEqual(await (await call()).json(), { access: "read_only" });
  access.state = "pending";
  assert.equal((await call()).status, 403);
  access.state = "suspended";
  assert.equal((await call()).status, 403);
  access.state = "active";
  member.active = false;
  assert.equal((await call()).status, 403);
  member.active = true;
  member.role = "viewer";
  assert.equal((await call()).status, 403);
  assert.equal((await call(entry.id, grant + "x")).status, 401);
  member.role = "member";
  assert.equal((await call()).status, 200);

  // A grant for another agency is refused, even with a valid signature.
  const otherAgency = issueConnectedAppGrant({
    app: entry.id, user: "fictional-user", agency: "other-agency", role: "member",
  }, key, origin);
  assert.equal((await call(entry.id, otherAgency)).status, 403);

  // The agency's own rules apply at once: narrowing the app's roles, or no rule for a listed app.
  access.apps = [{ id: entry.id, roles: ["admin"] }];
  assert.equal((await call()).status, 403);
  access.apps = [{ id: entry.id, roles: ["member"] }];
  assert.equal((await call()).status, 200);
  access.apps = [{ id: entry.id, roles: ["superuser"] }];
  assert.equal((await call()).status, 403, "unreadable rules turn the app off");
  delete access.apps;
  process.env.AMS_APPS = JSON.stringify([{ ...entry, agencies: "listed" }]);
  assert.equal((await call()).status, 403);
  access.apps = [{ id: entry.id, roles: ["member"] }];
  assert.equal((await call()).status, 200);
  delete access.apps;
  process.env.AMS_APPS = JSON.stringify([entry]);

  // Free access applies only to the registered app and its eligible roles.
  const host = new URL(url).origin;
  const request = (path, method = "GET") => fetch(host + path, {
    method, headers: { Authorization: `Bearer ${"x".repeat(40)}` },
  });
  process.env.AMS_APPS = JSON.stringify([{ ...entry, availableWithoutPlan: true, agencies: "listed" }]);
  access.apps = [{ id: entry.id, roles: ["member"] }];
  for (const state of ["pending", "read_only", "active", "suspended"]) {
    access.state = state;
    const live = await call();
    if (state === "suspended") assert.equal(live.status, 403);
    else assert.deepEqual(await live.json(), { access: "active", coreAccess: state });
    const identity = await (await request("/identity/me")).json();
    assert.deepEqual(identity.freeAppIds, state === "suspended" ? [] : [entry.id]);
    assert.equal((await request("/ams/session")).status, ["pending", "suspended"].includes(state) ? 402 : 200);
    assert.equal((await request("/ams/session", "POST")).status, state === "active" ? 200 : 402);
  }
  access.state = "pending";
  access.apps = [{ id: entry.id, roles: ["admin"] }];
  assert.equal((await call()).status, 403);
  assert.deepEqual((await (await request("/identity/me")).json()).freeAppIds, []);
  access.apps = [{ id: entry.id, roles: ["member"] }];
  member.active = false;
  assert.equal((await call()).status, 403);
  member.active = true;
  member.role = "manager";
  assert.equal((await call()).status, 403);
  member.role = "member";
  // Switching to a different agency leaves the grant bound to its original agency.
  documents.set("identity_users/fictional-user", {
    activeTenantId: "another-agency", tenantId: "another-agency",
    tenantIds: ["fictional-agency", "another-agency"],
  });
  assert.deepEqual(await (await call()).json(), { access: "active", coreAccess: "pending" });
  access.state = "active";
  delete access.apps;
  process.env.AMS_APPS = JSON.stringify([entry]);

  // The same key with escaped newlines (as some secret stores deliver it) derives the same grant key.
  process.env.AMS_APPS_SIGNING_KEY = key.replace(/\n/g, "\\n");
  assert.equal((await call()).status, 200);
  process.env.AMS_APPS_SIGNING_KEY = key;

  process.env.AMS_APPS = JSON.stringify([{ ...entry, authorization: undefined }]);
  assert.equal((await call()).status, 404);
  delete process.env.AMS_APPS;
  assert.equal((await call()).status, 404);
});
