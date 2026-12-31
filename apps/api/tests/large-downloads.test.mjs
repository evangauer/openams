// Carrier changes against a book of any size: every kind of change is matched by what
// the policy says about itself, never by how much else the agency has saved. Numbers,
// carriers and lines match however they were written. Runs on both storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AMS_DATA_SCHEMAS,
  lineKey,
  policyNumberKey,
  sameLine,
  samePolicyNumber,
} from "@openams/contracts";
import { matchChanges } from "../dist/change-matching.js";
import { previewAl3 } from "../dist/al3-preview.js";
import { AmsService } from "../dist/service.js";
import { IN_LIMIT, nameLink, numberLink, versioned } from "../dist/repository.js";
import { backend, openRepository } from "./support/backend.mjs";

const tenant = "fictional-large-downloads";
const actor = { userId: "manager-1", tenantId: tenant, role: "manager", name: "Fictional Manager" };
const members = async () => [
  { id: "manager-1", name: "Fictional Manager", email: "manager@example.test", role: "manager", active: true },
];
const carrier = "Evergreen Fixture";
const line = "Commercial property";
const at = "2026-01-01T00:00:00.000Z";
const record = (kind, id, data) =>
  versioned({
    id, kind, revision: 1, createdAt: at, updatedAt: at, createdBy: "manager-1",
    updatedBy: "manager-1", archivedAt: null, data: AMS_DATA_SCHEMAS[kind].parse(data),
  });
/** Saves many records the way an import does, `size` to a change-log entry. */
async function seed(repository, records, size) {
  for (let start = 0; start < records.length; start += size)
    await repository.transact(tenant, async (tx) => {
      const part = records.slice(start, start + size);
      part.forEach((row) => tx.put(row));
      tx.audit({
        id: randomUUID(), commandId: randomUUID(), sequence: await tx.nextSequence(), action: "create",
        actorId: "manager-1", actorName: "Fictional Manager", at, accountId: part[0].data.accountId ?? null,
        reason: "", details: {},
        records: part.map((r) => ({ kind: r.kind, id: r.id, beforeVersion: null, afterVersion: r.version, revision: 1 })),
      });
    });
}
const fact = (number, kind, effectiveDate, reference, extra = {}) => ({
  number, carrier, line, kind, effectiveDate, reference, delta: null, ...extra,
});
async function office(repository) {
  const service = new AmsService({
    repository, members, now: () => new Date("2026-06-15T12:00:00Z"),
  });
  const run = async (kind, action, data, previous, by = actor) =>
    (
      await service.execute(by, {
        id: randomUUID(), kind, action, data, reason: "Fictional evidence",
        ...(previous && { recordId: previous.id, expectedVersion: previous.version }),
      })
    ).records;
  const account = async (name) => (await run("accounts", "create", { name, status: "active" }))[0];
  const issue = async (accountId, number, extra = {}) => {
    const [draft] = await run("policies", "create", {
      accountId, number, line, carrier, effectiveDate: "2026-01-01",
      expirationDate: "2027-01-01", premiumCents: 100_000, ...extra,
    });
    return (await run("policies", "policy.issue", { sourceReference: "Policy copy" }, draft))[0];
  };
  const read = async (...facts) => (await matchChanges(repository, tenant, facts)).results;
  return { service, run, account, issue, read };
}
// Enough to pass both of the old limits; the whole size only where writes are cheap.
const [terms, saves] = backend === "sqlite" ? [20_000, 5_000] : [1_200, 1_100];

