import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { simpleParser } from "mailparser";
import {
  AMS_EMAIL_STARTERS,
  emailBlanks,
  fillEmailTemplate,
} from "@openams/contracts";
import { pictureSize } from "../dist/document-text.js";
import { fileHash, verifiedFile } from "../dist/files.js";
import {
  authorizationPurpose,
  startAuthorization,
} from "../dist/mailbox-authorization.js";
import { MailboxVault } from "../dist/mailbox-credentials.js";
import { mailboxRuntime } from "../dist/mailbox-oauth.js";
import { createMailSendClient } from "../dist/mailbox-send.js";
import {
  FirestoreMailboxStore,
  SqliteMailboxStore,
} from "../dist/mailbox-store.js";
import { Mailboxes } from "../dist/mailboxes.js";
import { OutgoingMail } from "../dist/outgoing-mail.js";
import { AmsService } from "../dist/service.js";
import {
  backend,
  firebaseServices,
  openFiles,
  openRepository,
} from "./support/backend.mjs";

const person = (userId, role, name) => ({ tenantId: "agency", userId, role, name });
const owner = person("owner", "admin", "Fictional Owner");
const member = person("member", "member", "Fictional Member");
const accountant = person("accountant", "accountant", "Fictional Accountant");
const viewer = person("viewer", "viewer", "Fictional Viewer");
const rejected = (promise, code) =>
  assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.stack);
    return true;
  });

async function fixture(t, provider = "gmail") {
  const directory = await mkdtemp(join(tmpdir(), "ams-outgoing-"));
  const repository = openRepository(join(directory, "agency.sqlite"));
  const store =
    backend === "firebase"
      ? new FirestoreMailboxStore(
          (await firebaseServices()).firestore,
          `outgoing_${randomUUID().replaceAll("-", "")}`,
        )
      : new SqliteMailboxStore(repository, owner.tenantId);
  const files = openFiles(join(directory, "files"));
  const clock = { now: new Date("2026-11-12T04:00:00Z") };
  const now = () => clock.now;
  const members = async (tenant) =>
    tenant === "agency"
      ? [owner, member, accountant, viewer].map((a) => ({
          id: a.userId,
          name: a.name,
          role: a.role,
          active: true,
          email: `${a.userId}@example.test`,
        }))
      : [];
  const service = new AmsService({ repository, members, now });
  const provided = {
    sent: [],
    result: { outcome: "accepted", messageId: "provider-1" },
    address: "member@agency.example.test",
    refreshes: 0,
  };
  const credentials = () => ({
    accessToken: "fictional-access",
    refreshToken: "fictional-refresh",
    expiresAt: new Date(clock.now.getTime() + 3600_000).toISOString(),
  });
  const deps = {
    store,
    repository,
    files,
    members,
    service: () => service,
    vault: new MailboxVault(randomBytes(32).toString("base64")),
    sending: true,
    now,
    oauth: {
      configured: () => true,
      begin: async (_provider, purpose) => {
        const state = randomBytes(32).toString("base64url");
        provided.purpose = purpose;
        return {
          state,
          verifier: "fictional-verifier",
          url: `https://consent.example.test/?state=${state}`,
        };
      },
      exchange: async (...input) => {
        assert.equal(input.at(-1), "send");
        return credentials();
      },
      refresh: async (_provider, _credentials, purpose) => {
        assert.equal(purpose, "send");
        provided.refreshes++;
        return credentials();
      },
    },
    client: () => ({
      identity: async () => ({
        address: provided.address,
        remoteId: provided.address,
      }),
      send: async (bytes) => {
        provided.sent.push(bytes);
        await provided.during?.();
        if (provided.result instanceof Error) throw provided.result;
        return provided.result;
      },
    }),
  };
  const mail = new OutgoingMail(deps);
  const create = async (kind, data) =>
    (
      await service.execute(owner, {
        id: randomUUID(),
        kind,
        action: "create",
        data,
      })
    ).records[0];
  const account = await create("accounts", { name: "Fictional Workshop" });
  const other = await create("accounts", { name: "Fictional Neighbor" });
  const document = async (accountId, name = "terms.pdf", size = 40, content) => {
    const bytes =
      content ?? Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(size, 65)]);
    const { mediaType } = verifiedFile(name, bytes);
    const storageKey = `ams-documents/agency/${randomUUID()}/${fileHash(bytes)}`;
    await files.put(storageKey, bytes, mediaType);
    return (
      await service.createDocument(owner, {
        id: randomUUID(),
        kind: "documents",
        action: "create",
        reason: "",
        data: {
          accountId,
          name,
          mediaType,
          bytes: bytes.length,
          sha256: fileHash(bytes),
          storageKey,
          category: "policy",
        },
      })
    ).records[0];
  };
  const connect = async (who = member) => {
    const { authorizationUrl } = await mail.connect(who, provider);
    const state = new URL(authorizationUrl).searchParams.get("state");
    const query = new URLSearchParams({ state, code: "code" }).toString();
    assert.equal(await authorizationPurpose(store, who, query), "send");
    return mail.complete(who, provider, query);
  };
  const input = (patch = {}) => ({
    id: randomUUID(),
    expectedRevision: null,
    accountId: account.id,
    to: ["client@example.test"],
    subject: "Fictional question",
    body: "Please review.",
    ...patch,
  });
  const write = (patch, who = member) => mail.saveDraft(who, input(patch));
  const send = (draft, sender, who = member) =>
    mail.send(who, draft.id, {
      expectedRevision: draft.revision,
      senderId: sender.id,
      from: sender.address,
    });
  const filed = async (accountId = account.id) =>
    (
      await repository.list("agency", "correspondence", { limit: 100, accountId })
    ).items;
  t.after(async () => {
    repository.close?.();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    account, clock, connect, create, deps, document, filed, files, input, mail,
    other, provided, repository, send, service, store, write,
  };
}

