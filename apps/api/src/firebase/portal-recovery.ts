import { randomUUID } from "node:crypto";
import {
  FieldValue,
  Timestamp,
  type Firestore,
} from "firebase-admin/firestore";

/**
 * Offline restore preparation, never an HTTP route. Run only against a separately
 * restored database while its application and workers are stopped. Agency records,
 * requests, shares and audit remain; restored capabilities can never reopen access.
 */
export async function preparePortalRestore(input: {
  db: Firestore;
  tenantIds: string[];
  sourceDatabase: string;
  targetDatabase: string;
  sourceBucket: string;
  targetBucket: string;
  runtimesStopped: boolean;
}) {
  if (
    !input.runtimesStopped ||
    !/^restore-[a-z0-9-]+$/.test(input.targetDatabase) ||
    input.db.databaseId !== input.targetDatabase ||
    input.sourceDatabase === input.targetDatabase ||
    !input.sourceBucket ||
    !input.targetBucket ||
    input.sourceBucket === input.targetBucket ||
    !input.tenantIds.length ||
    input.tenantIds.some((id) => !/^[A-Za-z0-9_-]{1,128}$/.test(id))
  )
    throw new Error(
      "Restore preparation requires a separate restore-* database and bucket, explicit agencies, and stopped runtimes.",
    );
  const at = Timestamp.now(),
    runId = randomUUID();
  const result = {
    agencies: 0,
    grantsRevoked: 0,
    credentialsRemoved: 0,
    mailClosed: 0,
    uploadsClosed: 0,
  };
  for (const tenant of new Set(input.tenantIds)) {
    const agency = input.db.collection("portal_agencies").doc(tenant);
    await input.db.runTransaction(async (tx) => {
      const row = await tx.get(agency);
      if (!row.exists) throw new Error("Restore agency not found.");
      const brand = JSON.parse(String(row.get("value")));
      tx.update(agency, {
        value: JSON.stringify({
          ...brand,
          published: false,
          version: brand.version + 1,
        }),
        restorePreparedAt: at,
      });
      tx.create(agency.collection("audit").doc(), {
        actor: "restore_preparation",
        action: "restore_access_closed",
        target: tenant,
        runId,
        at,
      });
    });
    for (const name of [
      "grants",
      "mail_events",
      "mail_deliveries",
      "uploads",
    ]) {
      let last: FirebaseFirestore.QueryDocumentSnapshot | undefined;
      for (;;) {
        let query = agency.collection(name).orderBy("__name__").limit(200);
        if (last) query = query.startAfter(last);
        const rows = await query.get();
        const batch = input.db.batch();
        for (const row of rows.docs) {
          if (name === "grants") {
            const grant = JSON.parse(String(row.get("value")));
            batch.update(row.ref, {
              value: JSON.stringify({
                ...grant,
                revokedAt: grant.revokedAt || at.toDate().toISOString(),
              }),
              principal: FieldValue.delete(),
              principalKey: FieldValue.delete(),
            });
            result.grantsRevoked++;
          } else {
            const state = String(row.get("state") || "cancelled");
            const pending = [
              "queued",
              "sending",
              "uploading",
              "processing",
              "recovering",
            ].includes(state);
            batch.update(row.ref, {
              state: pending ? "cancelled" : state,
              sealed: FieldValue.delete(),
              lease: FieldValue.delete(),
              readyAt: FieldValue.delete(),
              availableAt: FieldValue.delete(),
              restorePreparedAt: at,
            });
            if (name === "uploads") result.uploadsClosed++;
            else result.mailClosed++;
          }
        }
        if (rows.size) await batch.commit();
        if (rows.size < 200) break;
        last = rows.docs.at(-1);
      }
    }
    for (;;) {
      const rows = await input.db
        .collection("portal_credentials")
        .where("tenant", "==", tenant)
        .limit(200)
        .get();
      if (rows.empty) break;
      const batch = input.db.batch();
      rows.docs.forEach((row) => batch.delete(row.ref));
      await batch.commit();
      result.credentialsRemoved += rows.size;
    }
    result.agencies++;
  }
  return result;
}