test(`every kind of change is checked against ${terms} terms after ${saves} later saves`, { timeout: 600_000 }, async () => {
  const repository = openRepository(":memory:");
  try {
    const { run, account, issue, read } = await office(repository);
    const insured = await account("Fictional Workshop");
    const endorsed = await issue(insured.id, "END-1");
    await run("policies", "policy.endorse", { effectiveDate: "2026-03-10", sourceReference: "E-17", premiumDeltaCents: 5_000 }, endorsed);
    const planned = await issue(insured.id, "END-2");
    await run("policies", "policy.endorse", { effectiveDate: "2026-09-01", sourceReference: "E-18", premiumDeltaCents: 700 }, planned);
    const cancelled = await issue(insured.id, "CAN-1");
    await run("policies", "policy.cancel", { effectiveDate: "2026-04-01", sourceReference: "C-1" }, cancelled);
    const restored = await issue(insured.id, "REIN-1");
    const [open] = await run("policies", "policy.cancel", { effectiveDate: "2026-04-01", sourceReference: "C-2" }, restored);
    await run("policies", "policy.reinstate", { effectiveDate: "2026-04-05", sourceReference: "R-2" }, open);
    const expiring = await issue(insured.id, "REN-1", { effectiveDate: "2025-05-01", expirationDate: "2026-05-01" });
    const [next] = await run("policies", "policy.renew", { number: "REN-2", effectiveDate: "2026-05-01", expirationDate: "2027-05-01", premiumCents: 110_000 }, expiring);
    await run("policies", "policy.issue", { sourceReference: "Renewal copy" }, next);
    await issue(insured.id, "NEW-1", { effectiveDate: "2026-06-01", expirationDate: "2027-06-01" });

    await seed(repository, Array.from({ length: terms }, (_, n) =>
      record("policies", `book-${n}`, {
        accountId: insured.id, number: `BOOK-${n}`, line, carrier, effectiveDate: "2026-01-01",
        expirationDate: "2027-01-01", premiumCents: 1, status: "active",
      })), 200);
    await seed(repository, Array.from({ length: saves }, (_, n) =>
      record("notes", `later-${n}`, { accountId: insured.id, body: `Later call ${n}`, occurredAt: at })), 1);

    const started = performance.now();
    const rows = await read(
      fact("END-1", "endorsement", "2026-03-10", "E-17", { delta: 5_000 }),
      fact("END-2", "endorsement", "2026-09-01", "E-18", { delta: 700 }),
      fact("CAN-1", "cancellation", "2026-04-01", "C-1"),
      fact("REIN-1", "reinstatement", "2026-04-05", "R-2"),
      fact("REN-2", "renewal", "2026-05-01", "REN", { expirationDate: "2027-05-01", premium: 110_000, priorNumber: "REN-1" }),
      fact("NEW-1", "new_business", "2026-06-01", "NB", { expirationDate: "2027-06-01", premium: 100_000 }),
      fact("BOOK-7", "endorsement", "2026-03-10", "E-99", { delta: 100 }),
      fact("NONE-1", "new_business", "2026-06-01", "NB", { expirationDate: "2027-06-01", premium: 1 }),
    );
    const took = performance.now() - started;
    assert.deepEqual(
      rows.map((row) => row.status),
      ["matched", "scheduled", "matched", "matched", "matched", "matched", "exception", "exception"],
      JSON.stringify(rows.map((row) => row.issues)),
    );
    assert.equal(rows[6].recordable, true);
    assert.equal(rows[7].creatable, true);
    if (backend === "sqlite") assert.ok(took < 2_000, `took ${took} ms`);

    // The older comparison of an original's numbers had the same limit.
    const al3 = Buffer.from(
      "1MHG176   ".padEnd(176) + "2TRG212   ".padEnd(212) +
        ("5BPI285   F100015BISB10001    " + "END1".padEnd(25)).padEnd(285, "?") + "3MTG060   ".padEnd(60),
    );
    const preview = await previewAl3(al3, repository, tenant);
    assert.equal(preview.rows[0].candidate?.carrier, carrier);
  } finally {
    repository.close();
  }
});

test("numbers, carriers, lines and references match however they are written, and a different one never does", async () => {
  assert.ok(samePolicyNumber("GL-3310", "gl 3310"));
  assert.ok(!samePolicyNumber("GL-03310", "GL-3310"));
  assert.ok(!samePolicyNumber("--", "-"));
  assert.equal(policyNumberKey("gl–33 10/a"), "GL3310A");
  assert.equal(lineKey("Workers' Comp Insurance"), "Workers compensation");
  assert.ok(sameLine("Auto", "Commercial auto") && sameLine("Personal auto", "Auto"));
  assert.ok(!sameLine("Personal auto", "Commercial auto"));
  assert.ok(sameLine("Marine cargo", "MARINE  CARGO") && !sameLine("Marine cargo", "Crime"));

  const repository = openRepository(":memory:");
  try {
    const { run, account, issue, read } = await office(repository);
    const insured = await account("Fictional Workshop");
    await run("carriers", "create", { name: carrier, aliases: ["EVG Fixture Ins Co"] });
    const policy = await issue(insured.id, "GL-3310", { line: "General liability" });
    const [endorsed] = await run("policies", "policy.endorse", { effectiveDate: "2026-03-10", sourceReference: "END-17", premiumDeltaCents: 5_000 }, policy);
    const change = (extra) => fact("gl3310", "endorsement", "2026-03-10", "end 17", { line: "CGL", carrier: "EVG FIXTURE INS. CO.", delta: 5_000, ...extra });
    const [match] = await read(change());
    assert.equal(match.status, "matched", match.issues.join());
    assert.equal(match.policyId, policy.id);
    assert.equal(match.recorded.revision, endorsed.revision);
    const [otherCarrier] = await read(change({ carrier: "Another Fixture" }));
    assert.equal(otherCarrier.policyCarrier, carrier);
    const [otherLine] = await read(change({ line: "Cyber" }));
    assert.equal(otherLine.policyLine, "General liability");
    // The same event written two ways in one file is still one event.
    const twice = await read(change(), change({ number: "GL-3310", reference: "END-17" }));
    assert.deepEqual(twice.map((row) => row.status), ["duplicate", "duplicate"]);
    // A later term without the identifier, under the carrier's other name, is the same policy.
    await issue(insured.id, "GL 3310", {
      line: "GL", carrier: "EVG Fixture Ins Co", carrierNaic: "12345", effectiveDate: "2027-01-01", expirationDate: "2028-01-01",
    });
    assert.equal((await read(change()))[0].status, "matched");
    // Two insureds' numbers that differ only in spacing: the exact one is meant.
    const other = await account("Fictional Annex");
    await issue(other.id, "GL33-10", { line: "General liability", effectiveDate: "2024-01-01", expirationDate: "2025-01-01" });
    assert.equal((await read(change({ number: "GL-3310" })))[0].status, "matched");
    assert.match((await read(change({ number: "GL3310" })))[0].issues[0], /shared/);
  } finally {
    repository.close();
  }
});