for (const provider of ["gmail", "microsoft365"])
  test(`${backend}/${provider}: a reviewed draft is sent once from the author's mailbox, filed without copying its attachments, and followed up`, async (t) => {
    const f = await fixture(t, provider);
    f.provided.result = {
      outcome: "accepted",
      messageId: provider === "gmail" ? "provider-1" : null,
    };
    const sender = await f.connect();
    assert.equal(f.provided.purpose, "send");
    assert.doesNotMatch(JSON.stringify(sender), /credential|fictional-access/);
    const attachment = await f.document(f.account.id);
    const draft = await f.write({
      cc: ["second@example.test"],
      documentIds: [attachment.id],
      followUpDate: "2026-11-20",
    });
    assert.equal(draft.status, "draft");
    assert.equal(f.provided.sent.length, 0, "Saving a draft contacts nobody");
    const sent = await f.send(draft, sender);
    assert.equal(sent.status, "sent");
    assert.equal(sent.sentConfirmedBy, "provider");
    assert.equal(sent.error, null);
    assert.equal(f.provided.sent.length, 1);

    const raw = f.provided.sent[0];
    const parsed = await simpleParser(raw);
    assert.equal(parsed.from.value[0].address, "member@agency.example.test");
    assert.equal(parsed.from.value[0].name, member.name);
    assert.equal(parsed.to.value[0].address, "client@example.test");
    assert.equal(parsed.cc.value[0].address, "second@example.test");
    assert.equal(parsed.text.trim(), "Please review.");
    assert.equal(parsed.attachments[0].filename, "terms.pdf");
    assert.match(parsed.messageId, /@agency\.example\.test>$/);
    assert.doesNotMatch(raw.toString(), /X-Unsent/i);

    const [record] = await f.filed();
    assert.equal(record.id, sent.correspondenceId);
    assert.equal(record.data.direction, "outbound");
    assert.equal(record.data.source, provider);
    assert.equal(record.data.sourceMessageId, f.provided.result.messageId);
    assert.equal(record.data.sha256, fileHash(raw), "The filed copy is the sent bytes");
    assert.deepEqual(record.data.documentIds, [
      record.data.originalDocumentId,
      attachment.id,
    ]);
    const documents = await f.repository.list("agency", "documents", { limit: 100 });
    assert.equal(documents.items.length, 2, "No second copy of the attachment");
    const task = await f.repository.get("agency", "tasks", sent.followUpTaskId);
    assert.equal(task.data.dueDate, "2026-11-20");
    assert.equal(task.data.ownerId, member.userId);

    // Finished: gone from the list, and nothing can send it again.
    assert.deepEqual((await f.mail.list(member)).items, []);
    await rejected(f.send(sent, sender), "email_not_draft");
    await f.mail.file(member, sent.id);
    assert.equal(f.provided.sent.length, 1);
    assert.equal((await f.filed()).length, 1);
  });

