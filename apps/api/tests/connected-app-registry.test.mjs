// The deployment's connected-app list: AMS_APPS by default, or set at run time by the
// external access caller when AMS_APPS_SOURCE=external. Fictional origins only.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { appRegistryFromEnv, createAppRegistry, createAppRegistryApi } from "../dist/firebase/connected-app-registry.js";

const entry = { id: "sample-app", label: "Sample app", url: "https://tool.example/work" };
const base = { AMS_APP_URL: "https://workspace.example", AMS_APPS_SIGNING_KEY: "fixture", AMS_ACCESS_CONTROL: "external" };

/** Just enough of Firestore for one document and a transaction on it. */
function memoryDb() {
  const documents = new Map();
  const ref = (path) => ({
    path,
    collection: (segment) => ref(`${path}/${segment}`),
    doc: (segment) => ref(`${path}/${segment}`),
    get: async () => snapshot(path),
  });
  const snapshot = (path) => ({
    exists: documents.has(path),
    data: () => documents.get(path),
    get: (field) => documents.get(path)?.[field],
  });
  return {
    documents,
    collection: (name) => ref(name),
    runTransaction: async (work) => work({
      get: async (target) => snapshot(target.path),
      set: (target, value) => documents.set(target.path, value),
    }),
  };
}

