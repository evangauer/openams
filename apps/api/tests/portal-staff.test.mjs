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
    const at = new Date(Date.UTC(2023, 0, 1, 0, n)).toISOString();
    fixture(tenant, "documents", {
      ...a,
      kind: "documents",
      id,
      createdAt: at,
      updatedAt: at,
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
            {
              value: JSON.stringify(row),
              id: row.id,
              kind: "documents",
              accountId: row.data.accountId,
              recentAt: row.updatedAt,
              status: "",
            },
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
  const person = {
    accountId: a.id,
    name: "Example Reissue",
    email: "reissue@example.test",
  };
  const invite = async (input) => {
    const res = await call("portal/invitations", { body: input });
    const result = await res.json();
    assert.equal(res.status, 200, JSON.stringify(result));
    return result;
  };
  const issued = await invite(person);
  const pending = await store.grantPage(tenant, { email: person.email });
  assert.equal(pending.items[0].state, "pending");
  const reissue = { ...person, reissueGrantId: issued.grant.id };
  assert.equal(
    (await call("portal/invitations", { body: reissue })).status,
    409,
  );
  const past = "2021-01-01T00:00:00.000Z";
  if (db) {
    await db
      .doc(`portal_agencies/${tenant}/grants/${issued.grant.id}`)
      .update({ inviteExpiresAt: past });
  } else {
    await repository.exclusive((sql) =>
      sql
        .prepare(
          "UPDATE ams_portal_tokens SET expires=? WHERE tenant=? AND grant_id=? AND kind='invite'",
        )
        .run(past, tenant, issued.grant.id),
    );
  }
  const results = await Promise.all([
    call("portal/invitations", { body: reissue }),
    call("portal/invitations", { body: reissue }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const states = await store.grantPage(tenant, { email: person.email });
  assert.deepEqual(states.items.map((g) => g.state).sort(), [
    "pending",
    "revoked",
  ]);
  const token = await backend.session(
    { ...person, email: "accepted@example.test" },
    { invite, exchange: (token) => store.exchange(token) },
  );
  const accepted = await store.authenticate(token);
  const acceptedRows = await store.grantPage(tenant, { email: accepted.email });
  assert.equal(acceptedRows.items[0].state, "accepted");
  assert.deepEqual(lists, ["accounts"]);
  const requests = [];
  for (let i = 0; i < 13; i++) {
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
    const request = {
      id: randomUUID(),
      accountId: a.id,
      clientName: person.name,
      kind: "change",
      title: "Fictional service request",
      body: "Please update our mailing address.",
      policyId: null,
      status: "open",
      ownerId: null,
      version: 1,
      createdAt: at,
      updatedAt: at,
      messages: [],
    };
    requests.push(await store.create(tenant, accepted.id, request));
  }
  const inbox = await (await call("portal/sections/inbox")).json();
  assert.deepEqual(
    inbox.requests.map((r) => r.id),
    requests
      .slice(1)
      .reverse()
      .map((r) => r.id),
  );
  assert.ok(
    inbox.requests.every((r) => r.body === "" && r.messages.length === 0),
  );
  const detailPath = `portal/sections/inbox?requestId=${requests[0].id}`;
  const detail = await (await call(detailPath)).json();
  assert.deepEqual(
    detail.requests.map((r) => r.id),
    [requests[0].id],
  );
  assert.equal(detail.requests[0].body, requests[0].body);
  assert.equal(
    (await call(detailPath, { headers: { "x-other": "1" } })).status,
    404,
  );
  const nextInbox = await (
    await call(
      `portal/sections/inbox?cursor=${encodeURIComponent(inbox.nextCursor)}`,
    )
  ).json();
  assert.deepEqual(
    nextInbox.requests.map((r) => r.id),
    [requests[0].id],
  );
  assert.equal(nextInbox.nextCursor, null);
  if (db) {
    // The hosted store's first requests have no sort key. They get a page of their own
    // after the others, and only then.
    const early = { ...requests[0], id: randomUUID(), title: "Early request" };
    await db
      .doc(`portal_agencies/${tenant}/requests/${early.id}`)
      .create({ accountId: a.id, value: JSON.stringify(early) });
    const found = [];
    let next = inbox.nextCursor;
    while (next) {
      const page = await call(
        `portal/sections/inbox?${new URLSearchParams({ cursor: next })}`,
      );
      const { requests: rows, nextCursor } = await page.json();
      found.push(...rows.map((r) => r.id));
      next = nextCursor;
    }
    assert.deepEqual(found, [requests[0].id, early.id]);
  }
  // The files page lists the latest first, a page at a time, for one account or all.
  const files25 = async (query = "") => {
    const page = await (
      await call(`portal/sections/documents?${new URLSearchParams(query)}`)
    ).json();
    return { ids: page.documents.map((d) => d.id), next: page.nextCursor };
  };
  const latest = (from) => Array.from({ length: 25 }, (_, n) => `doc-${from - n}`);
  const docs = await files25();
  assert.deepEqual(docs.ids, latest(1000));
  assert.deepEqual((await files25({ cursor: docs.next })).ids, latest(975));
  const ofAccount = await files25({ accountId: a.id });
  assert.deepEqual(ofAccount.ids, latest(1000));
  assert.deepEqual(
    (await files25({ accountId: a.id, cursor: ofAccount.next })).ids,
    latest(975),
  );
  assert.deepEqual(await files25({ accountId: b.id }), { ids: [], next: null });
  // The self-service page opens on accounts whose clients can sign in now, without
  // naming the contacts: ended and expired access doesn't count.
  const selfService = async (headers) => {
    const page = await (
      await call("portal/sections/selfservice", { headers })
    ).json();
    assert.deepEqual(page.grants, []);
    assert.equal(page.nextCursor, null);
    return page.accounts.map((x) => x.id);
  };
  assert.deepEqual(await selfService({ "x-role": "member" }), [a.id]);
  for (const { id, revokedAt } of [...states.items, ...acceptedRows.items])
    if (!revokedAt) await store.revoke(tenant, actor.userId, id);
  assert.deepEqual(await selfService(), []);
});