test(`${backend}: a refusal returns the draft; no answer needs a person and is never retried`, async (t) => {
  const f = await fixture(t);
  const sender = await f.connect();
  f.provided.result = {
    outcome: "refused",
    code: "mailbox_throttled",
    message: "Not sent.",
  };
  let mail = await f.send(await f.write(), sender);
  assert.equal(mail.status, "draft");
  assert.equal(mail.error.code, "mailbox_throttled");

  for (const answer of [{ outcome: "unknown" }, new Error("socket closed")]) {
    f.provided.result = answer;
    mail = await f.send(mail, sender);
    assert.equal(mail.status, "uncertain");
    assert.equal((await f.filed()).length, 0, "An unconfirmed email is not filed");
    await rejected(f.send(mail, sender), "email_not_draft");
    await rejected(f.mail.discard(member, mail.id, mail.revision), "email_not_draft");
    await rejected(
      f.mail.saveDraft(member, f.input({ id: mail.id, expectedRevision: mail.revision })),
      "email_not_draft",
    );
    await rejected(f.mail.file(member, mail.id), "email_not_sent");
    await rejected(f.mail.resolve(owner, mail.id, mail.revision, true), "not_found");
    mail = await f.mail.resolve(member, mail.id, mail.revision, false);
    assert.equal(mail.status, "draft");
  }
  f.provided.result = { outcome: "unknown" };
  mail = await f.send(mail, sender);
  const attempts = f.provided.sent.length;
  mail = await f.mail.resolve(member, mail.id, mail.revision, true);
  assert.equal(mail.status, "sent");
  assert.equal(mail.sentConfirmedBy, "author");
  assert.equal(f.provided.sent.length, attempts, "Confirming contacts nobody");
  assert.equal((await f.filed())[0].data.sha256, fileHash(f.provided.sent.at(-1)));
  await rejected(
    f.mail.resolve(member, mail.id, mail.revision, false),
    "email_not_uncertain",
  );
});

test(`${backend}: a server stopped mid-send leaves an email to check, and two presses send once`, async (t) => {
  const f = await fixture(t);
  const sender = await f.connect();
  const draft = await f.write();
  // While the first press is in flight, a second press and an early answer are refused.
  f.provided.during = async () => {
    f.provided.during = undefined;
    await rejected(f.send(draft, sender), "email_not_draft");
    const [busy] = (await f.mail.list(member)).items;
    assert.equal(busy.status, "sending");
    await rejected(
      f.mail.resolve(member, busy.id, busy.revision, false),
      "email_not_uncertain",
    );
  };
  await f.send(draft, sender);
  assert.equal(f.provided.sent.length, 1);

  const second = await f.write({ subject: "Fictional interruption" });
  const commit = f.store.commit.bind(f.store);
  f.store.commit = async (tenant, changes, condition) => {
    if (changes[0].kind === "outgoing" && changes[0].value.status === "sent")
      throw new Error("database stopped");
    return commit(tenant, changes, condition);
  };
  await assert.rejects(f.send(second, sender), /database stopped/);
  f.store.commit = commit;
  let [left] = (await f.mail.list(member)).items;
  assert.equal(left.status, "sending");
  f.clock.now = new Date(f.clock.now.getTime() + 121_000);
  [left] = (await f.mail.list(member)).items;
  assert.equal(left.status, "uncertain");
  await rejected(f.send(left, sender), "email_not_draft");
  assert.equal((await f.mail.resolve(member, left.id, left.revision, true)).status, "sent");
  assert.equal(f.provided.sent.length, 2);
});

test(`${backend}: a filing failure keeps the email marked sent and files the same bytes later`, async (t) => {
  const f = await fixture(t);
  const sender = await f.connect();
  const file = f.service.fileCorrespondence.bind(f.service);
  f.service.fileCorrespondence = async () => {
    throw new Error("storage paused");
  };
  const quiet = console.error;
  console.error = () => {};
  t.after(() => (console.error = quiet));
  const sent = await f.send(await f.write({ followUpDate: "2026-11-20" }), sender);
  assert.equal(sent.status, "sent");
  assert.equal(sent.correspondenceId, null);
  assert.equal(sent.error.code, "email_filing_interrupted");
  assert.equal((await f.mail.list(member)).items.length, 1, "Stays on the author's list");
  f.service.fileCorrespondence = file;
  const done = await f.mail.file(member, sent.id);
  assert.equal(done.error, null);
  assert.ok(done.correspondenceId && done.followUpTaskId);
  assert.equal(f.provided.sent.length, 1);
});

