import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { AmsError } from "../../dist/repository.js";
import { FirestorePortal } from "../../dist/firebase/firestore-portal.js";
import { FirestorePortalOutbox } from "../../dist/firebase/portal-outbox.js";
import {
  PortalMailFailure,
  portalMailSecrets,
} from "../../dist/portal-mail.js";

if (
  !/^(127\.0\.0\.1|localhost):\d+$/.test(
    process.env.FIRESTORE_EMULATOR_HOST || "",
  )
)
  throw new Error("Outbox tests require the local Firestore emulator.");
test("portal mail survives retries and rechecks every recipient without leaking contents", async (t) => {
  const app = initializeApp(
    { projectId: "demo-openams-auth" },
    `mail-${randomUUID()}`,
  );
  const db = getFirestore(app);
  t.after(() => deleteApp(app));
  const tenant = randomUUID(),
    foreign = randomUUID();
  let now = new Date(),
    disabled = false,
    archived = false,
    behavior = "accept";
  const sent = [];
  const principal = {
    subject: "client",
    issuer: "fixture",
    email: "client@example.test",
    authTime: Math.floor(now.getTime() / 1000),
    secondFactor: true,
  };
  const proof = { verify: async () => principal, active: async () => {} };
  const outbox = new FirestorePortalOutbox(db, {
    now: () => now,
    sendTimeoutMs: 100,
    origin: "https://portal.example",
    secrets: portalMailSecrets(randomBytes(32).toString("base64")),
    enabled: async (selected) => selected === tenant && !disabled,
    accountActive: async (_tenant, account) =>
      account === "account" && !archived,
    members: async () => {
      if (behavior === "unavailable") throw new AmsError(503, "offices_unavailable", "Try again");
      return [{ id: "staff", email: "staff@example.test", role: "admin", active: true }];
    },
    identityActive: proof.active,
    memberActive: async () => true,
    send: async (message) => {
      sent.push(message);
      if (behavior === "retry") throw new PortalMailFailure("retry");
      if (behavior === "failed") throw new PortalMailFailure("failed");
      if (behavior === "uncertain")
        throw new Error("Connection ended after submission");
      if (behavior === "hang") await new Promise(() => {});
    },
  });
  const store = new FirestorePortal(db, proof, () => now, { outbox });
  const collection = (name) =>
    db.collection("portal_agencies").doc(tenant).collection(name);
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
  let grant;
  await t.test(
    "invitation, encrypted outbox and audit commit together; concurrent workers send once",
    async () => {
      const invitation = await store.invite(tenant, "staff", {
        accountId: "account",
        name: "Fictional Client",
        email: principal.email,
      });
      grant = invitation.grant;
      const event = await collection("mail_events")
        .doc(`invite_${grant.id}`)
        .get();
      assert.equal(event.get("state"), "queued");
      assert.ok(!JSON.stringify(event.data()).includes(invitation.token));
      await Promise.all([outbox.run([tenant]), outbox.run([tenant])]);
      assert.equal(sent.length, 1);
      assert.equal(new URL(sent[0].link).hash, `#invite=${invitation.token}`);
      assert.equal((await outbox.list(tenant))[0].state, "accepted");
      assert.ok(
        !JSON.stringify(await outbox.list(tenant)).includes(invitation.token),
      );
      await store.session(tenant, {
        idToken: "verified-fixture",
        invitation: invitation.token,
      });
    },
  );
  const request = () => ({
    id: randomUUID(),
    kind: "message",
    title: "PRIVATE title",
    body: "PRIVATE message",
    policyId: null,
    accountId: "account",
    clientName: "PRIVATE name",
    status: "open",
    ownerId: null,
    version: 1,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    messages: [],
  });
  await t.test(
    "idempotent client request creates one staff notification; reply reaches accepted client",
    async () => {
      const item = request();
      await Promise.all([
        store.create(tenant, grant.id, item),
        store.create(tenant, grant.id, item),
      ]);
      const before = sent.length;
      behavior = "unavailable";
      await outbox.run([tenant]);
      assert.equal(sent.length, before);
      behavior = "accept";
      now = new Date(now.getTime() + 121_000);
      await outbox.run([tenant]);
      assert.equal(sent.length, before + 1);
      assert.equal(sent.at(-1).to, "staff@example.test");
      assert.ok(!JSON.stringify(sent.at(-1)).includes("PRIVATE"));
      await store.update(
        tenant,
        "staff",
        null,
        item.id,
        {
          id: randomUUID(),
          version: 1,
          body: "PRIVATE reply",
          status: "waiting",
          ownerId: "staff",
        },
        "Agency Teammate",
      );
      await outbox.run([tenant]);
      assert.equal(sent.at(-1).to, principal.email);
      assert.equal(sent.at(-1).kind, "client_update");
      const sentBefore = sent.length;
      const eventCountBefore = await collection("mail_events").get();
      const note = await store.update(
        tenant,
        "staff",
        null,
        item.id,
        {
          id: randomUUID(),
          version: 2,
          body: "PRIVATE internal note",
          internal: true,
        },
        "Agency Teammate",
      );
      assert.equal(note.messages.at(-1).audience, "internal");
      assert.equal(note.status, "waiting");
      await outbox.run([tenant]);
      assert.equal(sent.length, sentBefore);
      assert.equal(
        (await collection("mail_events").get()).size,
        eventCountBefore.size,
      );
      await assert.rejects(
        store.update(
          tenant,
          grant.id,
          "account",
          item.id,
          { id: randomUUID(), version: 3, body: "Invalid", internal: true },
          "Client",
        ),
        { status: 403 },
      );
    },
  );
  await t.test(
    "definite transient rejection retries with backoff and unknown acceptance does not",
    async () => {
      const before = sent.length,
        item = request();
      behavior = "retry";
      await store.create(tenant, grant.id, item);
      await outbox.run([tenant]);
      assert.equal(sent.length, before + 1);
      await outbox.run([tenant]);
      assert.equal(sent.length, before + 1);
      now = new Date(now.getTime() + 61000);
      behavior = "accept";
      await outbox.run([tenant]);
      assert.equal(sent.length, before + 2);
      behavior = "uncertain";
      const next = request();
      await store.create(tenant, grant.id, next);
      await outbox.run([tenant]);
      const job = (await outbox.list(tenant)).find(
        (j) => j.requestId === next.id,
      );
      assert.equal(job.state, "uncertain");
      const attempts = sent.length;
      now = new Date(now.getTime() + 300000);
      behavior = "accept";
      await outbox.run([tenant]);
      assert.equal(sent.length, attempts);
      await assert.rejects(outbox.retry(tenant, "staff", job.id, false), {
        code: "delivery_review_required",
      });
      await outbox.retry(tenant, "staff", job.id, true);
      await outbox.run([tenant]);
      assert.equal(sent.length, attempts + 1);
    },
  );
  await t.test(
    "a worker that dies during a send is reconciled as uncertain, never silently replayed",
    async () => {
      const item = request();
      await store.create(tenant, grant.id, item);
      behavior = "failed";
      await outbox.run([tenant]);
      const job = (await outbox.list(tenant)).find(
        (j) => j.requestId === item.id,
      );
      await collection("mail_deliveries")
        .doc(job.id)
        .update({
          state: "sending",
          availableAt: Timestamp.fromMillis(now.getTime() - 1),
          lease: "crashed",
        });
      behavior = "accept";
      const before = sent.length;
      await outbox.run([tenant]);
      assert.equal(sent.length, before);
      assert.equal(
        (await collection("mail_deliveries").doc(job.id).get()).get("state"),
        "uncertain",
      );
    },
  );
  await t.test(
    "a stalled mail transport becomes uncertain within a bounded deadline",
    async () => {
      const item = request();
      await store.create(tenant, grant.id, item);
      behavior = "hang";
      await outbox.run([tenant]);
      behavior = "accept";
      assert.equal(
        (await outbox.list(tenant)).find((row) => row.requestId === item.id)
          .state,
        "uncertain",
      );
    },
  );
  await t.test(
    "revocation, replacement, archival and closed agencies cancel queued work",
    async () => {
      const item = request();
      await store.create(tenant, grant.id, item);
      archived = true;
      const before = sent.length;
      await outbox.run([tenant]);
      assert.equal(sent.length, before);
      archived = false;
      const item2 = request();
      await store.create(tenant, grant.id, item2);
      disabled = true;
      await outbox.run([tenant]);
      assert.equal(sent.length, before);
      disabled = false;
      await store.update(
        tenant,
        "staff",
        null,
        item.id,
        {
          id: randomUUID(),
          version: 1,
          body: "Client update",
          status: "waiting",
          ownerId: null,
        },
        "Agency",
      );
      await store.revoke(tenant, "staff", grant.id);
      await outbox.run([tenant]);
      assert.equal(sent.length, before);
      const first = await store.invite(tenant, "staff", {
        accountId: "account",
        name: "Client",
        email: principal.email,
      });
      const replacement = await store.invite(tenant, "staff", {
        accountId: "account",
        name: "Client",
        email: principal.email,
      });
      await outbox.run([tenant]);
      assert.equal(sent.length, before + 1);
      assert.ok(!sent.at(-1).link.includes(first.token));
      assert.ok(sent.at(-1).link.includes(replacement.token));
      assert.equal((await outbox.list(foreign)).length, 0);
    },
  );
  await t.test(
    "mail admission is durable across workers and bounds aliases per agency",
    async () => {
      const addresses = [
        "person+one@gmail.com",
        "p.e.r.s.o.n+two@gmail.com",
        "person@gmail.com",
        "person+four@gmail.com",
      ];
      assert.equal(await outbox.admitSignIn(tenant, addresses[0]), false);
      for (const [index, email] of addresses.entries()) {
        const { token } = await store.invite(tenant, "staff", {
          accountId: "account",
          name: "Fixture",
          email,
        });
        assert.equal(await outbox.admitSignIn(foreign, email, token), false);
        assert.equal(
          await outbox.admitSignIn(tenant, addresses[(index + 1) % 4], token),
          false,
        );
        assert.equal(await outbox.admitSignIn(tenant, email, token), index < 3);
      }
    },
  );
  await t.test(
    "reported bounces suppress future mail until an audited review",
    async () => {
      // A current accepted grant is required after the earlier revocation test.
      const invitation = await store.invite(tenant, "staff", {
        accountId: "account",
        name: "Client",
        email: principal.email,
      });
      await store.session(tenant, {
        idToken: "fixture",
        invitation: invitation.token,
      });
      grant = invitation.grant;
      const item = request();
      await store.create(tenant, grant.id, item);
      await outbox.run([tenant]);
      const job = (await outbox.list(tenant)).find(
        (row) => row.requestId === item.id,
      );
      await outbox.report(tenant, "staff", job.id, {
        outcome: "bounced",
        reference: "fixture-provider-event",
      });
      const count = sent.length;
      const suppressed = request();
      await store.create(tenant, grant.id, suppressed);
      await outbox.run([tenant]);
      assert.equal(sent.length, count);
      assert.equal(
        await outbox.admitSignIn(tenant, "staff@example.test"),
        false,
      );
      await assert.rejects(
        outbox.report(foreign, "staff", job.id, {
          outcome: "delivered",
          reference: "foreign",
        }),
        { code: "delivery_not_reviewable" },
      );
      // Correcting a receipt must not silently remove or strand the mailbox block.
      await outbox.report(tenant, "staff", job.id, {
        outcome: "delivered",
        reference: "fixture-corrected-provider-event",
      });
      assert.equal(
        (await outbox.list(tenant)).find((row) => row.id === job.id)
          .mailBlocked,
        true,
      );
      assert.equal(
        await outbox.admitSignIn(tenant, "staff@example.test"),
        false,
      );
      await outbox.resume(tenant, "staff", job.id);
      assert.equal(
        (await outbox.list(tenant)).find((row) => row.id === job.id)
          .mailBlocked,
        false,
      );
      const next = request();
      await store.create(tenant, grant.id, next);
      await outbox.run([tenant]);
      assert.equal(sent.length, count + 1);
    },
  );
  await t.test(
    "historical withdrawals do not block fanout and a failing page yields to later events",
    async () => {
      const item = request();
      await store.create(tenant, grant.id, item);
      await outbox.run([tenant]);
      const batch = db.batch();
      for (let i = 0; i < 125; i++) {
        batch.set(collection("grants").doc("historical-" + i), {
          accountId: grant.accountId,
          principalKey: "retired",
          value: JSON.stringify({ ...grant, revokedAt: now.toISOString() }),
        });
      }
      await batch.commit();
      const before = sent.length;
      await store.update(
        tenant,
        "staff",
        null,
        item.id,
        {
          id: randomUUID(),
          version: 1,
          body: "Fictional update",
          status: "waiting",
          ownerId: "staff",
        },
        "Agency Teammate",
      );
      // Model an unavailable team directory for older jobs while client mail remains deliverable.
      const broken = db.batch();
      const badRequest = randomUUID();
      broken.set(collection("requests").doc(badRequest), {
        value: "unreadable fixture",
      });
      for (let i = 0; i < 20; i++) {
        broken.set(collection("mail_events").doc("postpone-" + i), {
          state: "queued",
          kind: "team_update",
          accountId: grant.accountId,
          requestId: badRequest,
          readyAt: Timestamp.fromMillis(now.getTime() - 1000),
          createdAt: Timestamp.fromDate(now),
          expiresAt: Timestamp.fromMillis(now.getTime() + 60000),
        });
      }
      await broken.commit();
      assert.equal((await outbox.run([tenant])).failed, 20);
      await outbox.run([tenant]);
      assert.equal(sent.length, before + 1);
      assert.equal(sent.at(-1).to, principal.email);
      assert.equal(await outbox.admitSignIn(tenant, principal.email), true);
      assert.equal(await outbox.admitSignIn(foreign, principal.email), false);
    },
  );

  await t.test(
    "delivery and pending-event pages keep timestamp ties and tenants separate",
    async () => {
      const isolated = randomUUID();
      const stamp = Timestamp.fromDate(now);
      for (const [section, collection] of [
        ["events", "mail_events"],
        ["deliveries", "mail_deliveries"],
      ]) {
        const batch = db.batch();
        for (let i = 0; i < 31; i++)
          batch.create(
            db
              .collection("portal_agencies")
              .doc(isolated)
              .collection(collection)
              .doc("fixture-" + i),
            {
              accountId: "fixture",
              kind: "invitation",
              state: "queued",
              createdAt: stamp,
              readyAt: stamp,
              attempts: 0,
            },
          );
        await batch.commit();
        const first = await outbox.deliveryPage(isolated, section);
        const second = await outbox.deliveryPage(
          isolated,
          section,
          first.nextCursor,
        );
        assert.equal(first.deliveries.length, 25);
        assert.equal(second.nextCursor, null);
        assert.equal(
          new Set(
            [...first.deliveries, ...second.deliveries].map((row) => row.id),
          ).size,
          31,
        );
        assert.equal(
          (await outbox.deliveryPage(foreign, section, first.nextCursor))
            .deliveries.length,
          0,
        );
      }
    },
  );
});