async function serve(t, env, enabled = true) {
  const db = memoryDb();
  const registry = createAppRegistry({ db, config: appRegistryFromEnv(env) });
  const app = express();
  app.use(express.json());
  app.use(createAppRegistryApi({
    registry, db, enabled,
    authorize: (request, response, next) =>
      request.headers.authorization === "Bearer controller" ? next() : response.status(404).json({ error: "not_found" }),
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = "GET", body, bearer = "controller" } = {}) => fetch(`${url}${path}`, {
    method,
    headers: { authorization: `Bearer ${bearer}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { db, registry, call };
}

test("the settings are checked at startup", () => {
  assert.equal(appRegistryFromEnv({}).external, false);
  assert.deepEqual(appRegistryFromEnv({}).environment, []);
  assert.throws(() => appRegistryFromEnv({ AMS_APPS: "[{}]", AMS_APP_URL: base.AMS_APP_URL }));
  for (const missing of Object.keys(base)) {
    const env = { ...base, AMS_APPS_SOURCE: "external" };
    delete env[missing];
    assert.throws(() => appRegistryFromEnv(env), new RegExp(missing), missing);
  }
  assert.equal(appRegistryFromEnv({ ...base, AMS_APPS_SOURCE: " External " }).external, true);
});

test("without AMS_APPS_SOURCE=external the list is AMS_APPS and can't be set", async (t) => {
  const { call, db } = await serve(t, { ...base, AMS_APPS: JSON.stringify([entry]) });
  const read = await (await call("/internal/access/v1/apps")).json();
  assert.equal(read.managed, false);
  assert.equal(read.revision, 0);
  assert.equal(read.apps[0].id, "sample-app");
  assert.equal("origin" in read.apps[0], false);
  const refused = await call("/internal/access/v1/apps", { method: "PUT", body: { apps: [] } });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, "apps_not_managed");
  assert.equal(db.documents.size, 0);
  assert.equal((await (await call("/internal/connected-apps")).json()).apps[0].id, "sample-app");
});

test("only the access caller reaches the list, and only with access control on", async (t) => {
  const on = await serve(t, { ...base, AMS_APPS_SOURCE: "external" });
  for (const method of ["GET", "PUT"])
    assert.equal((await on.call("/internal/access/v1/apps", { method, body: method === "PUT" ? { apps: [] } : undefined, bearer: "stranger" })).status, 404);
  const off = await serve(t, { ...base, AMS_APPS_SOURCE: "external" }, false);
  assert.equal((await off.call("/internal/access/v1/apps")).status, 404);
  assert.equal((await off.call("/internal/access/v1/apps", { method: "PUT", body: { apps: [] } })).status, 404);
});

test("an outside system replaces the list at run time", async (t) => {
  const { call, registry, db } = await serve(t, { ...base, AMS_APPS_SOURCE: "external", AMS_APPS: JSON.stringify([entry]) });
  const put = (body) => call("/internal/access/v1/apps", { method: "PUT", body });
  // Until a list is stored, AMS_APPS applies.
  assert.deepEqual((await registry.read()).apps.map((app) => app.id), ["sample-app"]);
  const before = await (await call("/internal/access/v1/apps")).json();
  assert.deepEqual([before.managed, before.revision], [true, 0]);

  const second = { id: "second-app", label: "Second", url: "https://second.example/", roles: ["admin"], agencies: "listed", authorization: true, position: 2 };
  const set = await put({ apps: [entry, second], expectedRevision: 0 });
  assert.equal(set.status, 200);
  const stored = await set.json();
  assert.equal(stored.revision, 1);
  assert.deepEqual(stored.apps[1], second);
  // Applies at once on this instance, with the origin worked out here.
  const now = await registry.read();
  assert.deepEqual(now.apps.map((app) => app.origin), ["https://tool.example", "https://second.example"]);
  assert.deepEqual((await (await call("/internal/connected-apps")).json()).apps.map((app) => app.id), ["sample-app", "second-app"]);

  // A stale writer is refused; nothing changes.
  const stale = await put({ apps: [], expectedRevision: 0 });
  assert.equal(stale.status, 409);
  assert.deepEqual([(await stale.json()).revision, (await registry.read(true)).apps.length], [1, 2]);

  // An empty list is a list: it replaces AMS_APPS with no apps.
  assert.equal((await put({ apps: [] })).status, 200);
  assert.deepEqual((await registry.read(true)), { apps: [], revision: 2 });

  const bad = [
    {}, { apps: null }, { apps: [entry], extra: 1 }, { apps: [entry, entry] },
    { apps: [{ ...entry, url: "https://workspace.example/board" }] },
    { apps: [{ ...entry, url: "http://tool.example/" }] },
    { apps: [{ ...entry, url: "https://tool.example/?next=1" }] },
    { apps: [{ ...entry, roles: ["owner"] }] },
    { apps: [{ ...entry, id: "Sample" }] },
    { apps: Array.from({ length: 9 }, (_, i) => ({ ...entry, id: `app-${i}` })) },
    { apps: [entry], expectedRevision: -1 },
  ];
  for (const body of bad) assert.equal((await put(body)).status, 400, JSON.stringify(body));
  assert.equal((await registry.read(true)).revision, 2);

  // A preview with a tagline, highlights, a framed page and its own button is stored and
  // read back exactly as sent; a preview OpenAMS would refuse changes nothing.
  const preview = {
    description: "A sample description.", tagline: "Sample tagline", highlights: ["One sample point.", "Another sample point."],
    embedUrl: "https://media.example/walkthrough", action: { label: "Turn on Sample app", url: "https://tool.example/start" },
    demoUrl: "https://demo.example/tour",
  };
  const withPreview = await put({ apps: [{ ...entry, preview }] });
  assert.equal(withPreview.status, 200);
  assert.deepEqual((await withPreview.json()).apps[0].preview, preview);
  assert.deepEqual((await (await call("/internal/access/v1/apps")).json()).apps[0].preview, preview);
  assert.deepEqual((await registry.read(true)).apps[0].preview, preview);
  const revision = (await registry.read(true)).revision;
  for (const refused of [
    { tagline: "x".repeat(41) }, { highlights: [] }, { highlights: ["x".repeat(81)] }, { highlights: ["1", "2", "3", "4", "5"] },
    { embedUrl: "http://media.example/walkthrough" }, { embedUrl: "https://media.example/walkthrough#t=1" },
    { embedUrl: "https://workspace.example/demo" }, { action: { label: "Go", url: "http://tool.example/" } },
    { action: { label: "Go", url: "https://tool.example/", extra: 1 } }, { unknown: true },
  ]) {
    const response = await put({ apps: [{ ...entry, preview: { ...preview, ...refused } }] });
    assert.equal(response.status, 400, JSON.stringify(refused));
  }
  assert.equal((await registry.read(true)).revision, revision);
  assert.equal((await put({ apps: [], expectedRevision: revision })).status, 200);

  // A stored list that no longer reads turns every app off until it is replaced.
  db.documents.set("deployment_settings/connected_apps", { apps: [{ id: "sample-app" }], revision: 5 });
  assert.deepEqual(await registry.read(true), { apps: [], revision: 5, unavailable: true });
  assert.equal((await (await call("/internal/access/v1/apps")).json()).unavailable, true);
  assert.equal((await put({ apps: [entry], expectedRevision: 5 })).status, 200);
  assert.equal((await registry.read()).unavailable, undefined);
});