test("terms written before an account was merged are still one insured's policy", async () => {
  const repository = openRepository(":memory:");
  try {
    const { run, account, issue, read } = await office(repository);
    const [kept, merged] = [await account("Fictional Workshop"), await account("Fictional Workshop LLC")];
    const old = await issue(merged.id, "MRG-1", { effectiveDate: "2025-01-01", expirationDate: "2026-01-01" });
    await issue(kept.id, "MRG-1");
    const change = fact("MRG-1", "cancellation", "2026-02-01", "C-9");
    assert.match((await read(change))[0].issues[0], /shared/);
    await run("accounts", "account.consolidate", { targetId: kept.id, targetVersion: kept.version }, merged);
    const [row] = await read(change);
    assert.equal(row.recordable, true, row.issues.join());
    assert.notEqual(row.policyId, old.id);
  } finally {
    repository.close();
  }
});

test("account names find all import candidates, including archived ones, through a rename", async () => {
  const repository = openRepository(":memory:");
  const ids = async (...readings) =>
    (await repository.linked(tenant, "accounts", readings.map(nameLink))).map((row) => row.id).sort();
  try {
    const first = record("accounts", "first", {
      name: "Example, Jo",
      legalName: "Fictional Café & Co.",
      dba: "Example Bakery",
    });
    const other = record("accounts", "second", { name: "Example Bakery" });
    await seed(repository, [first, versioned({ ...other, archivedAt: at })], 2);
    await repository.transact("another-agency", async (tx) => {
      tx.put(record("accounts", "elsewhere", { name: "Example Bakery" }));
    });
    assert.deepEqual(await ids(), []);
    for (const name of ["jo example", "example jo", "fictional cafe and co"])
      assert.deepEqual(await ids(name), ["first"], name);
    const extra = Array.from({ length: IN_LIMIT }, (_, i) => `other ${i}`);
    assert.deepEqual(await ids("jo example", ...extra, "example bakery"), ["first", "second"]);
    await seed(repository, [versioned({
      ...first, revision: 2, data: { ...first.data, name: "New Workshop", dba: "" },
    })], 1);
    assert.deepEqual(await ids("example jo"), []);
    assert.deepEqual(await ids("example bakery"), ["second"]);
    assert.deepEqual(await ids("new workshop"), ["first"]);
  } finally {
    repository.close();
  }
});

test("an older writer can add or rename an account after the name index is ready", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ams-rollback-"));
  const path = join(dir, "agency.sqlite");
  const repository = openRepository(path);
  t.after(async () => {
    repository.close();
    await rm(dir, { recursive: true, force: true });
  });
  const first = record("accounts", "first", { name: "Fixture Garden" });
  const other = record("accounts", "other", { name: "Fixture Mill" });
  await seed(repository, [first, other], 2);
  const ids = async (name) =>
    (await repository.linked(tenant, "accounts", [nameLink(name)])).map((row) => row.id).sort();
  assert.deepEqual(await ids("fixture garden"), ["first"]);

  // The previous API only wrote the record in SQLite and saved empty links in Firestore.
  const changed = versioned({ ...other, revision: 2, data: { ...other.data, name: first.data.name } });
  const added = record("accounts", "added", { name: first.data.name });
  if (backend === "sqlite") {
    const db = new DatabaseSync(path);
    try {
      const save = db.prepare("INSERT INTO ams_records VALUES(?,?,?,?) ON CONFLICT(tenant,kind,id) DO UPDATE SET value=excluded.value");
      // A second old write must also work while the blank link is present.
      for (const row of [changed, added, added]) save.run(tenant, row.kind, row.id, JSON.stringify(row));
    } finally {
      db.close();
    }
  } else {
    const { firebaseServices } = await import("./support/backend.mjs");
    const { firestore } = await firebaseServices();
    const records = firestore.collection(repository.root).doc(tenant).collection("kinds/accounts/records");
    for (const row of [changed, added])
      await records.doc(`i_${row.id}`).set({ value: JSON.stringify(row), links: [] });
  }
  assert.deepEqual(await ids("fixture garden"), ["added", "first", "other"]);
  assert.deepEqual(await ids("fixture mill"), []);
});

