import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import express from "express";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { FirestorePortal } from "../../dist/firebase/firestore-portal.js";
import { firebasePortalIdentity } from "../../dist/firebase/portal-identity.js";
import { FirestoreAmsRepository } from "../../dist/firebase/firestore-repository.js";
import { AmsService } from "../../dist/service.js";
import { createPortalRouter } from "../../dist/portal-routes.js";
import { createAmsRouter } from "../../dist/routes.js";

const projectId = "demo-openams-auth";
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (
  !/^(127\.0\.0\.1|localhost):\d+$/.test(authHost ?? "") ||
  !/^(127\.0\.0\.1|localhost):\d+$/.test(
    process.env.FIRESTORE_EMULATOR_HOST ?? "",
  )
)
  throw new Error("Portal tests require local Auth and Firestore emulators.");
const brand = (site) => ({
  site,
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

test("hosted client identity, durable transactions and tenant isolation", async (t) => {
  const app = initializeApp({ projectId }, `portal-${randomUUID()}`);
  const db = getFirestore(app);
  const auth = getAuth(app);
  let clock = new Date();
  const proof = firebasePortalIdentity(auth);
  const store = new FirestorePortal(db, proof, () => clock);
  const tenant = randomUUID(),
    foreign = randomUUID();
  const site = `meadow-${randomUUID().slice(0, 8)}`;
  const foreignSite = `other-${randomUUID().slice(0, 8)}`;
  const email = `jamie-${randomUUID()}@meadow.example`;
  async function rest(method, body) {
    const response = await fetch(
      `http://${authHost}/identitytoolkit.googleapis.com/v1/${method}?key=fake-key`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  }
  async function signIn(address = email) {
    await rest("accounts:sendOobCode", {
      requestType: "EMAIL_SIGNIN",
      email: address,
      continueUrl: "http://localhost/portal/meadow",
      canHandleCodeInApp: true,
    });
    const { oobCodes } = await (
      await fetch(
        `http://${authHost}/emulator/v1/projects/${projectId}/oobCodes`,
      )
    ).json();
    const code = oobCodes.filter((c) => c.email === address).at(-1);
    return rest("accounts:signInWithEmailLink", {
      email: address,
      oobCode: code.oobCode,
    });
  }
  const identity = await signIn();
  const person = { accountId: "account-a", email, name: "Jamie Example" };
  let grant, token;
  await t.test(
    "branding is reserved atomically and updates require the current version",
    async () => {
      const results = await Promise.allSettled([
        store.save(tenant, "staff", brand(site)),
        store.save(foreign, "staff", brand(site)),
      ]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      const owner = (await store.resolve(site)).tenantId;
      // Keep subsequent fixtures independent of which transaction wins the race.
      if (owner !== tenant) {
        await db.collection("portal_sites").doc(site).delete();
        await db.collection("portal_agencies").doc(foreign).delete();
        await store.save(tenant, "staff", brand(site));
      }
      await assert.rejects(store.save(tenant, "staff", brand(site)), {
        code: "version_conflict",
      });
      await assert.rejects(
        store.save(tenant, "staff", {
          ...brand("changed-address"),
          version: 1,
        }),
        { code: "site_fixed" },
      );
      await store.save(foreign, "staff", brand(foreignSite));
      await assert.rejects(
        store.save(tenant, "staff", {
          ...brand(site),
          version: 1,
          logo: "data:image/png;base64,PHN2Zz4=",
        }),
        { code: "invalid_logo" },
      );
    },
  );
  await t.test(
    "invitation possession alone and matching email without acceptance grant no access",
    async () => {
      const invitation = await store.invite(tenant, "staff", person);
      grant = invitation.grant;
      await assert.rejects(store.exchange(invitation.token), { status: 401 });
      await assert.rejects(
        store.session(tenant, { idToken: identity.idToken }),
        { status: 401 },
      );
      const other = await signIn(`other-${randomUUID()}@meadow.example`);
      await assert.rejects(
        store.session(tenant, {
          idToken: other.idToken,
          invitation: invitation.token,
        }),
        { code: "invitation_email" },
      );
      await assert.rejects(
        store.session(foreign, {
          idToken: identity.idToken,
          invitation: invitation.token,
        }),
        { status: 401 },
      );
      const attempts = await Promise.allSettled([
        store.session(tenant, {
          idToken: identity.idToken,
          invitation: invitation.token,
        }),
        store.session(tenant, {
          idToken: identity.idToken,
          invitation: invitation.token,
        }),
      ]);
      assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
      token = attempts.find((r) => r.status === "fulfilled").value;
      assert.equal(
        (await store.authenticate(token)).accountId,
        person.accountId,
      );
      const freshStore = new FirestorePortal(db, proof);
      assert.equal((await freshStore.authenticate(token)).id, grant.id);
      const credentials = await db
        .collection("portal_credentials")
        .where("tenant", "==", tenant)
        .get();
      assert.ok(
        !JSON.stringify(
          credentials.docs.map((d) => ({ id: d.id, data: d.data() })),
        ).includes(token),
      );
      const staffCookie = await auth.createSessionCookie(identity.idToken, {
        expiresIn: 3600000,
      });
      await assert.rejects(store.authenticate(staffCookie), { status: 401 });
      await assert.rejects(auth.verifySessionCookie(token, true));
    },
  );
  const request = {
    id: randomUUID(),
    kind: "message",
    title: "Coverage question",
    body: "Please review our coverage.",
    policyId: null,
    accountId: person.accountId,
    clientName: person.name,
    status: "open",
    ownerId: null,
    version: 1,
    createdAt: clock.toISOString(),
    updatedAt: clock.toISOString(),
    messages: [],
  };
  await t.test(
    "idempotent requests and concurrent replies commit once with audit",
    async () => {
      const created = await Promise.all([
        store.create(tenant, grant.id, request),
        store.create(tenant, grant.id, request),
      ]);
      assert.equal(created[0].id, created[1].id);
      await assert.rejects(
        store.create(tenant, grant.id, { ...request, body: "Different retry" }),
        { code: "retry_mismatch" },
      );
      await assert.rejects(store.create(foreign, grant.id, request), {
        status: 401,
      });
      const command = {
        id: randomUUID(),
        version: 1,
        body: "One more detail.",
      };
      const replies = await Promise.all([
        store.update(
          tenant,
          grant.id,
          person.accountId,
          request.id,
          command,
          person.name,
        ),
        store.update(
          tenant,
          grant.id,
          person.accountId,
          request.id,
          command,
          person.name,
        ),
      ]);
      assert.equal(replies[1].messages.length, 1);
      assert.equal(replies[0].version, 2);
      await assert.rejects(
        store.update(
          tenant,
          grant.id,
          person.accountId,
          request.id,
          { ...command, id: randomUUID() },
          person.name,
        ),
        { code: "version_conflict" },
      );
      await assert.rejects(
        store.update(
          tenant,
          grant.id,
          "another-account",
          request.id,
          { ...command, version: 2 },
          person.name,
        ),
        { status: 401 },
      );
      assert.equal(
        (await store.list(tenant, "requests", { accountId: "another-account" }))
          .length,
        0,
      );
      const events = await db
        .collection("portal_agencies")
        .doc(tenant)
        .collection("audit")
        .where("action", "==", "request_updated")
        .get();
      assert.equal(events.size, 1);
    },
  );
  await t.test("a failed staff notification rolls back the reply, shares, receipt and audit together", async () => {
    const collection = (name) => db.collection("portal_agencies").doc(tenant).collection(name);
    const before = (await collection("audit").get()).size;
    const file = { id: randomUUID(), accountId: person.accountId, name: "fixture.txt", bytes: 7 };
    const command = { id: randomUUID(), version: 2, status: "open", body: "Attached.", attachments: [file] };
    const event = collection("mail_events").doc(`update_${command.id}`);
    let fail = true;
    const writer = new FirestorePortal(db, proof, () => clock, {
      outbox: { enqueue(tx, _tenant, value) {
        tx.create(event, value);
        if (fail) throw new Error("Fictional mail failure");
      } },
    });
    const send = () => writer.update(tenant, "staff", null, request.id, command, "Example Agent");
    await assert.rejects(send(), /Fictional mail failure/);
    assert.equal(await store.shared(tenant, file.id), false);
    assert.equal((await collection("receipts").doc(command.id).get()).exists, false);
    assert.equal((await event.get()).exists, false);
    assert.equal((await collection("audit").get()).size, before);
    fail = false;
    await Promise.all([send(), send()]);
    assert.equal((await event.get()).get("kind"), "client_update");
    assert.equal((await collection("audit").get()).size, before + 2);
    assert.equal(await store.shared(tenant, file.id), true);
    await store.share(tenant, "staff", file.id, false);
    assert.equal((await send()).version, 3);
    assert.equal(await store.shared(tenant, file.id), false);
  });
  await t.test("revoked historical grants do not prevent a returning contact from signing in", async () => {
    const grants = db.collection("portal_agencies").doc(tenant).collection("grants");
    const active = (await grants.doc(grant.id).get()).data();
    const batch = db.batch();
    for (let n = 0; n < 105; n++) {
      const id = `history-${n}`;
      batch.create(grants.doc(id), { ...active, value: JSON.stringify({ ...grant, id, revokedAt: clock.toISOString() }) });
    }
    await batch.commit();
    const returning = await store.session(tenant, { idToken: identity.idToken });
    assert.deepEqual((await store.accounts(returning)).map(g => g.id), [grant.id]);
  });
  await t.test(
    "account selection is grant-scoped, rotates the session and never crosses agencies",
    async () => {
      const invitation = await store.invite(tenant, "staff", {
        ...person,
        accountId: "account-b",
      });
      await store.session(tenant, {
        idToken: identity.idToken,
        invitation: invitation.token,
      });
      const foreignInvitation = await store.invite(foreign, "staff", person);
      await store.session(foreign, {
        idToken: identity.idToken,
        invitation: foreignInvitation.token,
      });
      assert.equal((await store.accounts(token)).length, 2);
      await assert.rejects(
        store.switchAccount(token, foreignInvitation.grant.id),
        { status: 401 },
      );
      const rotated = await store.switchAccount(token, invitation.grant.id);
      await assert.rejects(store.authenticate(token), { status: 401 });
      token = await store.switchAccount(rotated, grant.id);
      assert.equal(
        (await store.authenticate(token)).accountId,
        person.accountId,
      );
    },
  );
  await t.test(
    "HTTP routes bind sessions to published agency addresses and enforce access state",
    async () => {
      const repository = new FirestoreAmsRepository(db);
      const members = async () => [
        {
          id: "staff",
          name: "Avery Example",
          email: "avery@meadow.example",
          role: "admin",
          active: true,
        },
      ];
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
          data: { name: "Meadow Workshop", notes: "PRIVATE NOTE" },
        })
      ).records[0];
      const invitation = await store.invite(tenant, "staff", {
        ...person,
        accountId: account.id,
      });
      let session = await store.session(tenant, {
        idToken: identity.idToken,
        invitation: invitation.token,
      });
      let state = "active",
        enabled = true;
      const deps = {
        store,
        identity: store,
        repository,
        members,
        workspaceName: async () => "Meadow Insurance",
        files: {
          get: async () => {
            throw new Error("No files in this test");
          },
        },
        hosted: {
          sites: store,
          origin: "https://portal.example",
          enabled: () => enabled,
          access: async () => state,
        },
      };
      const web = express();
      web.use(express.json());
      web.use(createPortalRouter(deps));
      web.use(
        createAmsRouter({
          portal: deps,
          repository: () => repository,
          members,
          files: deps.files,
          workspaceName: deps.workspaceName,
          enabled: async () => true,
          authenticate: (_req, res) =>
            res.status(401).json({ error: "unauthorized" }),
          actor: () => actor,
        }),
      );
      web.use((error, _req, res, _next) =>
        res
          .status(error.status || 500)
          .json({ error: error.code, message: error.message }),
      );
      const server = web.listen(0, "127.0.0.1");
      await new Promise((resolve) => server.once("listening", resolve));
      t.after(() => new Promise((resolve) => server.close(resolve)));
      const call = (path, selected = site, body) =>
        fetch(`http://127.0.0.1:${server.address().port}${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            authorization: `Bearer ${session}`,
            "x-portal-site": selected,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      const snapshot = await call("/portal/snapshot");
      assert.equal(snapshot.status, 200);
      const data = await snapshot.json();
      assert.equal(data.accounts.length, 1);
      assert.equal(data.portal.brand.name, "Meadow Insurance");
      assert.ok(!JSON.stringify(data).includes("PRIVATE NOTE"));
      assert.equal((await call("/portal/snapshot", foreignSite)).status, 404);
      assert.equal((await call("/portal/brand", "missing-agency")).status, 404);
      assert.equal((await call("/ams/portal/snapshot")).status, 401);
      assert.equal((await call("/portal/demo", site, {})).status, 404);
      state = "read_only";
      assert.equal((await call("/portal/snapshot")).status, 200);
      assert.equal((await call("/portal/export")).status, 200);
      assert.equal((await call("/portal/sign-in-link", site, {})).status, 200);
      assert.equal((await call("/portal/requests", site, {})).status, 403);
      state = "suspended";
      assert.equal((await call("/portal/snapshot")).status, 404);
      state = "active";
      enabled = false;
      assert.equal((await call("/portal/brand")).status, 404);
      enabled = true;
      const otherAccount = (
        await service.execute(actor, {
          id: randomUUID(),
          action: "create",
          kind: "accounts",
          data: { name: "Meadow Second Workshop" },
        })
      ).records[0];
      const otherInvite = await store.invite(tenant, "staff", {
        ...person,
        accountId: otherAccount.id,
      });
      await store.session(tenant, {
        idToken: identity.idToken,
        invitation: otherInvite.token,
      });
      const archive = (record) =>
        service.execute(actor, {
          id: randomUUID(),
          action: "archive",
          kind: "accounts",
          recordId: record.id,
          expectedVersion: record.version,
          reason: "Fictional account closure",
          data: {},
        });
      await archive(account);
      assert.equal((await call("/portal/snapshot")).status, 404);
      assert.deepEqual(
        (await (await call("/portal/accounts")).json()).accounts,
        [
          {
            accountId: otherAccount.id,
            grantId: otherInvite.grant.id,
            name: "Meadow Second Workshop",
          },
        ],
      );
      assert.equal(
        (await call("/portal/account", site, { grantId: invitation.grant.id }))
          .status,
        404,
      );
      const switched = await call("/portal/account", site, {
        grantId: otherInvite.grant.id,
      });
      assert.equal(switched.status, 200);
      session = (await switched.json()).token;
      assert.equal(
        (await (await call("/portal/snapshot")).json()).accounts[0].id,
        otherAccount.id,
      );
      const returning = await call("/portal/session", site, {
        idToken: identity.idToken,
        grantId: invitation.grant.id,
      });
      assert.equal(returning.status, 200);
      session = (await returning.json()).token;
      assert.equal(
        (await (await call("/portal/snapshot")).json()).accounts[0].id,
        otherAccount.id,
      );
      await archive(otherAccount);
      assert.equal(
        (await call("/portal/session", site, { idToken: identity.idToken }))
          .status,
        404,
      );
      assert.equal((await call("/portal/logout", site, {})).status, 200);
    },
  );
  await t.test(
    "disablement, revocation, logout and expiry invalidate durable sessions",
    async () => {
      await auth.updateUser(identity.localId, { disabled: true });
      await assert.rejects(store.authenticate(token), { status: 401 });
      await auth.updateUser(identity.localId, { disabled: false });
      await store.revoke(tenant, "staff", grant.id);
      await assert.rejects(store.authenticate(token), { status: 401 });
      await assert.rejects(
        store.create(tenant, grant.id, { ...request, id: randomUUID() }),
        { status: 401 },
      );
      token = await store.session(tenant, { idToken: identity.idToken });
      await store.logout(token);
      await assert.rejects(store.authenticate(token), { status: 401 });
      token = await store.session(tenant, { idToken: identity.idToken });
      clock = new Date(clock.getTime() + 9 * 3600000);
      await assert.rejects(store.authenticate(token), { status: 401 });
    },
  );
  await t.test(
    "replacement invitations revoke the old grant, link and session",
    async () => {
      clock = new Date();
      const first = await store.invite(tenant, "staff", {
        ...person,
        accountId: "replacement-account",
      });
      const accepted = await store.session(tenant, {
        idToken: identity.idToken,
        invitation: first.token,
      });
      const replacement = await store.invite(tenant, "staff", {
        ...person,
        accountId: "replacement-account",
      });
      await assert.rejects(store.authenticate(accepted), { status: 401 });
      await assert.rejects(
        store.session(tenant, {
          idToken: identity.idToken,
          invitation: first.token,
        }),
        { status: 401 },
      );
      const pending = await store.invite(tenant, "staff", {
        ...person,
        accountId: "replacement-account",
      });
      await assert.rejects(
        store.session(tenant, {
          idToken: identity.idToken,
          invitation: replacement.token,
        }),
        { status: 401 },
      );
      assert.equal(
        (
          await store.authenticate(
            await store.session(tenant, {
              idToken: identity.idToken,
              invitation: pending.token,
            }),
          )
        ).accountId,
        "replacement-account",
      );
    },
  );
  t.after(() => deleteApp(app));
});
