import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import express from "express";
import {
  backend,
  openRepository,
  openFiles,
  firebaseServices,
} from "./support/backend.mjs";
import { createAmsRouter } from "../dist/routes.js";
import {
  SqliteAccessKeyStore,
  FirestoreAccessKeyStore,
  MAX_ACCESS_KEYS,
} from "../dist/access-key-store.js";
import { AmsError } from "../dist/repository.js";
import { fileHash } from "../dist/files.js";
import {
  createLocalBackup,
  restoreLocalBackup,
} from "../../../scripts/backup.mjs";

const MODERN = "2026-07-28";
const READ_TOOLS = [
  "whoami",
  "describe_kind",
  "list_records",
  "get_record",
  "validate_import",
];
const WRITE_TOOLS = [
  "apply_import",
  "create_record",
  "update_record",
  "record_action",
];

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "access-keys-"));
  const repository = openRepository(join(root, "agency.sqlite"));
  const store =
    backend === "sqlite"
      ? new SqliteAccessKeyStore(repository)
      : new FirestoreAccessKeyStore((await firebaseServices()).firestore);
  const tenantId = "fictional_" + randomUUID().replaceAll("-", ""),
    other = "other_" + randomUUID().replaceAll("-", "");
  const members = [
    { id: "lead", name: "Test Manager", email: "lead@agency.example", role: "manager", active: true },
    { id: "staff", name: "Test Member", email: "staff@agency.example", role: "member", active: true },
  ];
  const state = { demo: false, enabled: true, refuse: null, admitted: [], guarded: [] };
  const app = express();
  app.use(express.json({ limit: "300kb" }));
  app.use(
    createAmsRouter({
      authenticate(req, res, next) {
        const member = members.find((m) => m.id === req.get("x-test-user"));
        if (!member) return res.sendStatus(401);
        res.locals.amsActor = {
          tenantId: req.get("x-test-agency") ?? tenantId,
          userId: member.id,
          name: member.name,
          role: member.role,
        };
        next();
      },
      actor: (req) => req.res.locals.amsActor,
      members: async () => members,
      enabled: async () => state.enabled,
      repository: () => repository,
      files: openFiles(join(root, "files")),
      workspaceName: async () => "Fixture Agency",
      timeZone: async () => "America/Chicago",
      demo: { info: () => (state.demo ? {} : null) },
      accessKeys: {
        store,
        guard(_req, res, next) {
          state.guarded.push(res.locals.amsActor.tenantId);
          next();
        },
        async admit(_actor, write) {
          state.admitted.push(write);
          if (state.refuse) throw state.refuse;
        },
      },
    }),
  );
  const listener = app.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const url = "http://127.0.0.1:" + listener.address().port;
  t.after(async () => {
    listener.close();
    repository.close();
    await rm(root, { recursive: true, force: true });
  });
  const session = (path, { method = "GET", user = "lead", agency, body } = {}) =>
    fetch(url + "/ams" + path, {
      method,
      headers: {
        "x-test-user": user,
        ...(agency ? { "x-test-agency": agency } : {}),
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const issue = async (scope = "write", name = "Assistant", options = {}) => {
    const response = await session("/access-keys", {
      method: "POST",
      body: { name, scope, expiresInDays: 90 },
      ...options,
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const post = (secret, message, headers = {}) =>
    fetch(url + "/mcp", {
      method: "POST",
      headers: {
        ...(secret ? { authorization: "Bearer " + secret } : {}),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(message),
    });
  let next = 0;
  /** Calls a tool the older way; `value` is its parsed result unless it refused. */
  const call = async (secret, name, args = {}) => {
    const response = await post(secret, {
      jsonrpc: "2.0",
      id: ++next,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assert.equal(response.status, 200);
    const { result } = await response.json();
    assert.equal(result.content.length, 1);
    return {
      refused: result.isError,
      text: result.content[0].text,
      value: result.isError ? null : JSON.parse(result.content[0].text),
    };
  };
  return { root, url, store, tenantId, other, members, state, session, issue, post, call };
}

test("administrators and managers create, list and revoke keys; nobody else can", async (t) => {
  const { session, issue, tenantId, other, state, store } = await fixture(t);
  assert.equal((await (await session("/session")).json()).accessKeysEnabled, true);
  assert.equal(
    (await (await session("/session", { user: "staff" })).json()).accessKeysEnabled,
    false,
  );
  for (const attempt of [
    session("/access-keys", { user: "staff" }),
    session("/access-keys", { user: "staff", method: "POST", body: { name: "Mine", scope: "read", expiresInDays: 30 } }),
  ])
    assert.equal((await attempt).status, 403);
  for (const body of [
    { name: "", scope: "read", expiresInDays: 30 },
    { name: 'Quoted "name"', scope: "read", expiresInDays: 30 },
    { name: "Forever", scope: "read", expiresInDays: 3650 },
    { name: "Everything", scope: "admin", expiresInDays: 30 },
    { name: "Extra", scope: "read", expiresInDays: 30, issuedBy: "staff" },
  ])
    assert.equal((await session("/access-keys", { method: "POST", body })).status, 400);

  const { secret, key } = await issue("read", "Reporting");
  assert.match(secret, /^oaak_[a-f0-9]{64}$/);
  assert.equal(key.hint, secret.slice(-4));
  assert.equal(key.issuedBy, "lead");
  assert.equal(key.lastUsedAt, null);
  assert.ok(Date.parse(key.expiresAt) - Date.now() > 89 * 86400000);
  // The server keeps a digest, and no response after the first carries the key.
  const listed = await (await session("/access-keys")).json();
  assert.equal(listed.max, MAX_ACCESS_KEYS);
  assert.deepEqual(listed.keys, [key]);
  assert.ok(!JSON.stringify(listed).includes(secret.slice(5, 40)));
  assert.ok(!("hash" in listed.keys[0]));
  assert.equal((await store.resolve(fileHash(Buffer.from(secret)))).tenant, tenantId);

  // Another agency sees and revokes nothing of this one's.
  assert.deepEqual((await (await session("/access-keys", { agency: other })).json()).keys, []);
  assert.equal(
    (await session(`/access-keys/${key.id}/revoke`, { method: "POST", agency: other, body: {} })).status,
    404,
  );
  assert.equal((await session("/access-keys/not-an-id/revoke", { method: "POST", body: {} })).status, 400);
  assert.equal((await session(`/access-keys/${key.id}/revoke`, { method: "POST", body: {} })).status, 200);
  assert.equal((await session(`/access-keys/${key.id}/revoke`, { method: "POST", body: {} })).status, 404);
  assert.deepEqual((await (await session("/access-keys")).json()).keys, []);

  // Creating and revoking are in the agency's history for those who manage keys.
  const history = (await (await session("/audit")).json()).items;
  assert.deepEqual(
    history.map((event) => [event.action, event.actorName, event.details.name, event.details.scope]),
    [
      ["accessKey.revoke", "Test Manager", "Reporting", "read"],
      ["accessKey.create", "Test Manager", "Reporting", "read"],
    ],
  );
  assert.ok(!JSON.stringify(history).includes(secret.slice(5, 40)));
  assert.deepEqual((await (await session("/audit", { user: "staff" })).json()).items, []);

  state.demo = true;
  assert.equal((await session("/access-keys")).status, 403);
  assert.equal((await (await session("/session")).json()).accessKeysEnabled, false);
});

test("an agency holds a bounded number of keys", async (t) => {
  const { session, issue } = await fixture(t);
  for (let index = 0; index < MAX_ACCESS_KEYS; index++) await issue("read", "Key " + index);
  const refused = await session("/access-keys", {
    method: "POST",
    body: { name: "One more", scope: "read", expiresInDays: 30 },
  });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, "access_key_limit");
  const { keys } = await (await session("/access-keys")).json();
  assert.equal(keys.length, MAX_ACCESS_KEYS);
  assert.equal((await session(`/access-keys/${keys[0].id}/revoke`, { method: "POST", body: {} })).status, 200);
  await issue("read", "Replacement");
});

test("a key is accepted only while it is current and its creator still manages the agency", async (t) => {
  const { url, post, issue, call, store, tenantId, other, members, state, session } = await fixture(t);
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  const { secret, key } = await issue("read");
  assert.equal((await post(secret, ping)).status, 200);

  for (const bad of [null, "oaak_" + randomBytes(32).toString("hex"), secret.toUpperCase(), secret + "0", "lead"]) {
    const response = await post(bad, ping);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), 'Bearer realm="OpenAMS"');
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal((await response.json()).error, "invalid_key");
  }
  // The key alone chooses the agency: no session, header or body field does.
  state.guarded.length = 0;
  const who = await fetch(url + "/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + secret,
      "content-type": "application/json",
      "x-test-user": "staff",
      "x-test-agency": other,
      "x-openams-workspace": other,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "whoami", arguments: {}, tenantId: other } }),
  });
  const whoami = JSON.parse((await who.json()).result.content[0].text);
  assert.deepEqual(whoami.actingAs, { id: "lead", name: "Test Manager", role: "manager" });
  assert.deepEqual(state.guarded, [tenantId]);
  // A key opens the MCP endpoint and nothing else.
  assert.equal(
    (await fetch(url + "/ams/session", { headers: { authorization: "Bearer " + secret } })).status,
    401,
  );

  // No browser page, and no method but POST.
  assert.equal((await post(secret, ping, { origin: "https://elsewhere.example" })).status, 403);
  for (const method of ["GET", "DELETE"]) {
    const response = await fetch(url + "/mcp", { method, headers: { authorization: "Bearer " + secret } });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "POST");
  }

  // The person the key acts as is looked up on every request.
  const lead = members[0];
  lead.active = false;
  const inactive = await post(secret, ping);
  assert.equal(inactive.status, 403);
  assert.equal((await inactive.json()).error, "inactive_key");
  lead.active = true;
  lead.role = "member";
  assert.equal((await post(secret, ping)).status, 403);
  lead.role = "admin";
  assert.equal((await call(secret, "whoami")).value.actingAs.role, "admin");
  lead.role = "manager";

  state.demo = true;
  assert.equal((await post(secret, ping)).status, 401);
  state.demo = false;
  state.enabled = false;
  assert.equal((await post(secret, ping)).status, 401);
  state.enabled = true;

  // Use is noted on the key, without the key ever being stored.
  const used = (await store.list(tenantId))[0];
  assert.ok(Date.parse(used.lastUsedAt) <= Date.now());
  assert.equal(used.hash, fileHash(Buffer.from(secret)));

  await store.revoke(tenantId, key.id);
  await store.issue(tenantId, { ...used, expiresAt: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await post(secret, ping)).status, 401);
  assert.equal((await session(`/access-keys/${key.id}/revoke`, { method: "POST", body: {} })).status, 200);
  assert.equal((await post(secret, ping)).status, 401);
});