test("an existing file gets its lookups when it is opened, and an existing hosted agency reads everything until indexed", async (t) => {
  if (backend === "sqlite") {
    const dir = await mkdtemp(join(tmpdir(), "ams-links-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "agency.sqlite");
    let repository = openRepository(path);
    const { account, issue } = await office(repository);
    const policy = await issue((await account("Fictional Workshop")).id, "OLD-1");
    repository.close();
    // Put the file back to how an earlier version left it.
    const db = new DatabaseSync(path);
    db.exec(`DROP TRIGGER ams_account_names_add; DROP TRIGGER ams_account_names_change;
      DROP TABLE ams_account_names; DROP TRIGGER ams_audit_records_add; DROP TABLE ams_audit_records;
      DROP INDEX ams_link_number; DROP INDEX ams_link_previous; DROP INDEX ams_link_policy;`);
    db.close();
    repository = openRepository(path);
    assert.equal((await repository.linked(tenant, "accounts", [nameLink("fictional workshop")]))[0].id, policy.data.accountId);
    const later = await office(repository);
    await later.run("policies", "policy.endorse", { effectiveDate: "2026-03-10", sourceReference: "E", premiumDeltaCents: 1 }, policy);
    assert.deepEqual((await repository.recordHistory(tenant, "policies", policy.id)).map((row) => row.action), ["create", "policy.issue", "policy.endorse"]);
    repository.close();
    const plan = new DatabaseSync(path);
    const [step] = plan.prepare("EXPLAIN QUERY PLAN SELECT value FROM ams_records WHERE tenant='x' AND kind='policies' AND json_extract(value,'$.data.previousPolicyId')='y'").all();
    assert.match(step.detail, /ams_link_previous/);
    plan.close();
    return;
  }
  const repository = openRepository(":memory:");
  const { firebaseServices } = await import("./support/backend.mjs");
  const { firestore } = await firebaseServices();
  const { FieldValue } = await import("firebase-admin/firestore");
  const { account, issue, run } = await office(repository);
  const policy = await issue((await account("Fictional Workshop")).id, "OLD-1");
  const home = firestore.collection(repository.root).doc(tenant);
  for (const [path, field] of [["kinds/policies/records", "links"], ["audit", "records"]])
    for (const doc of (await home.collection(path).get()).docs)
      await doc.ref.update({ [field]: FieldValue.delete() });
  await home.collection("meta").doc("record-index").set({ version: 1 });
  const check = async () => {
    assert.equal((await repository.linked(tenant, "policies", [numberLink("old1")])).length, 1);
    assert.equal((await repository.recordHistory(tenant, "policies", policy.id)).length, 2);
  };
  await check();
  await run("policies", "policy.endorse", { effectiveDate: "2026-03-10", sourceReference: "E", premiumDeltaCents: 1 }, policy);
  assert.equal((await repository.recordHistory(tenant, "policies", policy.id)).length, 3);
  // Version 2 has policy and history links, but no account names.
  const marker = home.collection("meta").doc("record-index");
  const saved = home.collection("kinds/accounts/records").doc(`i_${policy.data.accountId}`);
  await saved.update({ links: [] });
  await marker.set({ version: 2 });
  const names = [nameLink("fictional workshop")];
  assert.equal((await repository.linked(tenant, "accounts", names))[0].id, policy.data.accountId);
  await repository.reindex(tenant);
  assert.equal((await marker.get()).get("version"), 3);
  assert.deepEqual((await saved.get()).get("links"), names);
  assert.equal((await repository.linked(tenant, "accounts", names))[0].id, policy.data.accountId);
  assert.equal((await repository.recordHistory(tenant, "policies", policy.id)).length, 3);
  assert.equal((await repository.linked(tenant, "policies", [numberLink("OLD 1")])).length, 1);
});
