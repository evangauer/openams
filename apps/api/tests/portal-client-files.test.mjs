import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import express from "express";
import { AmsService } from "../dist/service.js";
import { createPortalRouter } from "../dist/portal-routes.js";
import { createAmsRouter } from "../dist/routes.js";
import { addClientFile } from "../dist/portal-persistence.js";
import { hostedPortalTest, portalBackend } from "./support/portal-backend.mjs";

test("a client's file joins their own conversation once it is checked, and nowhere else", async (t) => {
  // The local store, or the hosted one (with its scan step) when tests/firebase-auth
  // loads this file.
  const backend = await portalBackend({ uploads: true });
  const { tenant, repository, files, store } = backend;
  const member = {
    id: "staff",
    name: "Example Agent",
    email: "agent@example.test",
    role: "admin",
    active: true,
  };
  const members = async () => [member];
  const actor = {
    tenantId: tenant,
    userId: "staff",
    name: member.name,
    role: "admin",
  };
  const service = new AmsService({ repository, members });
  const createAccount = async (name) =>
    (
      await service.execute(actor, {
        id: randomUUID(),
        kind: "accounts",
        action: "create",
        data: { name },
        reason: "Fictional test",
      })
    ).records[0];
  const account = await createAccount("Example Workshop");
  const other = await createAccount("Other Account");
  const deps = {
    store,
    repository,
    files,
    members,
    workspaceName: async () => "Example Agency",
    ...backend.deps,
  };
  const app = express();
  app.use(express.json({ limit: "300kb" }));
  app.use(createPortalRouter(deps));
  app.use(
    createAmsRouter({
      authenticate: (req, res, next) => {
        if (req.headers.authorization !== "staff")
          return res.status(401).json({ message: "Unauthorized" });
        next();
      },
      actor: () => actor,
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
    await backend.close();
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = (token) =>
    token === "staff"
      ? { Authorization: token }
      : { Authorization: `Bearer ${token}`, ...backend.clientHeaders };
  const call = (path, token, body) =>
    fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...headers(token), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const post = async (path, token, body, status = 200) => {
    const res = await call(path, token, body);
    const value = await res.json();
    assert.equal(res.status, status, JSON.stringify(value));
    return value;
  };
  const get = async (path, token) => (await call(path, token)).json();
  /** Sends a file as the portal's page does; into a conversation when one is named. */
  const send = async (token, { id = randomUUID(), request, name, text }) => {
    const res = await fetch(
      `${url}/portal/documents?id=${id}${request === undefined ? "" : `&request=${request}`}`,
      {
        method: "POST",
        headers: {
          ...headers(token),
          "Content-Type": "application/octet-stream",
          "x-file-name": encodeURIComponent(name ?? "photo-notes.txt"),
        },
        body: text ?? "Fictional photo notes",
      },
    );
    return { id, status: res.status, body: await res.json() };
  };
  /** A file is filed at once locally; a published portal scans it first. */
  const accepted = hostedPortalTest ? 202 : 200;
  const sessionFor = (accountId, email) =>
    backend.session(
      { accountId, name: "Example Client", email },
      {
        invite: (person) => post("/ams/portal/invitations", "staff", person),
        exchange: async (token) =>
          (await post("/portal/session", "", { token })).token,
      },
    );
  const client = await sessionFor(account.id, "client@example.test");
  const stranger = await sessionFor(other.id, "stranger@example.test");
  const conversation = async (token, id) =>
    (
      await get(
        token === "staff" ? "/ams/portal/snapshot" : "/portal/snapshot",
        token,
      )
    ).requests.find((request) => request.id === id);
  const documents = async (accountId) =>
    (await repository.list(tenant, "documents", { limit: 100 })).items.filter(
      (document) => document.data.accountId === accountId,
    );

  // A request the team has asked the client to add to.
  const request = await post("/portal/requests", client, {
    id: randomUUID(),
    kind: "claim",
    title: "Water damage in the shop",
    body: "A pipe leaked over the weekend.",
    policyId: null,
  });
  const waiting = await post(
    `/ams/portal/requests/${request.id}/update`,
    "staff",
    {
      id: randomUUID(),
      version: request.version,
      status: "waiting",
      ownerId: null,
      body: "Please send a photo of the damage.",
      attachments: [],
    },
  );
  assert.equal(waiting.status, "waiting");

  // A reply still cannot name a document: a client's file comes in as an upload.
  assert.equal(
    (
      await post(
        `/portal/requests/${request.id}/reply`,
        client,
        {
          id: randomUUID(),
          version: waiting.version,
          body: "See attached.",
          attachments: [randomUUID()],
        },
        422,
      )
    ).error,
    "attachment_unavailable",
  );

  // Not this account's conversation, an unknown one, or a malformed address: refused
  // before anything is stored.
  for (const [token, target, status] of [
    [stranger, request.id, 404],
    [client, randomUUID(), 404],
    [client, "not-an-id", 400],
    [client, `${request.id}&request=${request.id}`, 400],
  ]) {
    const refused = await send(token, { request: target });
    assert.equal(refused.status, status, JSON.stringify(refused.body));
  }
  assert.equal((await documents(account.id)).length, 0);
  assert.equal((await documents(other.id)).length, 0);
  assert.equal((await get("/portal/snapshot", stranger)).requests.length, 0);
  assert.equal(
    (await get("/portal/snapshot", stranger)).pendingUploads?.length ?? 0,
    0,
  );
  assert.equal(
    (await conversation(client, request.id)).version,
    waiting.version,
  );

  // The client sends the file from the conversation.
  const sent = await send(client, { request: request.id });
  assert.equal(sent.status, accepted, JSON.stringify(sent.body));
  if (hostedPortalTest) {
    // Until its scan passes it is neither a document nor a message, on either side.
    assert.equal(sent.body.upload.requestId, request.id);
    assert.equal((await documents(account.id)).length, 0);
    for (const token of [client, "staff"]) {
      const snapshot = await get(
        token === "staff" ? "/ams/portal/snapshot" : "/portal/snapshot",
        token,
      );
      assert.deepEqual(
        snapshot.pendingUploads.map(({ id, state, requestId }) => ({
          id,
          state,
          requestId,
        })),
        [{ id: sent.id, state: "queued", requestId: request.id }],
      );
      assert.equal(
        snapshot.requests.find((row) => row.id === request.id).version,
        waiting.version,
      );
    }
  }
  await backend.deliver();

  for (const token of [client, "staff"]) {
    const updated = await conversation(token, request.id);
    const visible = updated.messages.filter(
      (message) => message.audience !== "internal",
    );
    const [message, event] = visible.slice(-2);
    assert.equal(message.id, sent.id);
    assert.equal(message.audience, "client");
    assert.equal(message.author, "Example Client");
    assert.equal(message.body, "Sent a file.");
    assert.equal(message.attachments.length, 1);
    assert.equal(message.attachments[0].name, "photo-notes.txt");
    assert.equal(message.attachments[0].bytes, 21);
    assert.deepEqual(
      [event.audience, event.body],
      ["event", "Status changed to open."],
    );
    // Back in the team's queue, as after a client's reply.
    assert.equal(updated.status, "open");
    assert.equal(updated.version, waiting.version + 1);
  }
  const filed = await documents(account.id);
  assert.equal(filed.length, 1);
  assert.equal(filed[0].data.category, "correspondence");
  assert.equal(
    filed[0].data.description,
    "Sent by a client in a client portal conversation.",
  );
  const attachment = (await conversation(client, request.id)).messages.find(
    (message) => message.id === sent.id,
  ).attachments[0];
  assert.equal(attachment.id, filed[0].id);
  // The client can open what they sent; another account's client cannot.
  const opened = await call(
    `/portal/documents/${attachment.id}/content`,
    client,
  );
  assert.equal(opened.status, 200);
  assert.equal(await opened.text(), "Fictional photo notes");
  assert.equal(
    (await call(`/portal/documents/${attachment.id}/content`, stranger)).status,
    404,
  );
  // It did not open a request of its own.
  assert.equal((await get("/portal/snapshot", client)).requests.length, 1);
  assert.equal(
    (await get("/portal/snapshot", client)).pendingUploads?.length ?? 0,
    0,
  );
  // The client's export carries the conversation with its file.
  const exported = await get("/portal/export", client);
  assert.equal(
    exported.requests[0].messages.find((message) => message.id === sent.id)
      .attachments[0].name,
    "photo-notes.txt",
  );

  // Sending the same upload again adds nothing.
  const again = await send(client, { id: sent.id, request: request.id });
  assert.equal(again.status, accepted, JSON.stringify(again.body));
  await backend.deliver();
  const unchanged = await conversation(client, request.id);
  assert.equal(unchanged.version, waiting.version + 1);
  assert.equal(
    unchanged.messages.filter((message) => message.id === sent.id).length,
    1,
  );
  assert.equal((await documents(account.id)).length, 1);

  // A second file does not announce a status change that did not happen.
  const second = await send(client, {
    request: request.id,
    name: "estimate.txt",
    text: "Fictional repair estimate",
  });
  assert.equal(second.status, accepted, JSON.stringify(second.body));
  await backend.deliver();
  const twice = await conversation(client, request.id);
  assert.equal(twice.version, waiting.version + 2);
  assert.equal(twice.messages.at(-1).id, second.id);
  assert.equal(twice.messages.at(-1).attachments[0].name, "estimate.txt");

  // The client's reply after it uses the version the files moved to.
  const reply = await post(`/portal/requests/${request.id}/reply`, client, {
    id: randomUUID(),
    version: twice.version,
    body: "Those are the two files.",
    attachments: [],
  });
  assert.equal(reply.messages.at(-1).body, "Those are the two files.");

  if (hostedPortalTest) {
    // A file that fails its scan never becomes a document or a message.
    backend.scan("infected");
    const infected = await send(client, {
      request: request.id,
      name: "bad.txt",
      text: "Fictional rejected bytes",
    });
    assert.equal(infected.status, 202);
    await backend.deliver();
    backend.scan("clean");
    const after = await get("/portal/snapshot", client);
    assert.equal(
      after.requests.find((row) => row.id === request.id).version,
      reply.version,
    );
    assert.deepEqual(
      after.pendingUploads.map(({ id, state, requestId }) => ({
        id,
        state,
        requestId,
      })),
      [{ id: infected.id, state: "rejected", requestId: request.id }],
    );
    assert.equal((await documents(account.id)).length, 2);
  }

  // A conversation with no room left refuses the file before it is stored.
  const access = await store.authenticate(client);
  const at = new Date().toISOString();
  const full = await store.create(tenant, access.id, {
    id: randomUUID(),
    kind: "message",
    title: "A long conversation",
    body: "First message",
    policyId: null,
    accountId: account.id,
    clientName: "Example Client",
    status: "open",
    ownerId: null,
    version: 1,
    createdAt: at,
    updatedAt: at,
    messages: Array.from({ length: 500 }, () => ({
      id: randomUUID(),
      author: "Example Client",
      audience: "client",
      body: "A short message",
      at,
    })),
  });
  const before = (await documents(account.id)).length;
  const refused = await send(client, { request: full.id });
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.equal(refused.body.error, "conversation_full");
  await backend.deliver();
  assert.equal((await documents(account.id)).length, before);

  // A file sent without a conversation behaves as before.
  const alone = await send(client, {
    name: "alone.txt",
    text: "Fictional file",
  });
  assert.equal(alone.status, accepted, JSON.stringify(alone.body));
  await backend.deliver();
  const last = (await documents(account.id)).find(
    (document) => document.data.name === "alone.txt",
  );
  assert.equal(last.data.category, "other");
  assert.equal(
    last.data.description,
    "Uploaded by a client through the portal.",
  );
  assert.equal((await conversation(client, request.id)).version, reply.version);

  // An iPhone photo comes back as it was sent, or as a JPEG, to the same people only.
  const heic = await readFile(new URL("./fixtures/photo-letter.heic", import.meta.url));
  const photo = await send(client, { request: request.id, name: "IMG_2041.HEIC", text: heic });
  assert.equal(photo.status, accepted, JSON.stringify(photo.body));
  await backend.deliver();
  const photoId = (await conversation(client, request.id)).messages.find(
    (message) => message.id === photo.id,
  ).attachments[0].id;
  const path = `/portal/documents/${photoId}/content`;
  const taken = await call(path, client);
  assert.equal(taken.headers.get("content-type"), "image/heic");
  assert.ok(Buffer.from(await taken.arrayBuffer()).equals(heic));
  const copy = await call(`${path}?as=jpeg`, client);
  assert.equal(copy.headers.get("content-type"), "image/jpeg");
  assert.match(copy.headers.get("content-disposition"), /IMG_2041\.jpg$/);
  assert.equal(Buffer.from(await copy.arrayBuffer()).readUInt16BE(0), 0xffd8);
  assert.equal((await call(`${path}?as=jpeg`, stranger)).status, 404);
});

test("a client's file message is added once, reopens the request, and respects the conversation's limits", () => {
  const request = () => ({
    id: "request",
    accountId: "account",
    clientName: "Example Client",
    kind: "message",
    title: "Example",
    body: "First",
    policyId: null,
    status: "completed",
    ownerId: "staff",
    version: 4,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages: [],
  });
  const file = {
    messageId: "upload",
    id: "document",
    name: "photo.png",
    bytes: 10,
    accountId: "account",
  };
  const at = "2026-02-01T00:00:00.000Z";
  const target = request();
  assert.equal(
    addClientFile(target, file, "Example Client", at, "event"),
    true,
  );
  assert.deepEqual(target.messages, [
    {
      id: "upload",
      author: "Example Client",
      audience: "client",
      body: "Sent a file.",
      at,
      attachments: [{ id: "document", name: "photo.png", bytes: 10 }],
    },
    {
      id: "event",
      body: "Status changed to open.",
      author: "Example Client",
      audience: "event",
      at,
    },
  ]);
  assert.deepEqual(
    [target.status, target.version, target.updatedAt, target.ownerId],
    ["open", 5, at, "staff"],
  );
  // Again: nothing changes.
  const copy = structuredClone(target);
  assert.equal(
    addClientFile(target, file, "Example Client", at, "other"),
    false,
  );
  assert.deepEqual(target, copy);
  // Another account's file is refused.
  assert.throws(
    () =>
      addClientFile(
        request(),
        { ...file, accountId: "another" },
        "Example Client",
        at,
        "event",
      ),
    { code: "attachment_account" },
  );
  // Too many messages, or too large a conversation.
  const long = request();
  long.status = "open";
  long.messages = Array.from({ length: 500 }, (_, index) => ({
    id: `m${index}`,
    author: "Example Client",
    audience: "client",
    body: "Message",
    at,
  }));
  assert.throws(
    () => addClientFile(long, file, "Example Client", at, "event"),
    {
      code: "conversation_full",
    },
  );
  const large = request();
  large.messages = [
    {
      id: "big",
      author: "Example Client",
      audience: "client",
      body: "x".repeat(256 * 1024),
      at,
    },
  ];
  assert.throws(
    () => addClientFile(large, file, "Example Client", at, "event"),
    { code: "conversation_full" },
  );
});