test("the endpoint speaks the handshake protocol", async (t) => {
  const { post, issue } = await fixture(t);
  const { secret } = await issue("read");
  const { secret: writer } = await issue("write", "Data entry");
  const rpc = async (message, headers, key = secret) => {
    const response = await post(key, { jsonrpc: "2.0", ...message }, headers);
    return { status: response.status, body: response.status === 202 ? null : await response.json() };
  };
  const hello = await rpc({
    id: "a",
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fixture", version: "1" } },
  });
  assert.equal(hello.status, 200);
  assert.equal(hello.body.id, "a");
  assert.equal(hello.body.result.protocolVersion, "2025-06-18");
  assert.deepEqual(hello.body.result.capabilities, { tools: {} });
  assert.equal(hello.body.result.serverInfo.name, "openams");
  assert.match(hello.body.result.instructions, /whoami/);
  assert.match(hello.body.result.instructions, /wait for explicit human approval/);
  assert.ok(!("resultType" in hello.body.result));
  // A version this server does not know is answered with the newest it does.
  for (const asked of ["1999-01-01", MODERN, undefined])
    assert.equal(
      (await rpc({ id: 1, method: "initialize", params: { protocolVersion: asked } })).body.result.protocolVersion,
      "2025-11-25",
    );
  const legacy = { "mcp-protocol-version": "2025-06-18" };
  assert.deepEqual(await rpc({ method: "notifications/initialized" }, legacy), { status: 202, body: null });
  assert.deepEqual((await rpc({ id: 2, method: "ping" }, legacy)).body, { jsonrpc: "2.0", id: 2, result: {} });

  const listed = (await rpc({ id: 3, method: "tools/list" }, legacy)).body.result;
  assert.deepEqual(listed.tools.map((tool) => tool.name), READ_TOOLS);
  assert.ok(!("ttlMs" in listed));
  for (const tool of listed.tools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(tool.annotations, { title: tool.title, readOnlyHint: true, openWorldHint: false });
    assert.ok(tool.description.length > 40);
  }
  const all = (await rpc({ id: 4, method: "tools/list" }, legacy, writer)).body.result.tools;
  assert.deepEqual(all.map((tool) => tool.name), [...READ_TOOLS, ...WRITE_TOOLS]);
  assert.deepEqual(
    all.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => [tool.name, tool.annotations.destructiveHint]),
    [["apply_import", false], ["create_record", false], ["update_record", true], ["record_action", true]],
  );

  assert.deepEqual((await rpc({ id: 5, method: "resources/list" }, legacy)).body.error, {
    code: -32601,
    message: "Method not found",
  });
  assert.deepEqual(
    (await rpc({ id: 6, method: "tools/call", params: { name: "delete_everything" } }, legacy)).body.error,
    { code: -32602, message: "Unknown tool: delete_everything" },
  );
  // A request with no version header is from before the header existed.
  assert.equal((await rpc({ id: 7, method: "tools/list" })).status, 200);
  const unknown = await rpc({ id: 8, method: "tools/list" }, { "mcp-protocol-version": "2031-01-01" });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error.code, -32022);
  assert.equal(unknown.body.error.data.requested, "2031-01-01");
  assert.ok(unknown.body.error.data.supported.includes("2025-11-25"));
  assert.ok(unknown.body.error.data.supported.includes(MODERN));
  // One message per request, shaped as JSON-RPC.
  for (const body of [[{ jsonrpc: "2.0", id: 1, method: "ping" }], { id: 1, method: "ping" }, { jsonrpc: "2.0", id: null, method: "ping" }, { jsonrpc: "2.0", id: 9 }]) {
    const response = await post(secret, body, legacy);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, -32600);
  }
  assert.equal((await post(secret, { jsonrpc: "2.0", id: 1, result: {} }, legacy)).status, 202);
});