test(`${backend}: incomplete email, wrong-account records, other people's drafts and changed senders are refused before anything leaves`, async (t) => {
  const f = await fixture(t);
  const sender = await f.connect();
  for (const patch of [
    { to: [] },
    { subject: "" },
    { body: "  " },
    { body: "Hello {{contact}}" },
    { subject: "About {{what is needed}}" },
  ])
    await rejected(f.send(await f.write(patch), sender), "email_incomplete");
  const elsewhere = await f.document(f.other.id);
  await rejected(f.write({ documentIds: [elsewhere.id] }), "account_mismatch");
  await rejected(f.write({ replyToId: "missing" }), "account_mismatch");
  await rejected(f.write({ policyId: "missing" }), "account_mismatch");
  for (const patch of [
    { subject: "Hello\r\nBcc: hidden@example.test" },
    { to: ["client@example.test\r\nBcc: hidden@example.test"] },
    { to: ["client@example.test", "CLIENT@example.test"] },
  ])
    await assert.rejects(f.write(patch));

  const draft = await f.write();
  assert.deepEqual((await f.mail.list(owner)).items, [], "Drafts are private");
  const ownersMailbox = await f.connect(owner);
  await rejected(f.mail.discard(owner, draft.id, draft.revision), "not_found");
  await rejected(f.send(draft, ownersMailbox), "not_found");
  await rejected(f.send(draft, { ...sender, address: "old@example.test" }), "sender_changed");
  await rejected(f.send({ ...draft, revision: 9 }, sender), "email_changed");
  await rejected(f.mail.list(viewer), "permission_denied");
  await rejected(f.mail.list({ ...member, role: "admin" }), "permission_denied");

  // An archived or altered attachment stops the send.
  const attachment = await f.document(f.account.id);
  const attached = await f.write({ documentIds: [attachment.id] });
  const get = f.files.get.bind(f.files);
  f.files.get = async () => Buffer.from("%PDF- altered");
  await rejected(f.send(attached, sender), "document_integrity_failure");
  f.files.get = get;
  const read = f.repository.get.bind(f.repository);
  f.repository.get = async (tenant, kind, id) => {
    const record = await read(tenant, kind, id);
    return id === attachment.id
      ? { ...record, archivedAt: "2026-11-12T04:00:00.000Z" }
      : record;
  };
  await rejected(f.send(attached, sender), "account_mismatch");
  f.repository.get = read;

  await f.mail.disconnect(member, sender.id, sender.revision);
  await rejected(f.send(draft, sender), "sender_unavailable");
  assert.equal(
    (await f.store.get("agency", "senders", sender.id)).credentials,
    null,
  );
  assert.equal(f.provided.sent.length, 0);
});

test(`${backend}: sending stays off without the setting or in a demo, while drafts still download`, async (t) => {
  const f = await fixture(t);
  const sender = await f.connect();
  const attachment = await f.document(f.account.id);
  const draft = await f.write({
    body: "Hello {{contact}}",
    documentIds: [attachment.id],
  });
  for (const patch of [{ sending: false }, { allowedSend: () => false }, { vault: undefined }]) {
    const off = new OutgoingMail({ ...f.deps, ...patch });
    assert.deepEqual((await off.list(member)).providers, []);
    await rejected(off.connect(member, "gmail"), "sending_not_configured");
    const plain = await off.saveDraft(member, f.input());
    await rejected(
      off.send(member, plain.id, {
        expectedRevision: plain.revision,
        senderId: sender.id,
        from: sender.address,
      }),
      "sender_unavailable",
    );
    const raw = await off.download(member, draft.id);
    const parsed = await simpleParser(raw);
    assert.equal(parsed.headers.get("x-unsent"), "1");
    assert.equal(parsed.from, undefined, "The mail program supplies the sender");
    assert.equal(parsed.attachments.length, 1);
  }
  assert.equal(f.provided.sent.length, 0);
  assert.equal(
    (await f.mail.list(member)).items.every((m) => m.status === "draft"),
    true,
    "Downloading does not claim anything was sent",
  );
  const key = randomBytes(32).toString("base64");
  const env = {
    AMS_APP_URL: "https://ams.example.test",
    AMS_MAILBOX_ENCRYPTION_KEY: key,
    AMS_MAILBOX_GOOGLE_CLIENT_ID: "id",
    AMS_MAILBOX_GOOGLE_CLIENT_SECRET: "fictional",
  };
  assert.equal(mailboxRuntime(env).sending, false);
  assert.equal(mailboxRuntime({ ...env, AMS_MAILBOX_SEND: "1" }).sending, true);
  assert.equal(mailboxRuntime({ AMS_MAILBOX_SEND: "1" }).sending, false);
});

