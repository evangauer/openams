// scripts/check-import.mjs: offline CSV migration pre-check and batch splitter.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { importHeaders, parseImportCsv, REVIEWED_BATCH_MAX_BYTES } from "@openams/contracts/import-csv";

// A book exported without the optional columns, as most are.
const optional = ["type", "service_owner_email", "producer_email"];
const plain = (kind) => importHeaders[kind].filter((h) => !optional.includes(h)).join(",");

const script = fileURLToPath(new URL("../../../scripts/check-import.mjs", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const samplesDir = fileURLToPath(new URL("../../web/public/samples", import.meta.url));

const run = (...args) =>
  spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

test("validates the full fictional sample book in dependency order without touching disk state", () => {
  const result = run("--source", "Fictional sample", "--dir", samplesDir, "--json");
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.totalErrors, 0);
  assert.deepEqual(
    report.files.map((f) => f.kind),
    ["accounts", "policies", "contacts", "exposures", "notes", "tasks"],
  );
  assert.equal(report.files.find((f) => f.kind === "accounts").ready, 8);
  assert.equal(report.files.find((f) => f.kind === "policies").ready, 12);
});

test("catches cross-file missing accounts, bad policy links, and scrubs dynamic cell keys from diagnostics", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "openams-import-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeFileSync(
    join(dir, "accounts.csv"),
    `${plain("accounts")}\n` +
      `acc-1,Harbor Bakery,Harbor Bakery LLC,,active,Bakery,311811,info@harbor.example.test,555-0100,,10 Dock St,Portland,ME,04101\n`,
  );
  writeFileSync(
    join(dir, "policies.csv"),
    `${plain("policies")}\n` +
      `acc-1,HB-GL-01,General liability,Example Mutual,2026-01-01,2027-01-01,direct,4200,0,0,15\n` +
      `acc-missing,HB-GL-02,General liability,Example Mutual,2026-01-01,2027-01-01,direct,1800,0,0,15\n`,
  );
  writeFileSync(
    join(dir, "exposures.csv"),
    `${importHeaders.exposures.join(",")}\n` +
      `exp-1,acc-1,2026-02-01T12:00:00Z,Prior CSR,driver,Driver schedule,10 Dock St,Portland,ME,04101,Fleet,"{""Jordan Secret DL 999"":null}"\n`,
  );
  writeFileSync(
    join(dir, "notes.csv"),
    `${importHeaders.notes.join(",")}\n` +
      `note-1,acc-1,2026-02-01T12:00:00Z,Prior CSR,HB-GL-01,Example Mutual,2026-01-01,Confirmed renewal review,note,2026-02-01T12:00:00Z\n` +
      `note-2,acc-1,2026-02-02T12:00:00Z,Prior CSR,WRONG-POL,Example Mutual,2026-01-01,Unmatched policy note,note,2026-02-02T12:00:00Z\n`,
  );

  const splitDir = join(dir, "batches");
  const result = run("--dir", dir, "--split-dir", splitDir, "--json");
  assert.equal(result.status, 1);
  assert.equal(result.stdout.includes("Jordan Secret DL 999"), false, "must never echo dynamic values_json keys");
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.batchesWritten, false);
  assert.equal(report.totalErrors, 3);

  const policyReport = report.files.find((f) => f.kind === "policies");
  assert.deepEqual(policyReport.issues, [
    { row: 3, message: "Import the active account from this source before its related records." },
  ]);

  const exposureReport = report.files.find((f) => f.kind === "exposures");
  assert.equal(exposureReport.issues[0].row, 2);
  assert.match(exposureReport.issues[0].message, /^values_json:/);

  const noteReport = report.files.find((f) => f.kind === "notes");
  assert.deepEqual(noteReport.issues, [
    { row: 3, message: "Import the matching policy term before linking this activity." },
  ]);
});

