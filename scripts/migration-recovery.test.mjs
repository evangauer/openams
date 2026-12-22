// End-to-end local rehearsal. Only bundled fictional samples and new temporary
// SQLite directories, independent of any configured agency or provider.
import express from "express";
import { once } from "node:events";
import { createAmsRouter } from "../apps/api/dist/routes.js";
import {
  compareMigrationExport,
  exportDifferenceRows,
} from "../apps/web/src/features/agency/migration-export.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AmsListSchema } from "@openams/contracts";
import { importKinds } from "@openams/contracts/import-csv";
import { SqliteAmsRepository } from "../apps/api/dist/sqlite-repository.js";
import { LocalAmsFiles, verifiedFile } from "../apps/api/dist/files.js";
import { AmsService } from "../apps/api/dist/service.js";
import { planImport, applyImport } from "../apps/api/dist/import.js";
import {
  createLocalBackup,
  restoreLocalBackup,
  verifyLocalBackup,
} from "./backup.mjs";
import {
  migrationFile,
  readMigrationFiles,
  inventoryHeaders,
} from "../apps/web/src/features/agency/migration-files.ts";
import {
  reconcileMigration,
  migrationCsv,
} from "../apps/web/src/features/agency/migration-model.ts";
import { csvText } from "../apps/web/src/features/agency/csv-export.ts";

const actor = {
  name: "Fictional manager",
  role: "manager",
  tenantId: "agency-a",
  userId: "manager",
};
const member = {
  id: actor.userId,
  name: actor.name,
  email: "manager@example.test",
  active: true,
  role: actor.role,
};
const session = { actor, members: [member] };
const source = "Sample book";