test(`${backend}: an iPhone photo is emailed as a JPEG while the account keeps the original`, async (t) => {
  const f = await fixture(t, "microsoft365");
  const sender = await f.connect();
  const bytes = await readFile(new URL("./fixtures/photo-letter.heic", import.meta.url));
  const photo = await f.document(f.account.id, "IMG_2041.HEIC", 0, bytes);
  const terms = await f.document(f.account.id);
  const draft = await f.write({ documentIds: [photo.id, terms.id] });
  const downloaded = await simpleParser(await f.mail.download(member, draft.id));
  await f.send(draft, sender);
  assert.equal(f.provided.sent.length, 1);
  for (const { attachments } of [downloaded, await simpleParser(f.provided.sent[0])]) {
    assert.deepEqual(
      attachments.map((a) => [a.filename, a.contentType]),
      [["IMG_2041.jpg", "image/jpeg"], ["terms.pdf", "application/pdf"]],
    );
    const { width, height } = pictureSize(attachments[0].content);
    assert.ok(height > width && height <= 2400, `${width} x ${height}`);
  }
  const [record] = await f.filed();
  assert.equal(record.data.sha256, fileHash(f.provided.sent[0]));
  assert.ok(record.data.documentIds.includes(photo.id), "The email links to the original");
  const kept = await f.repository.get("agency", "documents", photo.id);
  assert.ok((await f.files.get(kept.data.storageKey)).equals(bytes));

  // A photo that can't be opened, or too many of them: nobody is contacted.
  const broken = await f.document(f.account.id, "broken.heic", 0, bytes.subarray(0, 900));
  const [current] = (await f.mail.list(member)).senders;
  const unsent = await f.write({ documentIds: [broken.id] });
  await rejected(f.send(unsent, current), "photo_not_converted");
  const slow = new OutgoingMail({ ...f.deps, photoMs: 0 });
  const late = await f.write({ documentIds: [photo.id] });
  await rejected(
    slow.send(member, late.id, {
      expectedRevision: late.revision,
      senderId: current.id,
      from: current.address,
    }),
    "photos_slow",
  );
  const many = [];
  for (let n = 0; n < 9; n++) many.push((await f.document(f.account.id, `${n}.heic`, 0, bytes)).id);
  const crowded = await f.write({ documentIds: many });
  await rejected(f.send(crowded, current), "too_many_photos");
  assert.equal(f.provided.sent.length, 1);
  assert.deepEqual(
    (await f.mail.list(member)).items.map((m) => m.status),
    ["draft", "draft", "draft"],
  );
});

test(`${backend}: read and send consents cannot be exchanged for each other`, async (t) => {
  const f = await fixture(t);
  const now = f.clock.now;
  const query = async (purpose, who) => {
    const { authorizationUrl } = await startAuthorization(f.deps, who, "gmail", purpose, now);
    const state = new URL(authorizationUrl).searchParams.get("state");
    return new URLSearchParams({ state, code: "code" }).toString();
  };
  const reader = new Mailboxes(f.deps);
  await rejected(
    reader.complete(owner, "gmail", await query("send", owner)),
    "mailbox_authorization_invalid",
  );
  await rejected(
    f.mail.complete(owner, "gmail", await query("read", owner)),
    "mailbox_authorization_invalid",
  );
  await rejected(
    f.mail.complete(member, "gmail", await query("send", owner)),
    "mailbox_authorization_invalid",
  );
});

test(`${backend}: an expired permission refreshes, replies keep their thread, and Microsoft's size limit applies`, async (t) => {
  const f = await fixture(t, "microsoft365");
  const sender = await f.connect();
  const first = await f.send(await f.write(), sender);
  f.clock.now = new Date(f.clock.now.getTime() + 2 * 3600_000);
  await f.send(await f.write({ replyToId: first.correspondenceId }), sender);
  assert.equal(f.provided.refreshes, 1);
  const [original, reply] = await Promise.all(f.provided.sent.map((b) => simpleParser(b)));
  assert.equal(reply.inReplyTo, original.messageId);
  assert.ok([reply.references].flat().includes(original.messageId));

  const large = await f.document(f.account.id, "large.pdf", 2_400_000);
  const [current] = (await f.mail.list(member)).senders;
  await rejected(
    f.send(await f.write({ documentIds: [large.id] }), current),
    "email_too_large",
  );
  assert.equal(f.provided.sent.length, 2);
});