test("validates >250-row and multi-byte UTF-8 books, enforces 200 KB UTF-8 byte & 280 KB JSON budgets, and guards --dir / --split-dir", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "openams-import-split-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Unrecognized CSV filename in --dir is refused rather than silently skipped.
  const typoDir = join(dir, "typo");
  mkdirSync(typoDir);
  writeFileSync(join(typoDir, "Policies.CSV"), `${plain("policies")}\n`);
  const typoRes = run("--dir", typoDir);
  assert.equal(typoRes.status, 2);
  assert.match(typoRes.stderr, /Unrecognized CSV filename.*Policies\.CSV/);

  // --split-dir inside the OpenAMS repository checkout is refused.
  const insideRepoRes = run("--dir", samplesDir, "--split-dir", join(repoRoot, "tmp-batches"));
  assert.equal(insideRepoRes.status, 2);
  assert.match(insideRepoRes.stderr, /outside the OpenAMS repository/);

  const rows = [];
  for (let i = 1; i <= 310; i++) {
    rows.push(
      `acc-${String(i).padStart(4, "0")},"Sample Account ${i}, LLC",,,active,Retail,451211,acct${i}@sample.example.test,555-0199,,${i} Sample Ave,Madison,WI,53703`,
    );
  }
  const cleanFile = join(dir, "accounts.csv");
  writeFileSync(cleanFile, `${plain("accounts")}\n${rows.join("\n")}\n`);

  // Cross-batch duplicate (row 2 matches row 275 in batch 2) fails with exact CSV record row.
  const dupFile = join(dir, "dup-accounts.csv");
  const dupRows = [...rows];
  dupRows[273] = rows[0];
  writeFileSync(dupFile, `${plain("accounts")}\n${dupRows.join("\n")}\n`);

  const dupResult = run("--kind", "accounts", dupFile, "--json");
  assert.equal(dupResult.status, 1);
  assert.deepEqual(JSON.parse(dupResult.stdout).files[0].issues, [
    { row: 275, message: "Duplicate external ID inside this file." },
  ]);

  // Multi-byte UTF-8 notes (< 200,000 chars, > 200,000 UTF-8 bytes) split by actual UTF-8 byte size and JSON body size.
  const accentedBody = "Résumé — café renewal review\n".repeat(160); // multi-byte UTF-8 + newlines
  const noteRows = [];
  for (let i = 1; i <= 45; i++) {
    noteRows.push(
      `note-${i},acc-0001,2026-02-01T12:00:00Z,Prior CSR,,,,"${accentedBody}",note,2026-02-01T12:00:00Z`,
    );
  }
  const utf8NotesFile = join(dir, "notes.csv");
  writeFileSync(utf8NotesFile, `${importHeaders.notes.join(",")}\n${noteRows.join("\n")}\n`);

  // Existing empty directory has its permissions tightened to 0700; non-empty directory is refused.
  const outDir = join(dir, "out");
  mkdirSync(outDir, { mode: 0o755 });
  chmodSync(outDir, 0o755);

  const okResult = run(
    "--accounts",
    cleanFile,
    "--notes",
    utf8NotesFile,
    "--split-dir",
    outDir,
    "--json",
  );
  assert.equal(okResult.status, 0, okResult.stderr);
  assert.equal(statSync(outDir).mode & 0o777, 0o700);
  const okReport = JSON.parse(okResult.stdout);
  assert.equal(okReport.batchesWritten, true);

  const notesReport = okReport.files.find((f) => f.kind === "notes");
  assert.ok(notesReport.batches >= 2, "multi-byte UTF-8 notes must split across multiple batches");
  for (const name of notesReport.writtenBatches) {
    const batchPath = join(outDir, name);
    const bytes = readFileSync(batchPath);
    assert.ok(bytes.byteLength <= REVIEWED_BATCH_MAX_BYTES, `${name} exceeded 200,000 UTF-8 bytes (${bytes.byteLength})`);
    assert.equal(statSync(batchPath).mode & 0o777, 0o600);
    const parsedBatch = parseImportCsv(bytes.toString("utf8"), "notes");
    const jsonApplyBytes = Buffer.byteLength(
      JSON.stringify({ input: { kind: "notes", source: "Local check", rows: parsedBatch }, fingerprint: "0".repeat(64) }),
      "utf8",
    );
    assert.ok(jsonApplyBytes < 300 * 1024, `${name} JSON apply body exceeded 300 KiB (${jsonApplyBytes})`);
  }

  // Re-running against a non-empty --split-dir refuses before touching files.
  const collide = run("--kind", "accounts", cleanFile, "--split-dir", outDir);
  assert.equal(collide.status, 2);
  assert.match(collide.stderr, /new or empty directory/);
});