test("the endpoint speaks the protocol without a handshake", async (t) => {
  const { post, issue } = await fixture(t);
  const { secret } = await issue("read");
  const rpc = async (message, headers = {}, meta = {}) => {
    const response = await post(
      secret,
      {
        jsonrpc: "2.0",
        ...message,
        params: {
          ...message.params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MODERN,
            "io.modelcontextprotocol/clientCapabilities": {},
            ...meta,
          },
        },
      },
      { "mcp-protocol-version": MODERN, "mcp-method": message.method, ...headers },
    );
    return { status: response.status, body: await response.json() };
  };
  const server = { "io.modelcontextprotocol/serverInfo": { name: "openams", title: "OpenAMS", version: "0.1.0" } };
  const found = await rpc({ id: "discover-1", method: "server/discover" });
  assert.equal(found.status, 200);
  assert.equal(found.body.id, "discover-1");
  const { instructions, ...discovered } = found.body.result;
  assert.match(instructions, /whoami/);
  assert.deepEqual(discovered, {
    resultType: "complete",
    supportedVersions: [MODERN, "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"],
    capabilities: { tools: {} },
    ttlMs: 3600000,
    cacheScope: "private",
    _meta: server,
  });
  const listed = (await rpc({ id: 1, method: "tools/list" })).body.result;
  assert.equal(listed.resultType, "complete");
  assert.equal(listed.cacheScope, "private");
  assert.equal(listed.ttlMs, 300000);
  assert.deepEqual(listed.tools.map((tool) => tool.name), READ_TOOLS);

  const called = await rpc(
    { id: 2, method: "tools/call", params: { name: "whoami", arguments: {} } },
    { "mcp-name": "whoami" },
  );
  assert.equal(called.status, 200);
  assert.equal(called.body.result.resultType, "complete");
  assert.equal(called.body.result.isError, false);
  assert.deepEqual(called.body.result._meta, server);
  assert.equal(JSON.parse(called.body.result.content[0].text).agency, "Fixture Agency");
  // A name that is not plain ASCII arrives encoded.
  const encoded = await rpc(
    { id: 3, method: "tools/call", params: { name: "whoami", arguments: {} } },
    { "mcp-name": `=?base64?${Buffer.from("whoami").toString("base64")}?=` },
  );
  assert.equal(encoded.body.result.isError, false);

  // Headers must say what the body says.
  for (const [message, headers] of [
    [{ id: 4, method: "tools/list" }, { "mcp-method": "tools/call" }],
    [{ id: 4, method: "tools/list" }, { "mcp-protocol-version": "2025-11-25" }],
    [{ id: 4, method: "tools/call", params: { name: "whoami" } }, { "mcp-name": "list_records" }],
    [{ id: 4, method: "tools/call", params: { name: "whoami" } }, {}],
  ]) {
    const refused = await rpc(message, headers);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error.code, -32020);
    assert.match(refused.body.error.message, /^Header mismatch: /);
  }
  const bare = await post(secret, {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/list",
    params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN } },
  });
  assert.equal(bare.status, 400);
  assert.equal((await bare.json()).error.code, -32020);

  // Methods this version dropped, or this server never had, are not found.
  for (const method of ["ping", "resources/list"]) {
    const missing = await rpc({ id: 6, method });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, -32601);
  }
  const future = await rpc({ id: 7, method: "tools/list" }, { "mcp-protocol-version": "2031-01-01" }, {
    "io.modelcontextprotocol/protocolVersion": "2031-01-01",
  });
  assert.equal(future.status, 400);
  assert.deepEqual(future.body.error.data, {
    supported: [MODERN, "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"],
    requested: "2031-01-01",
  });
});

