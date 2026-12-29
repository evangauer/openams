import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";
import { SqliteAmsRepository } from "../dist/sqlite-repository.js";
import { LocalAmsFiles } from "../dist/files.js";
import { AmsService } from "../dist/service.js";
import { PortalStore } from "../dist/portal-store.js";
import { createPortalRouter } from "../dist/portal-routes.js";
import { createAmsRouter } from "../dist/routes.js";

test("portal isolates accounts, projects only client fields, shares immutable files, persists conversations and revokes sessions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ams-portal-"));
  const repository = new SqliteAmsRepository(join(dir, "agency.sqlite"));
  const files = new LocalAmsFiles(join(dir, "files"));
  let clock = new Date();
  const store = new PortalStore(repository, () => clock);
  const member = {
    id: "staff",
    name: "Example Agent",
    email: "agent@example.test",
    role: "admin",
    active: true,
  };
  const members = async () => [member];
  const actor = {
    tenantId: "agency-a",
    userId: "staff",
    name: member.name,
    role: "admin",
  };
  const service = new AmsService({ repository, members });
  const create = async (kind, data, who = actor) => {
    const record = (
      await service.execute(who, {
        id: randomUUID(),
        action: "create",
        kind,
        data,
      })
    ).records[0];
    if (kind !== "policies") return record;
    return (
      await service.execute(who, {
        id: randomUUID(),
        action: "policy.issue",
        kind,
        recordId: record.id,
        expectedVersion: record.version,
        data: { sourceReference: "Fictional test declaration" },
      })
    ).records[0];
  };
  const account = await create("accounts", {
    name: "Example Workshop",
    email: "client@example.test",
    notes: "INTERNAL ACCOUNT NOTE",
  });
  const other = await create("accounts", {
    name: "Other Account",
    notes: "OTHER ACCOUNT SECRET",
  });
  const foreign = await create(
    "accounts",
    { name: "Another Agency" },
    { ...actor, tenantId: "agency-b" },
  );
  const makePolicy = (accountId) => ({
    accountId,
    number: randomUUID(),
    line: "General liability",
    carrier: "Fictional Carrier",
    effectiveDate: "2026-01-01",
    expirationDate: "2030-01-01",
    premiumCents: 10000,
    commissionBps: 1200,
    notes: "INTERNAL POLICY NOTE",
    coverages: [
      {
        name: "Liability",
        limit: "$1,000,000",
        notes: "INTERNAL COVERAGE NOTE",
      },
    ],
  });
  const policy = await create("policies", makePolicy(account.id));
  const otherPolicy = await create("policies", makePolicy(other.id));
  const deps = {
    store,
    repository,
    files,
    members,
    workspaceName: async () => "Example Agency",
  };
  const app = express();
  app.use(express.json({ limit: "300kb" }));
  app.use(createPortalRouter(deps));
  app.use(
    createAmsRouter({
      authenticate: (req, res, next) => {
        if (!["staff", "viewer", "foreign"].includes(req.headers.authorization))
          return res.status(401).json({ message: "Unauthorized" });
        next();
      },
      actor: (req) => ({
        ...actor,
        tenantId:
          req.headers.authorization === "foreign" ? "agency-b" : "agency-a",
        role: req.headers.authorization === "viewer" ? "viewer" : "admin",
      }),
      enabled: async () => true,
      repository: () => repository,
      files,
      members,
      workspaceName: deps.workspaceName,
      portal: deps,
    }),
  );
  app.use((error, _req, res, _next) =>
    res
      .status(error.status || 500)
      .json({ message: error.message, error: error.code }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    repository.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = (path, token, body) =>
    fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization:
          token.startsWith("staff") || ["viewer", "foreign"].includes(token)
            ? token
            : `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const post = async (path, token, body, status = 200) => {
    const res = await call(path, token, body);
    const value = await res.json();
    assert.equal(res.status, status, JSON.stringify(value));
    return value;
  };
  assert.equal((await call("/portal/snapshot", "missing")).status, 401);
  assert.equal((await call("/ams/portal/snapshot", "viewer")).status, 403);
  await post(
    "/ams/portal/invitations",
    "staff",
    { accountId: foreign.id, name: "Contact", email: "c@example.test" },
    404,
  );
  const invite = await post("/ams/portal/invitations", "staff", {
    accountId: account.id,
    name: "Example Client",
    email: "c@example.test",
  });
  const { token } = await post("/portal/session", "", { token: invite.token });
  await post("/portal/session", "", { token: invite.token }, 401);
  const read = await (await call("/portal/snapshot", token)).json();
  assert.deepEqual(
    read.accounts.map((a) => a.id),
    [account.id],
  );
  assert.deepEqual(
    read.policies.map((p) => p.id),
    [policy.id],
  );
  assert.equal(read.policies[0].recordUpdatedAt, policy.updatedAt);
  assert.ok(!Object.hasOwn(read.policies[0], "updatedBy"));
  assert.ok(!JSON.stringify(read).includes("INTERNAL"));
  assert.ok(!JSON.stringify(read).includes("commission"));
  assert.deepEqual(read.grants, []);
  assert.equal((await call("/ams/records/accounts", token)).status, 401);
  const input = {
    id: randomUUID(),
    kind: "change",
    title: "Update address",
    body: "Please update our mailing address.",
    policyId: policy.id,
  };
  await post(
    "/portal/requests",
    token,
    { ...input, policyId: otherPolicy.id },
    404,
  );
  await post("/portal/requests", token, { ...input, accountId: other.id }, 400);
  const request = await post("/portal/requests", token, input);
  const replay = await post("/portal/requests", token, input);
  assert.equal(request.id, replay.id);
  await post(
    "/portal/requests",
    token,
    { ...input, body: "Different payload" },
    409,
  );
  const otherInvite = await post("/ams/portal/invitations", "staff", {
    accountId: other.id,
    name: "Other Contact",
    email: "other@example.test",
  });
  const otherToken = (
    await post("/portal/session", "", { token: otherInvite.token })
  ).token;
  await post(
    `/portal/requests/${request.id}/reply`,
    otherToken,
    { id: randomUUID(), version: 1, body: "Foreign reply" },
    404,
  );
  const update = {
    id: randomUUID(),
    version: 1,
    body: "What is the new address?",
    ownerId: member.id,
    status: "waiting",
  };
  const updated = await post(
    `/ams/portal/requests/${request.id}/update`,
    "staff",
    update,
  );
  assert.equal(updated.status, "waiting");
  assert.equal(updated.version, 2);
  await post(`/ams/portal/requests/${request.id}/update`, "staff", update);
  await post(
    `/portal/requests/${request.id}/reply`,
    token,
    { id: randomUUID(), version: 1, body: "Stale" },
    409,
  );
  await post(
    `/ams/portal/requests/${request.id}/update`,
    "staff",
    { ...update, id: randomUUID(), version: 2, ownerId: "missing" },
    422,
  );
  const reply = await post(`/portal/requests/${request.id}/reply`, token, {
    id: randomUUID(),
    version: 2,
    body: "42 Example Street",
  });
  assert.equal(reply.status, "open");
  assert.equal(reply.version, 3);
  const races = await Promise.all(
    [1, 2].map((i) =>
      call(`/portal/requests/${request.id}/reply`, token, {
        id: randomUUID(),
        version: 3,
        body: `Concurrent reply ${i}`,
      }),
    ),
  );
  assert.deepEqual(races.map((r) => r.status).sort(), [200, 409]);
  const privateNote = {
    id: randomUUID(),
    version: 4,
    body: "PRIVATE STAFF CONVERSATION",
  };
  const withNote = await post(
    `/ams/portal/requests/${request.id}/notes`,
    "staff",
    privateNote,
  );
  assert.equal(withNote.version, 5);
  assert.equal(withNote.status, "open");
  assert.equal(withNote.messages.at(-1).audience, "internal");
  await post(`/ams/portal/requests/${request.id}/notes`, "staff", privateNote);
  await post(
    `/portal/requests/${request.id}/reply`,
    token,
    { id: randomUUID(), version: 5, body: "Client", internal: true },
    400,
  );
  assert.ok(
    !JSON.stringify(await post("/portal/requests", token, input)).includes(
      "PRIVATE STAFF",
    ),
  );
  const afterNote = await post(`/portal/requests/${request.id}/reply`, token, {
    id: randomUUID(),
    version: 5,
    body: "Thanks",
  });
  assert.ok(!JSON.stringify(afterNote).includes("PRIVATE STAFF"));
  const portalView = await (await call("/portal/snapshot", token)).json();
  assert.ok(!JSON.stringify(portalView).includes("PRIVATE STAFF"));
  const exported = await (await call("/portal/export", token)).json();
  assert.equal(exported.format, "openams-client-portal-v1");
  assert.equal(exported.accounts.length, 1);
  assert.ok(!JSON.stringify(exported).includes("PRIVATE STAFF"));
  assert.ok(!JSON.stringify(exported).includes("INTERNAL"));
  assert.equal(exported.grants, undefined);
  await post(
    `/ams/portal/requests/${request.id}/update`,
    "foreign",
    { ...update, id: randomUUID() },
    404,
  );
  const uploadId = randomUUID();
  const upload = await fetch(`${url}/portal/documents?id=${uploadId}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/octet-stream",
      "x-file-name": "example.txt",
    },
    body: "Fictional client upload",
  });
  const uploaded = await upload.json();
  assert.equal(upload.status, 200, JSON.stringify(uploaded));
  const download = await call(
    `/portal/documents/${uploaded.id}/content`,
    token,
  );
  assert.equal(download.status, 200);
  assert.equal(await download.text(), "Fictional client upload");
  assert.equal(
    (await call(`/portal/documents/${uploaded.id}/content`, otherToken)).status,
    404,
  );
  const clientDocs = await (await call("/portal/snapshot", token)).json();
  assert.equal(clientDocs.documents[0].id, uploaded.id);
  assert.ok(!JSON.stringify(clientDocs).includes("storageKey"));
  await post(`/ams/portal/documents/${uploaded.id}/share`, "staff", {
    shared: false,
  });
  assert.equal(
    (await call(`/portal/documents/${uploaded.id}/content`, token)).status,
    404,
  );
  assert.equal(
    (await (await call("/portal/snapshot", token)).json()).documents.length,
    0,
  );
  await post(
    `/ams/portal/documents/${uploaded.id}/share`,
    "foreign",
    { shared: true },
    404,
  );
  await post(`/ams/portal/documents/${uploaded.id}/share`, "staff", {
    shared: true,
  });
  const reopened = new SqliteAmsRepository(join(dir, "agency.sqlite"));
  const durableStore = new PortalStore(reopened);
  assert.equal((await durableStore.list(actor.tenantId, "requests")).length, 1);
  assert.equal((await durableStore.authenticate(token)).accountId, account.id);
  reopened.close();
  await post(
    `/ams/portal/invitations/${invite.grant.id}/revoke`,
    "foreign",
    {},
    404,
  );
  await post(`/ams/portal/invitations/${invite.grant.id}/revoke`, "staff", {});
  assert.equal((await call("/portal/snapshot", token)).status, 401);
  assert.equal(
    (await call(`/portal/documents/${uploaded.id}/content`, token)).status,
    401,
  );
  clock = new Date(clock.getTime() + 13 * 3600000);
  assert.equal((await call("/portal/snapshot", otherToken)).status, 401);
  const expires = await post("/ams/portal/invitations", "staff", {
    accountId: account.id,
    name: "Expiry Contact",
    email: "expires@example.test",
  });
  clock = new Date(clock.getTime() + 25 * 3600000);
  await post("/portal/session", "", { token: expires.token }, 401);
  const audit = await repository.exclusive((db) =>
    db.prepare("SELECT COUNT(*) AS count FROM ams_portal_audit").get(),
  );
  assert.ok(Number(audit.count) > 10);
});
