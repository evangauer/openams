import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import express from "express";
import { AmsService } from "../dist/service.js";
import { createAmsRouter } from "../dist/routes.js";
import { portalBackend } from "./support/portal-backend.mjs";

test("staff look up and withdraw account access independently of large agency lists", async (t) => {
  const backend = await portalBackend();
  const { tenant, store, repository, files, db } = backend;
  t.after(backend.close);
  const other = randomUUID();
  const members = async () => [];
  const actor = {
    tenantId: tenant,
    userId: "manager",
    name: "Example Manager",
    role: "manager",
  };
  const service = new AmsService({ repository, members });
  const account = async (tenantId) =>
    (
      await service.execute(
        { ...actor, tenantId },
        {
          id: randomUUID(),
          action: "create",
          kind: "accounts",
          data: { name: "Fictional Workshop" },
        },
      )
    ).records[0];
  const a = await account(tenant);
  const b = await account(other);
  const email = "contact@example.test";
  const baseline = {
    id: "history",
    accountId: a.id,
    email,
    name: "Example Contact",
    createdAt: "2022-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    revokedAt: null,
  };
  const writes = [];
  function fixture(tenantId, kind, row) {
    writes.push({ tenantId, kind, row });
  }
  for (let n = 0; n < 1001; n++) {
    const id = `doc-${n}`;
    fixture(tenant, "documents", {
      ...a,
      kind: "documents",
      id,
      data: {
        accountId: a.id,
        name: `Example ${n}.txt`,
        category: "other",
        bytes: 7,
      },
    });
  }
  for (let n = 0; n < 501; n++) {
    fixture(tenant, "grants", {
      ...baseline,
      id: `old-${n}`,
      email: `history-${n}@example.test`,
      revokedAt: baseline.createdAt,
    });
  }
  fixture(tenant, "grants", { ...baseline, id: "zz-expired-invite" });
  fixture(tenant, "grants", {
    ...baseline,
    id: "zz-expired-grant",
    expiresAt: "2022-02-01T00:00:00.000Z",
  });
  fixture(other, "grants", { ...baseline, id: "other", accountId: b.id });
  if (db) {
    for (let start = 0; start < writes.length; start += 300) {
      const batch = db.batch();
      for (const { tenantId, kind, row } of writes.slice(start, start + 300)) {
        if (kind === "grants")
          batch.create(db.doc(`portal_agencies/${tenantId}/grants/${row.id}`), {
            value: JSON.stringify(row),
            accountId: row.accountId,
            principalKey: null,
          });
        else
          batch.create(
            db.doc(`tenants/${tenantId}/kinds/documents/records/i_${row.id}`),
            { value: JSON.stringify(row), id: row.id, kind: "documents" },
          );
      }
      await batch.commit();
    }
  } else {
    await repository.exclusive((sql) => {
      const record = sql.prepare("INSERT INTO ams_records VALUES(?,?,?,?)");
      const grant = sql.prepare("INSERT INTO ams_portal VALUES(?,?,?,?)");
      for (const { tenantId, kind, row } of writes)
        (kind === "grants" ? grant : record).run(
          tenantId,
          kind,
          row.id,
          JSON.stringify(row),
        );
    });
  }
  const originalList = repository.list.bind(repository);
  const lists = [];
  repository.list = (t, k, q) => {
    lists.push(k);
    return originalList(t, k, q);
  };
  const deps = {
    ...backend.deps,
    store,
    repository,
    files,
    members,
    workspaceName: async () => "Fictional Workshop",
  };
  const app = express();
  app.use(express.json());
  app.use(
    createAmsRouter({
      authenticate: (req, res, next) => next(),
      actor: (req) => ({
        ...actor,
        role: req.header("x-role") ?? "manager",
        tenantId: req.header("x-other") ? other : tenant,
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
    res.status(error.status || 500).json({ message: error.message }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => new Promise((r) => server.close(r)));
  const call = async (path, { body, headers } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}/ams/${path}`, {
      headers: { "content-type": "application/json", ...headers },
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
    });
  assert.equal((await (await call("session")).json()).portalEnabled, true);
  const accounts = await (
    await call("portal/sections/accounts?query=Workshop")
  ).json();
  assert.deepEqual(
    accounts.accounts.map((x) => x.id),
    [a.id],
  );
  const hits = [];
  let cursor;
  do {
    const query = new URLSearchParams({
      email: email.toUpperCase(),
      ...(cursor ? { cursor } : {}),
    });
    const response = await call(`portal/sections/access?${query}`);
    const page = await response.json();
    assert.equal(response.status, 200, JSON.stringify(page));
    hits.push(...page.grants);
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(hits.map((x) => x.state).sort(), [
    "grant_expired",
    "invite_expired",
  ]);
  assert.deepEqual(lists, ["accounts"]);
  const filter = `portal/sections/access?accountId=${a.id}`;
  const first = await (await call(filter)).json();
  assert.ok(first.nextCursor);
  assert.equal(first.grants.length, 50);
  const second = await (
    await call(filter + "&cursor=" + encodeURIComponent(first.nextCursor))
  ).json();
  assert.ok(
    second.grants.every((g) => !first.grants.some((f) => f.id === g.id)),
  );
  const target = hits[0].id;
  const revoke = `portal/invitations/${target}/revoke`;
  assert.equal(
    (await call("portal/sections/access", { headers: { "x-role": "member" } }))
      .status,
    403,
  );
  assert.equal(
    (
      await call("portal/invitations", {
        body: { accountId: a.id, name: "Example", email },
        headers: { "x-role": "member" },
      })
    ).status,
    403,
  );
  assert.equal(
    (await call(revoke, { body: {}, headers: { "x-role": "member" } })).status,
    403,
  );
  assert.equal(
    (await call(revoke, { body: {}, headers: { "x-other": "1" } })).status,
    404,
  );
  assert.equal((await call(revoke, { body: {} })).status, 200);
  assert.deepEqual(lists, ["accounts"]);
  const docs = await (await call("portal/sections/documents")).json();
  assert.equal(docs.documents.length, 25);
  assert.ok(docs.nextCursor);
});