test("tools read and change records as the key's creator, within the key's scope", async (t) => {
  const { issue, call, session, state, tenantId } = await fixture(t);
  const { secret: reader } = await issue("read", "Reporting");
  const { secret: writer } = await issue("write", "Data entry");

  const me = (await call(writer, "whoami")).value;
  assert.equal(me.agency, "Fixture Agency");
  assert.deepEqual(me.key, { name: "Data entry", scope: "write" });
  assert.equal(me.timeZone, "America/Chicago");
  assert.match(me.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(me.team, [
    { id: "lead", name: "Test Manager", role: "manager" },
    { id: "staff", name: "Test Member", role: "member" },
  ]);
  // A key adds and changes everyday records only; the rest is read here.
  assert.deepEqual(me.writableKinds, ["accounts", "contacts", "exposures", "policies", "opportunities", "tasks", "notes"]);
  assert.ok(me.readableKinds.includes("invoices"));
  assert.ok(!JSON.stringify(me).includes("@"));
  assert.deepEqual((await call(reader, "whoami")).value.writableKinds, []);

  // A read key changes nothing, and is told so in words the assistant can pass on.
  state.admitted.length = 0;
  for (const name of WRITE_TOOLS) {
    const refused = await call(reader, name, { kind: "accounts", data: { name: "Fictional Bakery LLC" } });
    assert.equal(refused.refused, true);
    assert.match(refused.text, /read-only, so nothing was changed/);
  }
  assert.deepEqual(state.admitted, []);
  assert.deepEqual((await call(reader, "list_records", { kind: "accounts" })).value.items, []);
  assert.deepEqual(state.admitted, [false]);

  const created = await call(writer, "create_record", {
    kind: "accounts",
    data: { name: "Fictional Bakery LLC" },
    reason: "New prospect from a referral",
  });
  assert.equal(created.refused, false);
  assert.equal(created.value.replayed, false);
  const [account] = created.value.records;
  assert.equal(account.data.name, "Fictional Bakery LLC");
  assert.equal(account.createdBy, "lead");
  assert.equal(state.admitted.at(-1), true);
  // The agency's history says a key made the change, and which one.
  const [event] = (await (await session("/audit?limit=1")).json()).items;
  assert.equal(event.action, "create");
  assert.equal(event.actorId, "lead");
  assert.equal(event.actorName, 'Test Manager via access key "Data entry"');
  assert.equal(event.reason, "New prospect from a referral");

  // A repeated command id returns the first result instead of a second record.
  const commandId = randomUUID();
  const task = { kind: "tasks", data: { accountId: account.id, title: "Send the proposal", dueDate: me.today }, commandId };
  const first = await call(writer, "create_record", task);
  assert.equal(first.refused, false, first.text);
  const again = await call(writer, "create_record", task);
  assert.equal(again.value.replayed, true);
  assert.equal(again.value.records[0].id, first.value.records[0].id);

  const listed = (await call(reader, "list_records", { kind: "tasks", accountId: account.id })).value;
  assert.deepEqual(listed.items.map((item) => item.id), [first.value.records[0].id]);
  assert.equal(listed.nextCursor, null);
  assert.equal((await call(reader, "list_records", { kind: "accounts", query: "bakery" })).value.items.length, 1);
  assert.equal((await call(reader, "list_records", { kind: "accounts", query: "roofing" })).value.items.length, 0);
  const read = (await call(reader, "get_record", { kind: "accounts", id: account.id })).value.record;
  assert.equal(read.version, account.version);

  const updated = await call(writer, "update_record", {
    kind: "accounts",
    id: account.id,
    expectedVersion: account.version,
    data: { phone: "555-0100" },
  });
  assert.equal(updated.refused, false, updated.text);
  assert.equal(updated.value.records[0].data.phone, "555-0100");
  assert.equal(updated.value.records[0].data.name, "Fictional Bakery LLC");
  // The version read earlier is now stale, and a stale change is refused.
  const stale = await call(writer, "update_record", {
    kind: "accounts",
    id: account.id,
    expectedVersion: account.version,
    data: { phone: "555-0199" },
  });
  assert.equal(stale.refused, true);
  assert.match(stale.text, /\(stale_record\)$/);

  const done = await call(writer, "record_action", {
    action: "task.complete",
    kind: "tasks",
    id: first.value.records[0].id,
    expectedVersion: first.value.records[0].version,
  });
  assert.equal(done.refused, false, done.text);
  assert.equal(done.value.records.find((record) => record.id === first.value.records[0].id).data.status, "done");
  // Workflow the workspace keeps to itself is not on offer here.
  const issued = await call(writer, "record_action", {
    action: "policy.issue",
    kind: "policies",
    id: account.id,
    expectedVersion: account.version,
  });
  assert.equal(issued.refused, true);
  assert.match(issued.text, /^action: .*\(invalid_request\)$/);
  // Record types with their own workflow are not created or changed through a key.
  for (const kind of ["documents", "invoices", "payments", "certificates", "forms", "workspace", "correspondence"]) {
    for (const [name, args] of [
      ["create_record", { kind, data: { accountId: account.id } }],
      ["update_record", { kind, id: account.id, expectedVersion: account.version, data: {} }],
      ["record_action", { action: "archive", kind, id: account.id, expectedVersion: account.version, reason: "Fixture" }],
    ]) {
      const refused = await call(writer, name, args);
      assert.equal(refused.refused, true, `${name} ${kind}`);
      assert.match(refused.text, /^kind: .*\(invalid_request\)$/);
    }
  }
  assert.equal((await call(writer, "describe_kind", { kind: "invoices" })).value.canWrite, false);
  assert.equal((await call(writer, "describe_kind", { kind: "accounts" })).value.canWrite, true);
  // The command service's own rules still apply to the rest.
  const opportunity = { accountId: account.id, title: "Package", line: "Package", targetYear: 2027, producerId: "lead" };
  const closed = await call(writer, "create_record", { kind: "opportunities", data: { ...opportunity, stage: "won" } });
  assert.equal(closed.refused, true);
  assert.match(closed.text, /\(lifecycle_required\)$/);
  const open = await call(writer, "create_record", { kind: "opportunities", data: opportunity });
  assert.equal(open.refused, false, open.text);
  const [deal] = open.value.records;
  const noReason = await call(writer, "record_action", {
    action: "opportunity.close",
    kind: "opportunities",
    id: deal.id,
    expectedVersion: deal.version,
    data: { stage: "lost", followUp: { mode: "do_not_contact" } },
  });
  assert.match(noReason.text, /\(reason_required\)$/);
  const lost = await call(writer, "record_action", {
    action: "opportunity.close",
    kind: "opportunities",
    id: deal.id,
    expectedVersion: deal.version,
    data: { stage: "lost", followUp: { mode: "do_not_contact" } },
    reason: "Stayed with the current carrier on price",
  });
  assert.equal(lost.refused, false, lost.text);
  const [outcome] = lost.value.records.filter((record) => record.id === deal.id);
  assert.equal(outcome.data.stage, "lost");
  assert.equal(outcome.data.outcomeReason, "Stayed with the current carrier on price");
  const policy = await call(writer, "create_record", {
    kind: "policies",
    data: { accountId: account.id, number: "GL-TEST-1", line: "General liability", carrier: "Example Carrier", premiumCents: 100000, effectiveDate: "2027-01-01", expirationDate: "2028-01-01" },
  });
  assert.equal(policy.refused, false, policy.text);
  assert.equal(policy.value.records[0].data.status, "draft");
  const active = await call(writer, "update_record", {
    kind: "policies",
    id: policy.value.records[0].id,
    expectedVersion: policy.value.records[0].version,
    data: { status: "active" },
  });
  assert.equal(active.refused, true);

  // Arguments that do not fit come back naming the field.
  for (const [name, args, field] of [
    ["get_record", { kind: "accounts" }, "id"],
    ["get_record", { kind: "everything", id: account.id }, "kind"],
    ["list_records", { kind: "accounts", limit: 1000 }, "limit"],
    ["list_records", { kind: "accounts", tenantId }, "Request"],
    ["update_record", { kind: "accounts", id: account.id, expectedVersion: "latest", data: {} }, "expectedVersion"],
  ]) {
    const invalid = await call(writer, name, args);
    assert.equal(invalid.refused, true);
    assert.ok(invalid.text.startsWith(field + ": "), invalid.text);
  }
  assert.equal((await call(reader, "get_record", { kind: "accounts", id: "missing" })).text, "Record not found. (not_found)");
});

test("every record type describes its fields", async (t) => {
  const { issue, call } = await fixture(t);
  const { secret } = await issue("read");
  const { readableKinds } = (await call(secret, "whoami")).value;
  assert.ok(readableKinds.length > 25);
  for (const kind of readableKinds) {
    const described = await call(secret, "describe_kind", { kind });
    assert.equal(described.refused, false, kind);
    assert.equal(described.value.canRead, true);
    assert.equal(described.value.canWrite, false);
    assert.ok(Object.keys(described.value.fields).length > 1, kind);
  }
  const account = (await call(secret, "describe_kind", { kind: "accounts" })).value.fields;
  assert.equal(account.type, "object");
  assert.ok(account.required.includes("name"));
});

test("imports are checked first, then applied exactly as checked", async (t) => {
  const { issue, call } = await fixture(t);
  const { secret: reader } = await issue("read", "Reporting");
  const { secret: writer } = await issue("write", "Data entry");
  const rows = [
    { externalId: "A-1", name: "Fictional Bakery LLC" },
    { externalId: "A-2", name: "Example Hardware Inc" },
  ];
  const input = { source: "Fixture spreadsheet", kind: "accounts", rows };
  // The dry run needs no write key and saves nothing.
  const plan = (await call(reader, "validate_import", input)).value;
  assert.deepEqual([plan.ready, plan.existing, plan.errors], [2, 0, 0]);
  assert.equal((await call(reader, "list_records", { kind: "accounts" })).value.items.length, 0);
  assert.equal((await call(reader, "apply_import", { ...input, fingerprint: plan.fingerprint })).refused, true);

  const changed = await call(writer, "apply_import", { ...input, rows: [rows[0]], fingerprint: plan.fingerprint });
  assert.match(changed.text, /\(import_changed\)$/);
  const applied = (await call(writer, "apply_import", { ...input, fingerprint: plan.fingerprint })).value;
  assert.deepEqual([applied.created, applied.existing, applied.errors, applied.complete], [2, 0, 0, true]);
  const repeat = (await call(writer, "apply_import", { ...input, fingerprint: plan.fingerprint })).value;
  assert.deepEqual([repeat.created, repeat.existing, repeat.complete], [0, 2, true]);
  assert.equal((await call(reader, "list_records", { kind: "accounts" })).value.items.length, 2);

  const invalid = (await call(reader, "validate_import", { ...input, rows: [{ name: "No source id" }] })).value;
  assert.equal(invalid.errors, 1);
  assert.equal((await call(writer, "apply_import", { ...input, rows: [{ name: "No source id" }], fingerprint: invalid.fingerprint })).refused, true);
});

test("an agency that may not read or change is refused per call, in words", async (t) => {
  const { issue, call, post, state } = await fixture(t);
  const { secret } = await issue("write");
  state.refuse = new AmsError(402, "access_read_only", "This agency is read-only: changes are paused.");
  const refused = await call(secret, "create_record", { kind: "accounts", data: { name: "Fictional Bakery LLC" } });
  assert.equal(refused.refused, true);
  assert.equal(refused.text, "This agency is read-only: changes are paused. (access_read_only)");
  state.refuse = null;
  assert.deepEqual((await call(secret, "list_records", { kind: "accounts" })).value.items, []);
  // Looking at what is on offer asks nothing of the agency's allowance for changes.
  state.admitted.length = 0;
  await post(secret, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  await post(secret, { jsonrpc: "2.0", id: 2, method: "initialize", params: {} });
  assert.deepEqual(state.admitted, []);
});

test("one key cannot flood the endpoint", async (t) => {
  const { issue, post } = await fixture(t);
  const { secret } = await issue("read");
  const { secret: other } = await issue("read", "Second");
  const statuses = [];
  for (let index = 0; index < 135; index++)
    statuses.push((await post(secret, { jsonrpc: "2.0", id: index, method: "ping" })).status);
  assert.ok(statuses.slice(0, 110).every((status) => status === 200));
  assert.ok(statuses.includes(429));
  // Each key has its own allowance.
  assert.equal((await post(other, { jsonrpc: "2.0", id: 1, method: "ping" })).status, 200);
});

test(
  "a restored backup forgets access keys",
  { skip: backend !== "sqlite" },
  async (t) => {
    const { root, issue, tenantId, store } = await fixture(t);
    const { secret } = await issue("write");
    assert.equal((await store.list(tenantId)).length, 1);
    const snapshot = root + "-backup",
      restored = root + "-restored";
    t.after(() =>
      Promise.all([snapshot, restored].map((path) => rm(path, { recursive: true, force: true }))),
    );
    await createLocalBackup(root, snapshot);
    await restoreLocalBackup(snapshot, restored);
    const repository = openRepository(join(restored, "agency.sqlite"));
    try {
      const copy = new SqliteAccessKeyStore(repository);
      assert.deepEqual(await copy.list(tenantId), []);
      assert.equal(await copy.resolve(fileHash(Buffer.from(secret))), null);
    } finally {
      repository.close();
    }
  },
);

test("only an explicit renewal request shares the selected document with a write key", async (t) => {
  const f = await fixture(t);
  const { secret } = await f.issue();
  const day = new Date().toISOString().slice(0, 10);
  const write = async (kind, data, r, action = "create") => {
    const res = await f.session("/commands", {
      method: "POST",
      body: {
        kind,
        data,
        id: randomUUID(),
        recordId: r?.id,
        expectedVersion: r?.version,
        action,
        reason: "Fixture",
      },
    });
    const result = await res.json();
    if (!res.ok) throw Error(JSON.stringify(result));
    return result.records;
  };
  const [a] = await write("accounts", { name: "Fictional Workshop" });
  const [p0] = await write("policies", {
    accountId: a.id,
    carrier: "Fixture East",
    number: "Demo-001",
    line: "Equipment",
    premiumCents: 100000,
    effectiveDate: "2026-01-01",
    expirationDate: "2028-01-01",
  });
  const [p] = await write(
    "policies",
    { sourceReference: "Fixture" },
    p0,
    "policy.issue",
  );
  const [r] = await write("renewals", {
    accountId: a.id,
    title: "Annual renewal",
    policyIds: [p.id],
    expirationDate: p.data.expirationDate,
  });
  const term = { policyId: p.id, policyVersion: p.version };
  const pair = async (r, data) => {
    const rows = await write(
      "renewals",
      { ...term, ...data },
      r,
      "renewal.market",
    );
    return ["renewals", "opportunities"].map((k) =>
      rows.find((x) => x.kind === k),
    );
  };
  const [r1, d1] = await pair(r, {
    type: "start",
    producerId: "lead",
    markets: ["Fixture East", "Fixture West"],
    dueDate: day,
  });
  const [r2, d] = await pair(r1, {
    type: "review",
    opportunityVersion: d1.version,
    reviewed: true,
    exposures: { status: "received", note: "Fixture" },
    losses: { status: "waived", note: "Fixture" },
  });
  const bytes = Buffer.from("%PDF-1.4\n% Fictional attachment\n");
  const upload = await fetch(
    f.url +
      "/ams/accounts/" +
      a.id +
      "/documents?commandId=" +
      randomUUID() +
      "&policyId=" +
      p.id,
    {
      method: "POST",
      headers: {
        "x-test-user": "lead",
        "Content-Type": "application/octet-stream",
        "x-file-name": "Prior.pdf",
      },
      body: bytes,
    },
  );
  assert.equal(upload.status, 201);
  const doc = (await upload.json()).records[0];
  const [task] = await write("tasks", {
    title: "Shop renewal",
    description:
      "Renewal quote v1 " +
      d.id +
      " " +
      d.version +
      "\nDocument " +
      doc.id +
      " " +
      doc.version,
    accountId: a.id,
    renewalId: r2.id,
    policyId: p.id,
    ownerId: "lead",
    dueDate: day,
  });

  const args = { kind: "documents", id: doc.id, renewalTaskId: task.id };
  const reader = await f.issue("read");
  assert.equal((await f.call(reader.secret, "get_record", args)).value, null);
  const result = await f.call(secret, "get_record", args);
  assert.deepEqual(Buffer.from(result.value.content, "base64"), bytes);
  const create = await f.call(secret, "create_record", {
    kind: "tasks",
    data: task.data,
  });
  assert.equal(create.value, null);
  await write("tasks", {}, task, "task.complete");
  assert.equal((await f.call(secret, "get_record", args)).value, null);
});
