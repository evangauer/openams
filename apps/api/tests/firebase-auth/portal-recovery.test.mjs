import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { preparePortalRestore } from "../../dist/firebase/portal-recovery.js";

if (
  !/^(127\.0\.0\.1|localhost):\d+$/.test(
    process.env.FIRESTORE_EMULATOR_HOST || "",
  )
)
  throw new Error("Local Firestore emulator required.");
test("isolated restore closes restored access and jobs while retaining the account's history", async (t) => {
  const app = initializeApp(
    { projectId: "demo-openams-auth" },
    `restore-${randomUUID()}`,
  );
  t.after(() => deleteApp(app));
  const database = `restore-${randomUUID()}`,
    db = getFirestore(app, database),
    tenant = randomUUID(),
    agency = db.collection("portal_agencies").doc(tenant);
  await agency.set({
    value: JSON.stringify({
      published: true,
      version: 4,
      name: "Fictional Agency",
    }),
  });
  await agency
    .collection("grants")
    .doc("grant")
    .set({
      value: JSON.stringify({
        id: "grant",
        accountId: "account",
        revokedAt: null,
      }),
      principal: { subject: "client" },
      principalKey: "old-key",
    });
  await agency
    .collection("requests")
    .doc("request")
    .set({ value: "Fictional retained conversation" });
  await agency
    .collection("shares")
    .doc("document")
    .set({ accountId: "account", value: "Fictional retained share" });
  await agency
    .collection("audit")
    .doc("original")
    .set({ action: "original_event" });
  await agency.collection("mail_events").doc("event").set({
    state: "queued",
    sealed: "encrypted-fixture",
    readyAt: Timestamp.now(),
  });
  await agency.collection("mail_deliveries").doc("delivery").set({
    state: "sending",
    sealed: "encrypted-fixture",
    availableAt: Timestamp.now(),
    lease: "old-worker",
  });
  await agency.collection("uploads").doc("upload").set({
    state: "processing",
    namespace: "source-bucket",
    availableAt: Timestamp.now(),
    reservedBytes: 20,
  });
  await db
    .collection("portal_credentials")
    .doc("old-session")
    .set({ tenant, kind: "session" });
  await db
    .collection("portal_credentials")
    .doc("other-session")
    .set({ tenant: "unselected-agency", kind: "session" });
  const input = {
    db,
    tenantIds: [tenant],
    sourceDatabase: "source",
    targetDatabase: database,
    sourceBucket: "source-bucket",
    targetBucket: "restore-bucket",
    runtimesStopped: true,
  };
  for (const change of [
    { targetDatabase: "source" },
    { targetBucket: "source-bucket" },
    { runtimesStopped: false },
    { tenantIds: [] },
  ])
    await assert.rejects(
      preparePortalRestore({ ...input, ...change }),
      /separate/,
    );
  const result = await preparePortalRestore(input);
  assert.equal(result.credentialsRemoved, 1);
  assert.equal(JSON.parse((await agency.get()).get("value")).published, false);
  const grant = await agency.collection("grants").doc("grant").get();
  assert.ok(JSON.parse(grant.get("value")).revokedAt);
  assert.equal(grant.get("principal"), undefined);
  for (const name of ["mail_events", "mail_deliveries", "uploads"])
    for (const row of (await agency.collection(name).get()).docs) {
      assert.equal(row.get("state"), "cancelled");
      assert.equal(row.get("sealed"), undefined);
      assert.equal(row.get("availableAt"), undefined);
    }
  assert.equal(
    (await agency.collection("requests").doc("request").get()).get("value"),
    "Fictional retained conversation",
  );
  assert.ok((await agency.collection("shares").doc("document").get()).exists);
  assert.ok((await agency.collection("audit").doc("original").get()).exists);
  assert.ok(
    !(await db.collection("portal_credentials").doc("old-session").get())
      .exists,
  );
  assert.ok(
    (await db.collection("portal_credentials").doc("other-session").get())
      .exists,
  );
  await preparePortalRestore(input);
  assert.equal(JSON.parse((await agency.get()).get("value")).published, false);
});
