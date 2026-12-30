import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { FirestorePortal } from "../../dist/firebase/firestore-portal.js";
import { FirestorePortalUploads } from "../../dist/firebase/portal-uploads.js";
import { FirestoreAmsRepository } from "../../dist/firebase/firestore-repository.js";
import { AmsService } from "../../dist/service.js";
import { AmsError } from "../../dist/repository.js";

if (
  !/^(127\.0\.0\.1|localhost):\d+$/.test(
    process.env.FIRESTORE_EMULATOR_HOST || "",
  )
)
  throw new Error("Upload tests require the local Firestore emulator.");

test("portal uploads quarantine, scan and recover atomically", async (t) => {
  const app = initializeApp(
    { projectId: "demo-openams-auth" },
    `uploads-${randomUUID()}`,
  );
  const db = getFirestore(app);
  t.after(() => deleteApp(app));
  async function fixture() {
    const tenant = randomUUID(),
      objects = new Map();
    let now = new Date(),
      enabled = true,
      identity = true,
      scan = async () => ({ status: "clean", engine: "fixture/1" });
    let failCopy = false,
      failDelete = false,
      failQuarantine = false;
    const principal = {
      subject: "client",
      issuer: "fixture",
      email: "client@example.test",
      authTime: Math.floor(now.getTime() / 1000),
      secondFactor: true,
    };
    const proof = {
      verify: async () => principal,
      active: async () => {
        if (!identity) throw new AmsError(401, "revoked", "Revoked");
      },
    };
    const store = new FirestorePortal(db, proof, () => now);
    const repository = new FirestoreAmsRepository(db),
      members = async () => [];
    const service = new AmsService({ repository, members });
    const actor = {
      tenantId: tenant,
      userId: "staff",
      name: "Avery Example",
      role: "admin",
    };
    const account = (
      await service.execute(actor, {
        id: randomUUID(),
        action: "create",
        kind: "accounts",
        data: { name: "Fictional Workshop" },
      })
    ).records[0];
    await store.save(tenant, "staff", {
      site: `meadow-${tenant.slice(0, 8)}`,
      name: "Meadow Insurance",
      shortName: "Meadow",
      accent: "forest",
      logo: null,
      supportEmail: "help@meadow.example",
      supportPhone: "",
      privacyUrl: "https://meadow.example/privacy",
      termsUrl: "https://meadow.example/terms",
      published: true,
      version: 0,
    });
    const invite = await store.invite(tenant, "staff", {
      accountId: account.id,
      name: "Fictional Client",
      email: principal.email,
    });
    const token = await store.session(tenant, {
      idToken: "fixture",
      invitation: invite.token,
    });
    const access = await store.authenticate(token);
    const files = {
      async put(key, bytes) {
        if (key.startsWith("portal-quarantine/") && failQuarantine)
          throw new Error("Interrupted before bytes were written");
        if (objects.has(key)) assert.deepEqual(objects.get(key), bytes);
        else objects.set(key, Buffer.from(bytes));
        if (key.startsWith("ams-documents/") && failCopy)
          throw new Error("Process stopped after object creation");
      },
      async get(key) {
        if (!objects.has(key)) throw new Error("Missing object");
        return objects.get(key);
      },
      async remove(key) {
        if (failDelete)
          throw Object.assign(new Error("Delete forbidden"), { code: 403 });
        objects.delete(key);
      },
    };
    const jobs = db
      .collection("portal_agencies")
      .doc(tenant)
      .collection("uploads");
    const options = {
      namespace: "fixture-bucket",
      quarantine: files,
      permanent: files,
      scanner: { scan: (bytes) => scan(bytes) },
      storageLimit: 1000000,
      members,
      enabled: async () => enabled,
      identityActive: proof.active,
      now: () => now,
      outbox: {
        enqueue(tx, selected, event) {
          tx.create(
            db
              .collection("portal_agencies")
              .doc(selected)
              .collection("mail_events")
              .doc(event.id),
            event,
          );
        },
      },
    };
    const uploads = new FirestorePortalUploads(db, options);
    const bytes = Buffer.from("Fictional document contents");
    return {
      tenant,
      access,
      store,
      service,
      actor,
      account,
      repository,
      objects,
      jobs,
      uploads,
      bytes,
      options,
      scan(fn) {
        scan = fn;
      },
      failCopy(value) {
        failCopy = value;
      },
      failDelete(value) {
        failDelete = value;
      },
      failQuarantine(value) {
        failQuarantine = value;
      },
      disableIdentity() {
        identity = false;
      },
      disableAgency() {
        enabled = false;
      },
      advance(ms) {
        now = new Date(now.getTime() + ms);
      },
      quota: async () =>
        Number(
          (
            await db
              .collection("identity_limits")
              .doc(`agency_storage_${tenant}`)
              .get()
          ).get("count") || 0,
        ),
      documents: async () =>
        (await repository.list(tenant, "documents", { limit: 100 })).items,
      upload: async (id = randomUUID()) =>
        uploads.upload(access, id, "document.txt", bytes),
    };
  }
  await t.test(
    "concurrent retries reserve once; only a scanned file, share, request and notification commit",
    async () => {
      const f = await fixture(),
        id = randomUUID();
      await Promise.all([f.upload(id), f.upload(id)]);
      assert.equal(await f.quota(), f.bytes.length * 2);
      assert.equal((await f.documents()).length, 0);
      assert.equal(
        (await f.uploads.list(f.tenant, f.account.id))[0].state,
        "queued",
      );
      assert.equal((await f.uploads.list(f.tenant, "other-account")).length, 0);
      assert.equal((await f.uploads.list(randomUUID())).length, 0);
      await assert.rejects(
        f.uploads.upload(f.access, id, "changed.txt", f.bytes),
        { code: "retry_mismatch" },
      );
      await Promise.all([f.uploads.run([f.tenant]), f.uploads.run([f.tenant])]);
      const documents = await f.documents();
      assert.equal(documents.length, 1);
      assert.equal(await f.store.shared(f.tenant, documents[0].id), true);
      // Sent on its own, the file opens a request that names it and carries it.
      const [request, ...others] = await f.store.list(f.tenant, "requests");
      assert.equal(others.length, 0);
      assert.equal(request.title, "Sent a file: document.txt");
      assert.deepEqual(
        request.messages.map(({ body, attachments }) => [body, attachments]),
        [
          [
            "Sent a file.",
            [
              {
                id: documents[0].id,
                name: "document.txt",
                bytes: f.bytes.length,
              },
            ],
          ],
        ],
      );
      assert.equal(
        (
          await db
            .collection("portal_agencies")
            .doc(f.tenant)
            .collection("mail_events")
            .get()
        ).size,
        1,
      );
      assert.equal(await f.quota(), f.bytes.length);
      assert.equal(f.objects.size, 1);
      assert.equal((await f.uploads.list(f.tenant)).length, 0);
      assert.equal((await f.upload(id)).state, "published");
      await f.uploads.run([f.tenant]);
      assert.equal((await f.documents()).length, 1);
    },
  );
  await t.test(
    "a crash after copying bytes is retried without duplicate documents or storage charges",
    async () => {
      const f = await fixture(),
        job = await f.upload();
      f.failCopy(true);
      await f.uploads.run([f.tenant]);
      assert.equal((await f.documents()).length, 0);
      assert.equal(f.objects.size, 2);
      f.failCopy(false);
      f.advance(121000);
      await f.uploads.run([f.tenant]);
      assert.equal((await f.jobs.doc(job.id).get()).get("state"), "published");
      assert.equal((await f.documents()).length, 1);
      assert.equal(await f.quota(), f.bytes.length);
    },
  );
  await t.test(
    "infected bytes never acquire a document or share; confirmed cleanup releases quota once",
    async () => {
      const f = await fixture();
      f.scan(async () => ({ status: "infected", engine: "fixture/1" }));
      const job = await f.upload();
      await f.uploads.run([f.tenant]);
      assert.equal((await f.jobs.doc(job.id).get()).get("state"), "rejected");
      assert.equal((await f.upload(job.id)).state, "rejected");
      assert.equal((await f.documents()).length, 0);
      assert.equal(await f.quota(), f.bytes.length * 2);
      f.advance(48 * 3600000 + 1);
      await f.uploads.run([f.tenant]);
      await f.uploads.run([f.tenant]);
      assert.equal(f.objects.size, 0);
      assert.equal(await f.quota(), 0);
    },
  );
  await t.test(
    "a refused file says why to its own client, and leaves their page after two weeks",
    async () => {
      const f = await fixture();
      f.scan(async () => ({
        status: "infected",
        engine: "fixture/1",
        reason: "encrypted",
      }));
      const job = await f.upload();
      await f.uploads.run([f.tenant]);
      const seen = async (account = f.account.id) =>
        (await f.uploads.list(f.tenant, account)).map((row) => [
          row.id,
          row.state,
          row.reason,
        ]);
      assert.deepEqual(await seen(), [[job.id, "rejected", "encrypted"]]);
      assert.deepEqual(await seen("other-account"), []);
      assert.equal((await f.upload(job.id)).reason, "encrypted");
      // Its bytes are long gone by then.
      f.advance(13 * 24 * 3600000);
      await f.uploads.run([f.tenant]);
      assert.equal(f.objects.size, 0);
      assert.deepEqual(await seen(), [[job.id, "rejected", "encrypted"]]);
      f.advance(24 * 3600000 + 1);
      assert.deepEqual(await seen(), []);
    },
  );
  await t.test(
    "quota is not released when deletion is forbidden; a later cleanup preserves published bytes",
    async () => {
      const f = await fixture();
      await f.upload();
      f.failDelete(true);
      await f.uploads.run([f.tenant]);
      assert.equal((await f.documents()).length, 1);
      assert.equal(await f.quota(), f.bytes.length * 2);
      f.failDelete(false);
      await f.uploads.run([f.tenant]);
      assert.equal(await f.quota(), f.bytes.length);
      assert.equal(f.objects.size, 1);
    },
  );
  await t.test(
    "revocation during scanning rolls back the document, share, receipt and request together",
    async () => {
      const f = await fixture();
      const job = await f.upload();
      f.scan(async () => {
        await f.store.revoke(f.tenant, "staff", f.access.id);
        return { status: "clean", engine: "fixture/1" };
      });
      await f.uploads.run([f.tenant]);
      assert.equal((await f.documents()).length, 0);
      assert.equal((await f.store.list(f.tenant, "requests")).length, 0);
      assert.equal((await f.jobs.doc(job.id).get()).get("state"), "cancelled");
      f.advance(48 * 3600000 + 1);
      await f.uploads.run([f.tenant]);
      assert.equal(f.objects.size, 0);
      assert.equal(await f.quota(), 0);
    },
  );
  await t.test(
    "archiving during scanning and provider revocation prevent publication",
    async () => {
      for (const mode of ["archive", "identity", "agency"]) {
        const f = await fixture();
        const job = await f.upload();
        if (mode === "identity") f.disableIdentity();
        if (mode === "agency") f.disableAgency();
        if (mode === "archive")
          f.scan(async () => {
            await f.service.execute(f.actor, {
              id: randomUUID(),
              action: "archive",
              kind: "accounts",
              recordId: f.account.id,
              expectedVersion: f.account.version,
              reason: "Fictional archival test",
            });
            return { status: "clean", engine: "fixture/1" };
          });
        await f.uploads.run([f.tenant]);
        assert.equal((await f.documents()).length, 0);
        assert.equal(
          (await f.jobs.doc(job.id).get()).get("state"),
          "cancelled",
        );
      }
    },
  );
  await t.test(
    "scanner outages, abandoned ingestion and stale worker leases remain recoverable",
    async () => {
      const f = await fixture();
      const job = await f.upload();
      f.scan(async () => {
        throw new Error("Scanner offline");
      });
      await f.uploads.run([f.tenant]);
      assert.equal((await f.documents()).length, 0);
      f.advance(121000);
      f.scan(async () => ({ status: "clean", engine: "fixture/1" }));
      await f.jobs.doc(job.id).update({
        state: "processing",
        lease: "dead-worker",
        availableAt: Timestamp.fromMillis(1),
      });
      await f.uploads.run([f.tenant]);
      assert.equal((await f.documents()).length, 1);
      const abandoned = await fixture();
      abandoned.failQuarantine(true);
      await assert.rejects(abandoned.upload());
      assert.equal(await abandoned.quota(), abandoned.bytes.length * 2);
      abandoned.advance(48 * 3600000 + 1);
      await abandoned.uploads.run([abandoned.tenant]);
      assert.equal(await abandoned.quota(), 0);
    },
  );
  await t.test(
    "storage limits, changed restore namespace and cross-account reuse fail closed",
    async () => {
      const f = await fixture();
      const constrained = new FirestorePortalUploads(db, {
        ...f.options,
        storageLimit: 1,
      });
      await assert.rejects(
        constrained.upload(f.access, randomUUID(), "document.txt", f.bytes),
        { code: "storage_quota_exceeded" },
      );
      const job = await f.upload();
      const restored = new FirestorePortalUploads(db, {
        ...f.options,
        namespace: "isolated-restore-bucket",
      });
      await restored.run([f.tenant]);
      assert.equal((await f.documents()).length, 0);
      await assert.rejects(
        f.uploads.upload(
          { ...f.access, accountId: "foreign" },
          job.id,
          "document.txt",
          f.bytes,
        ),
        { code: "upload_closed" },
      );
    },
  );
  await t.test(
    "a file sent from a conversation joins it with its share and notification, or opens its own request when it cannot",
    async () => {
      const f = await fixture();
      const at = new Date().toISOString();
      const requests = db
        .collection("portal_agencies")
        .doc(f.tenant)
        .collection("requests");
      const conversation = (accountId, messages = 1) => ({
        id: randomUUID(),
        kind: "message",
        title: "Fictional conversation",
        body: "First message",
        policyId: null,
        accountId,
        clientName: "Fictional Client",
        status: "waiting",
        ownerId: null,
        version: 1,
        createdAt: at,
        updatedAt: at,
        messages: Array.from({ length: messages }, () => ({
          id: randomUUID(),
          author: "Fictional Client",
          audience: "client",
          body: "First message",
          at,
        })),
      });
      const stored = async (id) =>
        JSON.parse((await requests.doc(id).get()).get("value"));
      const notified = async (id) =>
        (
          await db
            .collection("portal_agencies")
            .doc(f.tenant)
            .collection("mail_events")
            .doc(`upload_${id}`)
            .get()
        ).get("requestId");
      const target = await f.store.create(
        f.tenant,
        f.access.id,
        conversation(f.account.id),
      );
      const id = randomUUID();
      const job = await f.uploads.upload(
        f.access,
        id,
        "document.txt",
        f.bytes,
        target.id,
      );
      assert.equal(job.requestId, target.id);
      // One upload cannot be pointed at another conversation, or at none.
      for (const other of [randomUUID(), undefined])
        await assert.rejects(
          f.uploads.upload(f.access, id, "document.txt", f.bytes, other),
          { code: "retry_mismatch" },
        );
      assert.equal((await stored(target.id)).version, 1);
      await Promise.all([f.uploads.run([f.tenant]), f.uploads.run([f.tenant])]);
      const [document] = await f.documents();
      assert.equal(document.data.category, "correspondence");
      const joined = await stored(target.id);
      assert.equal((await requests.get()).size, 1);
      assert.deepEqual(
        joined.messages.slice(1).map(({ id, audience, body, attachments }) => ({
          id,
          audience,
          body,
          attachments,
        })),
        [
          {
            id,
            audience: "client",
            body: "Sent a file.",
            attachments: [
              { id: document.id, name: "document.txt", bytes: f.bytes.length },
            ],
          },
          {
            id: joined.messages[2].id,
            audience: "event",
            body: "Status changed to open.",
            attachments: undefined,
          },
        ],
      );
      assert.deepEqual([joined.status, joined.version], ["open", 2]);
      assert.equal(await f.store.shared(f.tenant, document.id), true);
      assert.equal(await notified(id), target.id);
      // A second pass, and the same upload sent again, add nothing.
      await f.uploads.upload(f.access, id, "document.txt", f.bytes, target.id);
      await f.uploads.run([f.tenant]);
      assert.equal((await stored(target.id)).version, 2);
      assert.equal((await f.documents()).length, 1);

      // A conversation that is gone, another account's, or full: the checked file
      // still reaches the team, as a request of its own, and the target is untouched.
      const foreign = conversation("another-account");
      const full = conversation(f.account.id, 500);
      for (const row of [foreign, full])
        await requests.doc(row.id).set({
          accountId: row.accountId,
          value: JSON.stringify(row),
        });
      for (const [index, elsewhere] of [
        randomUUID(),
        foreign.id,
        full.id,
      ].entries()) {
        const own = randomUUID();
        await f.uploads.upload(
          f.access,
          own,
          `fallback-${index}.txt`,
          Buffer.from(`Fictional fallback ${index}`),
          elsewhere,
        );
        await f.uploads.run([f.tenant]);
        const opened = await stored(own);
        assert.equal(opened.title, `Sent a file: fallback-${index}.txt`);
        assert.equal(
          opened.messages[0].attachments[0].name,
          `fallback-${index}.txt`,
        );
        assert.equal(opened.accountId, f.account.id);
        assert.equal(await notified(own), own);
      }
      assert.deepEqual(await stored(foreign.id), foreign);
      assert.deepEqual(await stored(full.id), full);
      assert.equal((await f.documents()).length, 4);

      // The store's own path for a file that needs no scan step.
      const direct = {
        messageId: randomUUID(),
        id: document.id,
        name: "document.txt",
        bytes: f.bytes.length,
        accountId: f.account.id,
      };
      const added = await f.store.sendFile(
        f.tenant,
        f.access.id,
        f.account.id,
        target.id,
        direct,
        "Fictional Client",
      );
      assert.equal(added.version, 3);
      assert.equal(added.messages.at(-1).id, direct.messageId);
      assert.equal(
        (
          await f.store.sendFile(
            f.tenant,
            f.access.id,
            f.account.id,
            target.id,
            direct,
            "Fictional Client",
          )
        ).version,
        3,
      );
      await assert.rejects(
        f.store.sendFile(
          f.tenant,
          f.access.id,
          f.account.id,
          foreign.id,
          direct,
          "Fictional Client",
        ),
        { code: "not_found" },
      );
      await assert.rejects(
        f.store.sendFile(
          f.tenant,
          f.access.id,
          "another-account",
          foreign.id,
          { ...direct, accountId: "another-account" },
          "Fictional Client",
        ),
        { code: "portal_session_ended" },
      );
      await assert.rejects(
        f.store.sendFile(
          f.tenant,
          f.access.id,
          f.account.id,
          full.id,
          direct,
          "Fictional Client",
        ),
        { code: "conversation_full" },
      );
    },
  );
  await t.test(
    "a scan finishing after the worker deadline cannot publish with its expired lease",
    async () => {
      const f = await fixture(),
        job = await f.upload();
      let finish;
      f.scan(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const worker = new FirestorePortalUploads(db, {
        ...f.options,
        operationTimeoutMs: 2000,
      });
      await worker.run([f.tenant]);
      assert.equal((await f.jobs.doc(job.id).get()).get("state"), "queued");
      assert.equal(typeof finish, "function");
      finish({ status: "clean", engine: "fixture/1" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal((await f.documents()).length, 0);
    },
  );
});