test("blank premiums fail closed, explicit zero is valid, and arbitrary fact keys never reach diagnostics", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "openams-rehearsal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const accounts = join(samplesDir, "accounts.csv");
  const policies = join(dir, "policies.csv");
  const exposures = join(dir, "exposures.csv");
  const example = readFileSync(join(samplesDir, "policies.csv"), "utf8").split("\n").slice(0, 2).join("\n");
  const check = () => run("--accounts", accounts, "--policies", policies, "--json");
  writeFileSync(policies, example.replace(",3850,", ",  ,"));
  const blank = check();
  assert.equal(blank.status, 1);
  assert.match(blank.stdout, /Row 2: premium is required/);
  writeFileSync(policies, example.replace(",3850,", ",0,"));
  const zero = check();
  assert.equal(zero.status, 0);
  assert.equal(JSON.parse(zero.stdout).files[1].premiumCents, 0);

  const exampleExposure = readFileSync(join(samplesDir, "exposures.csv"), "utf8").split("\n").slice(0, 2).join("\n");
  writeFileSync(exposures, exampleExposure.replace('""year"":2023', '""field:FICTIONAL_MARKER\\nmore"":null'));
  for (const mode of [[], ["--json"]]) {
    const result = run("--accounts", accounts, "--exposures", exposures, ...mode);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /values_json:/);
    assert.doesNotMatch(result.stdout + result.stderr, /FICTIONAL_MARKER/);
  }
});

test("source controls prevent splitting an incomplete book down to a one-cent discrepancy", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "openams-control-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const check = (...args) => run("--dir", samplesDir, "--json", "--split-dir", join(dir, "out"), ...args);
  const mismatch = check("--expect-accounts", "9", "--expect-policies", "13", "--expect-premium", "131315.01");
  assert.equal(mismatch.status, 1);
  const failed = JSON.parse(mismatch.stdout);
  assert.equal(failed.totalErrors, 3);
  assert.equal(failed.batchesWritten, false);
  assert.equal(failed.reconciliation[2].actual, 13131500);
  assert.equal(failed.reconciliation[2].expected, 13131501);
  assert.equal(check("--expect-premium", "1.005").status, 2);
  const matched = check("--expect-accounts", "8", "--expect-policies", "12", "--expect-premium", "131315");
  assert.equal(matched.status, 0);
  assert.equal(JSON.parse(matched.stdout).batchesWritten, true);
});

test("rejects invalid UTF-8 and aliases pointing into the checkout", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "openams-encoding-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "accounts.csv"), Buffer.from("external_id,name\na,Invalid\xff", "latin1"));
  const invalid = run("--dir", dir);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /UTF-8/);
  symlinkSync(repoRoot, join(dir, "alias"), "junction");
  const alias = run("--dir", samplesDir, "--split-dir", join(dir, "alias", "unused-output"));
  assert.equal(alias.status, 2);
  assert.match(alias.stderr, /outside the OpenAMS repository/);
});

test("a book that names its team by email passes the offline check without printing an address", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "openams-import-team-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "accounts.csv"),
    `${importHeaders.accounts.join(",")}\n` +
      `acc-1,Harbor Bakery,Harbor Bakery LLC,,business,active,Bakery,311811,info@harbor.example.test,555-0100,,10 Dock St,Portland,ME,04101,service@agency.example.test,producer@agency.example.test\n` +
      `acc-2,Dockside Cafe,Dockside Cafe LLC,,,active,Cafe,722515,info@dockside.example.test,555-0101,,12 Dock St,Portland,ME,04101,,not an email\n`,
  );
  writeFileSync(
    join(dir, "policies.csv"),
    `${importHeaders.policies.join(",")}\n` +
      `acc-1,HB-GL-01,General liability,Example Mutual,2026-01-01,2027-01-01,direct,4200,0,0,15,producer@agency.example.test\n`,
  );
  const json = run("--dir", dir, "--json");
  assert.equal(json.status, 1);
  const report = JSON.parse(json.stdout);
  assert.equal(report.teamEmails, 2);
  assert.deepEqual(report.files.find((f) => f.kind === "accounts").issues.map((i) => i.row), [3]);
  assert.equal(report.files.find((f) => f.kind === "policies").ready, 1);
  const text = run("--dir", dir);
  assert.match(text.stdout, /NOTE {2}2 team emails are named as owners/);
  for (const out of [json.stdout, text.stdout])
    assert.equal(/agency\.example\.test|not an email/.test(out), false, "never echo an owner cell");
});

test("a client list can say who is a person, and an unknown type is pointed out", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "openams-import-type-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "accounts.csv");
  writeFileSync(file, "external_id,name,type\nacc-1,Dana Fixture,person\nacc-2,Harbor Bakery,\nacc-3,Dockside Cafe,company\n");
  const report = JSON.parse(run("--kind", "accounts", file, "--json").stdout).files[0];
  assert.equal(report.ready, 2);
  assert.deepEqual(report.issues.map(({ row, message }) => [row, message.split(":")[0]]), [[4, "type"]]);
});