async function snapshot(repo, tenant = actor.tenantId) {
  const book = {};
  for (const kind of [...importKinds, "documents"]) {
    const page = await repo.list(
      tenant,
      kind,
      AmsListSchema.parse({ limit: 100 }),
    );
    assert.ok(!page.nextCursor);
    book[kind] = page.items;
  }
  return book;
}
test("A fictional book reconciles after retries, document filing, backup and restore", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "openams-rehearsal-"));
  const active = join(dir, "agency"),
    backup = join(dir, "backup"),
    restored = join(dir, "restored");
  await mkdir(active);
  const repo = new SqliteAmsRepository(join(active, "agency.sqlite"));
  let recovered;
  t.after(async () => {
    repo.close();
    recovered?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const service = new AmsService({
    repository: repo,
    members: async () => session.members,
  });
  const batches = await readMigrationFiles(
    await Promise.all(
      importKinds.map(
        async (kind) =>
          new File(
            [
              await readFile(
                new URL(
                  "../apps/web/public/samples/" + kind + ".csv",
                  import.meta.url,
                ),
              ),
            ],
            kind + ".csv",
          ),
      ),
    ),
  );
  for (const { kind, rows } of batches) {
    const input = { kind, rows, source };
    const plan = await planImport(actor, input, repo);
    assert.equal(plan.errors, 0);
    const result = await applyImport(
      actor,
      input,
      repo,
      service,
      plan.fingerprint,
    );
    assert.equal(result.created, rows.length);
    const retry = await applyImport(
      actor,
      input,
      repo,
      service,
      plan.fingerprint,
    );
    assert.equal(retry.existing, rows.length);
    assert.equal(retry.created, 0);
  }
  const book = await snapshot(repo);
  const policy = book.policies[0];
  const account = book.accounts.find((a) => a.id === policy.data.accountId);
  assert.ok(account);
  await service.execute(actor, {
    kind: "accounts",
    action: "update",
    id: randomUUID(),
    recordId: account.id,
    expectedVersion: account.version,
    data: { serviceOwnerId: member.id },
    reason: "Fictional owner assignment",
  });
  const bytes = Buffer.from("Fictional term evidence");
  const metadata = verifiedFile("evidence.txt", bytes);
  const storageKey =
    "ams-documents/" +
    actor.tenantId +
    "/" +
    randomUUID() +
    "/" +
    metadata.sha256;
  const files = new LocalAmsFiles(join(active, "files"));
  await files.put(storageKey, bytes, metadata.mediaType);
  await service.createDocument(actor, {
    id: randomUUID(),
    action: "create",
    kind: "documents",
    reason: "Fictional evidence",
    data: {
      ...metadata,
      bytes: bytes.length,
      storageKey,
      accountId: account.id,
      policyId: policy.id,
    },
  });
  const ownerFile = migrationFile(
    "owners.csv",
    csvText([
      inventoryHeaders.owners,
      [account.data.externalId, member.email, ""],
    ]),
  );
  const docFile = migrationFile(
    "documents.csv",
    csvText([
      inventoryHeaders.documents,
      [
        account.data.externalId,
        metadata.name,
        bytes.length,
        metadata.sha256,
        policy.data.number,
        policy.data.carrier,
        policy.data.effectiveDate,
      ],
    ]),
  );
  const all = [...batches, docFile, ownerFile];
  const compare = (b, inputs = all) =>
    reconcileMigration(b, session, source.toUpperCase(), inputs);
  const saved = await snapshot(repo);
  const app = express();
  app.use(
    createAmsRouter({
      authenticate: (_req, _res, next) => next(),
      actor: () => actor,
      enabled: async () => true,
      repository: () => repo,
      files,
      members: async () => [member],
      workspaceName: async () => "Fixture agency",
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  let exported;
  try {
    const response = await fetch(
      "http://127.0.0.1:" + server.address().port + "/ams/export",
    );
    assert.equal(response.status, 200);
    exported = await response.text();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  const summary = compareMigrationExport(saved, session, exported);
  assert.equal(summary.length, 7);
  assert.ok(
    summary.every(
      (r) =>
        r.current > 0 &&
        r.current === r.exported &&
        !(r.changed + r.missing + r.extra),
    ),
  );
  assert.throws(
    () =>
      compareMigrationExport(
        saved,
        { ...session, actor: { ...actor, tenantId: "other" } },
        exported,
      ),
    /different workspace/,
  );
  const invalid = JSON.parse(exported);
  invalid.records.push(invalid.records[0]);
  assert.throws(
    () => compareMigrationExport(saved, session, JSON.stringify(invalid)),
    /duplicate/,
  );
  const before = compare(saved);
  assert.equal(before.totals[0].source, 8);
  assert.equal(before.totals[1].source, 12);
  assert.deepEqual(before.premium, { source: 13131500, saved: 13131500 });
  for (const t of before.totals) assert.equal(t.source, t.matched, t.kind);
  assert.equal(
    before.rows.filter((r) => r.checks.includes("Review draft term")).length,
    12,
  );
  assert.equal(
    before.rows.filter((r) => r.checks.includes("Needs active service owner"))
      .length,
    7,
  );
  assert.equal(
    before.rows.filter(
      (r) => r.kind === "owners" && r.outcome === "Outside files",
    ).length,
    7,
  );
  const other = compare(await snapshot(repo, "agency-b"));
  assert.ok(other.rows.every((r) => !r.record && r.outcome === "Missing"));
  assert.ok(
    compare(saved, [
      { ...docFile, rows: [{ ...docFile.rows[0], sha256: "0".repeat(64) }] },
    ]).rows[0].checks.includes("SHA-256"),
  );
  assert.ok(
    compare(saved, [
      {
        ...ownerFile,
        rows: [{ ...ownerFile.rows[0], serviceOwner: "another@example.test" }],
      },
    ]).rows[0].checks.includes("Service owner differs"),
  );
  const drift = structuredClone(saved);
  drift.policies[0].data.premiumCents += 50;
  drift.policies[1].data.premiumCents -= 50;
  drift.contacts[0].data.email = "changed@example.test";
  drift.notes[0].data.body = "Do not include this text in a discrepancy export";
  const driftReport = compareMigrationExport(drift, session, exported);
  assert.equal(
    driftReport.reduce((n, r) => n + r.changed, 0),
    4,
  );
  const changes = exportDifferenceRows(driftReport);
  assert.equal(changes.length, 5);
  assert.ok(!csvText(changes).includes(drift.notes[0].data.body));
  const partial = JSON.parse(exported);
  const absent = partial.records.shift();
  partial.records.push({ ...absent, id: "export-only" });
  const ids = exportDifferenceRows(
    compareMigrationExport(saved, session, JSON.stringify(partial)),
  );
  assert.equal(ids.length, 3);
  assert.ok(
    ids.some((row) => row[1] === absent.id && row[2] === "Missing from export"),
  );
  assert.ok(
    ids.some((row) => row[1] === "export-only" && row[2] === "Export only"),
  );
  const changed = compare(drift);
  assert.deepEqual(changed.premium, before.premium);
  assert.equal(changed.rows.filter((r) => r.outcome === "Different").length, 4);
  const csv = csvText(migrationCsv(source, changed.rows));
  assert.ok(
    !csv.includes(drift.notes[0].data.body) && !csv.includes(storageKey),
  );
  await createLocalBackup(active, backup);
  await verifyLocalBackup(backup);
  await restoreLocalBackup(backup, restored);
  recovered = new SqliteAmsRepository(join(restored, "agency.sqlite"));
  const restoredBook = await snapshot(recovered);
  assert.deepEqual(restoredBook, saved);
  assert.deepEqual(
    compareMigrationExport(restoredBook, session, exported),
    summary,
  );
  assert.equal(
    csvText(migrationCsv(source, compare(restoredBook).rows)),
    csvText(migrationCsv(source, before.rows)),
  );
  assert.deepEqual(await readFile(join(restored, "files", storageKey)), bytes);
  await writeFile(join(backup, "files", storageKey), "Changed");
  await assert.rejects(verifyLocalBackup(backup), /Document integrity/);
});

test("Comparison is scoped to one source, with explicit handling for incomplete batches and uncertain identities", async () => {
  const first = migrationFile(
    "accounts.batch-001.csv",
    "external_id,name\nA,Fictional Studio",
  );
  const duplicate = migrationFile(
    "accounts.batch-002.csv",
    "external_id,name\nA,Another Studio",
  );
  const account = (id, externalId, sourceName = source) => ({
    kind: "accounts",
    id,
    data: {
      ...first.rows[0],
      externalId,
      source: sourceName,
      serviceOwnerId: member.id,
    },
  });
  const a = account("local-a", "A"),
    b = account("local-b", "B");
  const book = { accounts: [a, b, account("elsewhere", "A", "Other source")] };
  const full = reconcileMigration(book, session, source, [first]);
  assert.equal(full.rows[0].outcome, "Matched");
  assert.equal(full.rows[1].outcome, "Outside files");
  assert.equal(full.rows.length, 2);
  assert.equal(
    reconcileMigration(book, session, source, [first], "batch").rows.length,
    1,
  );
  const repeated = reconcileMigration(
    book,
    session,
    source,
    [first, duplicate],
    "batch",
  );
  assert.ok(repeated.rows.every((r) => r.outcome === "Ambiguous" && !r.record));
  const ambiguous = reconcileMigration(
    { accounts: [a, account("duplicate", "A")] },
    session,
    source,
    [first],
  );
  assert.equal(ambiguous.rows[0].outcome, "Ambiguous");
  assert.ok(!ambiguous.rows[0].record);
  assert.ok(
    reconcileMigration(
      { archivedAccounts: [{ ...a, archivedAt: "2026-12-01T12:00:00Z" }] },
      session,
      source,
      [first],
    ).rows[0].checks.includes("Archived account"),
  );
  const inactive = { ...session, members: [{ ...member, active: false }] };
  assert.ok(
    reconcileMigration(book, inactive, source, [first]).rows[0].checks.includes(
      "Needs active service owner",
    ),
  );
  for (const role of ["accountant", "viewer", "member"]) {
    const restricted = { ...session, actor: { ...actor, role } };
    assert.equal(reconcileMigration(book, restricted, source, [first]), null);
    assert.throws(
      () => compareMigrationExport(book, restricted, "{}"),
      /manager/,
    );
  }
  assert.equal(
    reconcileMigration(
      book,
      { ...session, actor: { ...actor, role: "admin" } },
      source,
      [first],
    ).totals[0].matched,
    1,
  );
  const header =
    "account_external_id,policy_number,line,carrier,effective_date,expiration_date,premium\nA,P-1,Property,Example Mutual,2026-01-01,2027-01-01,";
  assert.throws(
    () => migrationFile("policies.csv", header),
    /premium is required/,
  );
  const policies = migrationFile("policies.csv", header + "0");
  const { accountExternalId, ...term } = policies.rows[0];
  const policy = {
    id: "term",
    kind: "policies",
    data: { ...term, accountId: a.id, status: "active" },
  };
  const current = { ...book, policies: [policy] };
  assert.equal(
    reconcileMigration(current, session, source, [policies]).rows[0].outcome,
    "Matched",
  );
  assert.equal(
    reconcileMigration(current, session, source, [policies]).premium.saved,
    0,
  );
  const tasks = migrationFile(
    "tasks.csv",
    "external_id,account_external_id,title,due_date,policy_number,policy_carrier,policy_effective_date\nT,A,Review,2026-12-10,P-1,Example Mutual,2026-01-01",
  );
  const task = {
    kind: "tasks",
    id: "t",
    data: {
      ...tasks.rows[0],
      accountId: b.id,
      policyId: null,
      importOrigin: {
        source,
        externalId: "T",
        sourceAuthor: "",
        sourceCreatedAt: null,
      },
    },
  };
  const result = reconcileMigration(
    { ...current, tasks: [task] },
    session,
    source,
    [tasks],
  );
  assert.deepEqual(result.rows[0].checks, [
    "Account link",
    "Policy link",
    "Needs active task owner",
  ]);
  assert.throws(
    () =>
      migrationFile(
        "documents.csv",
        csvText([
          inventoryHeaders.documents,
          ["A", "example.txt", "10", "invalid", "", "", ""],
        ]),
      ),
    /SHA-256/,
  );
  assert.throws(
    () =>
      migrationFile(
        "owners.csv",
        csvText([inventoryHeaders.owners, ["A", "", ""]]),
      ),
    /email/,
  );
  const one = new File(["external_id,name\nA,Fixture"], "accounts.csv");
  await assert.rejects(readMigrationFiles([one, one]), /distinct name/);
  await assert.rejects(
    readMigrationFiles([one, new File([""], "unknown.csv")]),
    /template filename/,
  );
  assert.throws(
    () => compareMigrationExport(book, session, '{"schemaVersion":2}'),
    /versioned/,
  );
  assert.throws(
    () => compareMigrationExport(book, session, "not json"),
    /valid agency/,
  );
});
