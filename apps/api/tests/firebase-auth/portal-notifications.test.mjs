import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import express from "express";
import { FirestorePortal } from "../../dist/firebase/firestore-portal.js";
import { FirestorePortalOutbox } from "../../dist/firebase/portal-outbox.js";
import {
  portalMailSecrets,
  PortalMailFailure,
} from "../../dist/portal-mail.js";
import { mountPortalTeamRoutes } from "../../dist/portal-routes.js";

process.env.OPENAMS_PORTAL_TEST = "hosted";
const { portalBackend } = await import("../support/portal-backend.mjs");

test("only agency admins can choose unassigned recipients, even before publication", async (t) => {
  const { tenant, store, deps, db, close } = await portalBackend();
  t.after(close);
  const other = randomUUID();
  const actor = {
    tenantId: tenant,
    userId: "admin",
    role: "admin",
    name: "Admin",
  };
  let access = "active";
  const app = express();
  app.use(express.json());
  mountPortalTeamRoutes(
    app,
    {
      ...deps,
      store,
      hosted: { ...deps.hosted, access: async () => access },
      members: async (id) => {
        const roles =
          id === tenant
            ? ["admin", "member", "manager", "viewer", "accountant", "inactive"]
            : ["outside"];
        return roles.map((role) => ({
          id: role,
          name: role,
          email: role + "@example.test",
          role: ["outside", "inactive"].includes(role) ? "member" : role,
          active: role !== "inactive",
        }));
      },
    },
    () => actor,
  );
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.code }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port + "/ams/portal/";
  const settings = () => fetch(base + "sections/settings");
  const save = (unassignedMemberIds, extra = {}) =>
    fetch(base + "notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 0, unassignedMemberIds, ...extra }),
    });
  for (actor.role of ["member", "manager", "viewer", "accountant"]) {
    assert.equal((await settings()).status, 403);
    assert.equal((await save(["member"])).status, 403);
  }
  actor.role = "admin";
  const { notifications } = await (await settings()).json();
  assert.deepEqual(notifications.settings, {
    version: 0,
    unassignedMemberIds: null,
  });
  assert.equal(notifications.mailEnabled, false);
  assert.deepEqual(
    notifications.members.map((m) => m.id),
    ["admin", "member", "manager"],
  );
  for (const id of ["outside", "viewer", "inactive", "accountant"])
    assert.equal((await save(["admin", id])).status, 422);
  for (const ids of [
    [],
    ["member", "member"],
    ["other@example.test"],
    Array.from({ length: 101 }, (_, i) => "m" + i),
  ])
    assert.equal((await save(ids)).status, 400);
  assert.equal((await save(null, { tenantId: other })).status, 400);
  access = "read_only";
  assert.equal((await save(["admin"])).status, 403);
  access = "active";
  const results = await Promise.all([save(["member"]), save(["member"])]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual((await (await settings()).json()).notifications.settings, {
    version: 1,
    unassignedMemberIds: ["member"],
  });
  const audit = await db
    .collection("portal_agencies")
    .doc(tenant)
    .collection("audit")
    .where("action", "==", "notifications_updated")
    .get();
  assert.equal(audit.size, 1);
  assert.equal(audit.docs[0].get("actor"), actor.userId);
  assert.ok(
    !JSON.stringify(await (await fetch(base + "brand")).json()).includes(
      "unassignedMemberIds",
    ),
  );
  assert.ok(
    !JSON.stringify(
      await (await fetch(base + "sections/delivery")).json(),
    ).includes("member@example.test"),
  );
  actor.tenantId = other;
  assert.deepEqual((await (await settings()).json()).notifications.settings, {
    version: 0,
    unassignedMemberIds: null,
  });
  assert.equal((await save(["outside"])).status, 200);
  assert.equal(await store.get(other), null);
  assert.deepEqual((await store.notifications(tenant)).unassignedMemberIds, [
    "member",
  ]);
});

test("the worker respects assignments and rechecks private selections on retries", async (t) => {
  const { db, tenant, store, close } = await portalBackend();
  t.after(close);
  const team = [
    { id: "a", email: "a@example.test", active: true, role: "admin" },
    { id: "b", email: "b@example.test", active: true, role: "member" },
    { id: "c", email: "c@example.test", active: true, role: "manager" },
    { id: "d", email: "d@example.test", active: true, role: "viewer" },
  ];
  const sent = [];
  let now = new Date();
  let retry = false;
  const outbox = new FirestorePortalOutbox(db, {
    origin: "https://portal.example",
    now: () => now,
    secrets: portalMailSecrets(randomBytes(32).toString("base64")),
    enabled: async () => true,
    accountActive: async () => true,
    members: async () => team,
    memberActive: async () => true,
    send: async ({ to }) => {
      sent.push(to);
      if (retry) throw new PortalMailFailure("retry");
    },
  });
  const { grant } = await store.invite(tenant, "a", {
    name: "Example Contact",
    email: "person@example.test",
    accountId: "account",
  });
  const client = new FirestorePortal(db, {}, () => now, { outbox });
  const create = (ownerId = null) =>
    client.create(tenant, grant.id, {
      id: randomUUID(),
      accountId: grant.accountId,
      ownerId,
      kind: "message",
      title: "Help",
      body: "Please call",
      status: "open",
      messages: [],
      version: 1,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
  async function expectMail(...ids) {
    await outbox.run([tenant]);
    assert.deepEqual(
      sent.splice(0).sort(),
      ids.map((id) => id + "@example.test"),
    );
  }
  await create();
  await expectMail("a", "b", "c");
  await store.saveNotifications(tenant, "a", {
    version: 0,
    unassignedMemberIds: ["a", "c"],
  });
  await store.save(tenant, "a", {
    ...(await store.get(tenant)),
    shortName: "Oak",
  });
  await create();
  await expectMail("a", "c");
  await create("b");
  await expectMail("b");
  team[0].active = false;
  team[2].role = "viewer";
  await create();
  await expectMail();
  team[0].active = true;
  await create("c");
  await expectMail("a");
  retry = true;
  const queued = await create();
  await expectMail("a");
  retry = false;
  await store.saveNotifications(tenant, "a", {
    version: 1,
    unassignedMemberIds: ["b"],
  });
  now = new Date(now.getTime() + 61000);
  await expectMail();
  assert.equal(
    (await outbox.list(tenant)).find((d) => d.requestId === queued.id).state,
    "cancelled",
  );
  await create();
  await expectMail("b");
  await store.saveNotifications(tenant, "a", {
    version: 2,
    unassignedMemberIds: null,
  });
  await create();
  await expectMail("a", "b");
});