test(`${backend}: managers keep shared templates and each person keeps a signature`, async (t) => {
  const f = await fixture(t);
  const template = {
    id: randomUUID(),
    expectedRevision: null,
    name: "Fictional thanks",
    subject: "Thank you, {{account}}",
    body: "Thank you.",
  };
  await rejected(f.mail.saveTemplate(member, template), "permission_denied");
  const saved = await f.mail.saveTemplate(owner, template);
  assert.equal((await f.mail.list(member)).templates[0].name, template.name);
  const edited = await f.mail.saveTemplate(owner, {
    ...template,
    expectedRevision: saved.revision,
    name: "Fictional thank-you",
  });
  await f.mail.removeTemplate(owner, edited.id, edited.revision);
  assert.deepEqual((await f.mail.list(member)).templates, []);
  const sender = await f.connect();
  const signed = await f.mail.signature(member, sender.id, sender.revision, "Fictional Member\nAgency");
  await f.mail.disconnect(member, signed.id, signed.revision);
  assert.equal((await f.connect()).signature, signed.signature, "Reconnecting keeps it");
});

test("The provider's answer decides what is claimed, and credentials go only to fixed addresses", async () => {
  const answer = (response) => {
    const calls = [];
    return {
      calls,
      fetcher: async (url, init) => {
        calls.push({ url, init });
        if (response instanceof Error) throw response;
        return response;
      },
    };
  };
  const message = Buffer.from("Subject: Fictional\r\n\r\nHello");
  const run = async (provider, response) => {
    const a = answer(response);
    const result = await createMailSendClient(provider, "token", a).send(message);
    assert.equal(a.calls.length, 1, "One request, no retries");
    assert.equal(a.calls[0].init.redirect, "error");
    return { result, ...a.calls[0] };
  };
  const gmail = await run("gmail", Response.json({ id: "abc", threadId: "t" }));
  assert.deepEqual(gmail.result, { outcome: "accepted", messageId: "abc" });
  assert.equal(
    gmail.url,
    "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media",
  );
  assert.equal(gmail.init.headers["Content-Type"], "message/rfc822");
  assert.deepEqual(Buffer.from(gmail.init.body), message);
  const graph = await run("microsoft365", new Response(null, { status: 202 }));
  assert.deepEqual(graph.result, { outcome: "accepted", messageId: null });
  assert.equal(graph.url, "https://graph.microsoft.com/v1.0/me/sendMail");
  assert.equal(graph.init.headers["Content-Type"], "text/plain");
  assert.equal(graph.init.body, message.toString("base64"));
  // Accepted with an unreadable body is still accepted: calling it unsent invites a duplicate.
  assert.deepEqual((await run("gmail", new Response("?"))).result, {
    outcome: "accepted",
    messageId: null,
  });
  for (const status of [400, 401, 403, 404, 413, 429]) {
    const { result } = await run("gmail", new Response("private detail", { status }));
    assert.equal(result.outcome, "refused", String(status));
    assert.doesNotMatch(result.message, /private detail/);
    assert.match(result.message, /not sent/i);
  }
  for (const response of [
    new Response("", { status: 500 }),
    new Response("", { status: 503 }),
    new Response("", { status: 408 }),
    new TypeError("fetch failed"),
  ])
    assert.equal((await run("microsoft365", response)).result.outcome, "unknown");

  const user = answer(
    Response.json({ sub: "1", email: "member@example.test", email_verified: true }),
  );
  assert.deepEqual(await createMailSendClient("gmail", "token", user).identity(), {
    address: "member@example.test",
    remoteId: "1",
  });
  const unverified = answer(
    Response.json({ sub: "1", email: "member@example.test", email_verified: false }),
  );
  await rejected(
    createMailSendClient("gmail", "token", unverified).identity(),
    "mailbox_identity_unavailable",
  );
});

test("Templates fill from the record and leave every unknown value visible", () => {
  assert.equal(
    fillEmailTemplate("{{account}} {{ policy }} {{contact}} {{constructor}}", {
      account: "Fictional $& Workshop",
      policy: "P-1",
    }),
    "Fictional $& Workshop P-1 {{contact}} {{constructor}}",
  );
  assert.deepEqual(emailBlanks("{{a}} {{b c}} {{a}}"), ["{{a}}", "{{b c}}"]);
  assert.equal(new Set(AMS_EMAIL_STARTERS.map((s) => s.id)).size, AMS_EMAIL_STARTERS.length);
});
