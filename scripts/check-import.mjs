#!/usr/bin/env node
// Validates OpenAMS migration CSVs locally in memory using the exact CSV parser and
// domain import planner, without starting a server, modifying ~/.openams/local, or
// sending client records over the network. Optionally splits validated files larger
// than 250 rows (or 200,000 bytes) into numbered batches ready for reviewed web import.
//
//   npm run check:import -- --dir apps/web/public/samples
//   npm run check:import -- --source "Legacy export" --kind accounts accounts.csv
//   npm run check:import -- --source "Legacy export" --accounts a.csv --policies p.csv --split-dir ~/openams-batches
//
// Exits 0 when every checked file passes, 1 on validation errors, 2 on usage/path errors.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  OFFLINE_IMPORT_MAX_BYTES,
  importKindFromValue,
  importKinds,
  parseImportCsv,
  splitImportCsvBatches,
} from "@openams/contracts/import-csv";
import { applyImport, planImport } from "../apps/api/dist/import.js";
import { AmsService } from "../apps/api/dist/service.js";
import { SqliteAmsRepository } from "../apps/api/dist/sqlite-repository.js";

const REPO_ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));

const USAGE =
  "Optional source totals: --expect-accounts <count> --expect-policies <count> --expect-premium <dollars>\n" +
  "Usage:\n" +
  "  npm run check:import -- [--source <label>] --dir <folder> [--split-dir <empty-dir-outside-repo>] [--json]\n" +
  "  npm run check:import -- [--source <label>] --kind <accounts|policies|contacts|exposures|notes|tasks> <file.csv> [--split-dir <empty-dir-outside-repo>] [--json]\n" +
  "  npm run check:import -- [--source <label>] [--accounts <f>] [--policies <f>] [--contacts <f>] [--exposures <f>] [--notes <f>] [--tasks <f>] [--split-dir <empty-dir-outside-repo>] [--json]";

function failUsage(message) {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

/** Strip dynamic user-supplied JSON object keys so cell contents never appear in diagnostics. */
function scrubDiagnostic(message) {
  if (/^values[.:]/.test(message)) return "values_json: invalid exposure fact.";
  if (/Unrecognized keys?:/i.test(message)) return "Unrecognized field.";
  return String(message);
}

function isInsideRepo(targetPath) {
  // Resolve aliases even when the leaf directory does not exist yet.
  let parent = targetPath;
  while (!existsSync(parent)) {
    if (dirname(parent) === parent) failUsage("Cannot resolve the output folder.");
    parent = dirname(parent);
  }
  const physical = resolve(realpathSync(parent), relative(parent, targetPath));
  const rel = relative(REPO_ROOT, physical);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      source: { type: "string" },
      dir: { type: "string" },
      kind: { type: "string" },
      "split-dir": { type: "string" },
      "expect-accounts": { type: "string" },
      "expect-policies": { type: "string" },
      "expect-premium": { type: "string" },
      json: { type: "boolean" },
      accounts: { type: "string" },
      policies: { type: "string" },
      contacts: { type: "string" },
      exposures: { type: "string" },
      notes: { type: "string" },
      tasks: { type: "string" },
    },
  });
} catch (error) {
  failUsage(error instanceof Error ? error.message : String(error));
}

const { values, positionals } = parsed;
const source = (values.source ?? "Local check").trim();
if (!source || source.length > 80) {
  failUsage("--source must be between 1 and 80 characters.");
}

if (values["split-dir"] !== undefined) {
  const splitDir = resolve(values["split-dir"]);
  if (isInsideRepo(splitDir)) {
    failUsage("--split-dir must be outside the OpenAMS repository tree so batch files are never written inside a checkout.");
  }
  if (existsSync(splitDir)) {
    const stat = statSync(splitDir);
    if (!stat.isDirectory()) {
      failUsage(`--split-dir is not a directory: ${splitDir}`);
    }
    if (readdirSync(splitDir).length > 0) {
      failUsage(`--split-dir must be a new or empty directory: ${splitDir}`);
    }
  }
}

const explicitKinds = importKinds.filter((kind) => values[kind] !== undefined);
const modes = [
  values.dir !== undefined,
  values.kind !== undefined || positionals.length > 0,
  explicitKinds.length > 0,
].filter(Boolean).length;

if (modes !== 1) {
  failUsage("Choose one input mode: --dir <folder>, --kind <kind> <file.csv>, or explicit --<kind> <file.csv> flags.");
}

const targets = [];
if (values.dir !== undefined) {
  const dir = resolve(values.dir);
  let entries;
  try {
    entries = readdirSync(dir);
  } catch (error) {
    console.error(`Could not read directory ${dir}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const expectedNames = new Set(importKinds.map((k) => `${k}.csv`));
  const unknownCsvs = entries
    .filter((name) => /\.csv$/i.test(name) && !expectedNames.has(name))
    .sort();
  if (unknownCsvs.length > 0) {
    failUsage(
      `Unrecognized CSV filename(s) in ${values.dir}: ${unknownCsvs.join(", ")}. Rename to ${[...expectedNames].join(", ")} or pass explicit --<kind> flags.`,
    );
  }
  for (const kind of importKinds) {
    const name = `${kind}.csv`;
    if (entries.includes(name)) targets.push({ kind, file: join(dir, name) });
  }
  if (!targets.length) {
    failUsage(`No ${importKinds.map((k) => `${k}.csv`).join(", ")} files found in ${values.dir}.`);
  }
} else if (values.kind !== undefined || positionals.length > 0) {
  const kind = importKindFromValue(values.kind);
  if (!kind || positionals.length !== 1) {
    failUsage(`--kind must be one of ${importKinds.join(", ")} followed by a single CSV file path.`);
  }
  targets.push({ kind, file: resolve(positionals[0]) });
} else {
  for (const kind of importKinds) {
    if (values[kind] !== undefined) {
      targets.push({ kind, file: resolve(values[kind]) });
    }
  }
}

// Independent source totals catch entire missing records that row validation cannot.
const expectations = [];
for (const metric of ["accounts", "policies", "premium"]) {
  const flag = "expect-" + metric;
  const raw = values[flag];
  if (raw === undefined) continue;
  const money = metric === "premium";
  const kind = money ? "policies" : metric;
  if (!targets.some((target) => target.kind === kind)) failUsage(`--${flag} requires a ${kind} file.`);
  const pattern = money ? /^\d+(?:\.\d{1,2})?$/ : /^\d+$/;
  if (!pattern.test(raw)) failUsage(`--${flag} needs a nonnegative ${money ? "dollar amount with at most two decimal places" : "integer"}.`);
  const [whole, fraction = ""] = raw.split(".");
  const expected = money ? Number(whole + fraction.padEnd(2, "0")) : Number(whole);
  if (!Number.isSafeInteger(expected)) failUsage(`--${flag} is too large.`);
  expectations.push({ metric: money ? "premiumCents" : metric, kind, expected });
}

const actor = {
  tenantId: "offline-import-check",
  userId: "offline-admin",
  role: "admin",
  name: "Offline check",
};

const repository = new SqliteAmsRepository(":memory:");
// Owner columns name the people who sign in to the agency's workspace, which
// this offline check cannot see. A well-formed email stands in for a team
// member here; the workspace matches it to the real team when the file is imported.
const standIns = new Map();
const team = async () => [...standIns.values()];
const standIn = (rows) => {
  for (const row of rows)
    for (const email of [row.serviceOwnerEmail, row.producerEmail]) {
      const key = typeof email === "string" ? email.trim().toLowerCase() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key) || standIns.has(key)) continue;
      standIns.set(key, {
        id: `offline_member_${standIns.size + 1}`,
        name: "Team member",
        email: key,
        role: "manager",
        active: true,
      });
    }
};
const service = new AmsService({ repository, members: team });
const preparedBatches = new Map();
const fileReports = [];

try {
  for (const { kind, file } of targets) {
    let text;
    try {
      const info = statSync(file);
      if (!info.isFile() || info.size > OFFLINE_IMPORT_MAX_BYTES)
        failUsage(`Use a regular ${kind} CSV up to 50 MiB.`);
      text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
    } catch {
      failUsage(`Cannot read the ${kind} file as UTF-8. Check its permissions and encoding.`);
    }
    let batchTexts;
    try {
      batchTexts = splitImportCsvBatches(text, kind);
    } catch (error) {
      const message = scrubDiagnostic(error instanceof Error ? error.message : String(error));
      const rowMatch = /\bRow (\d+)\b/i.exec(message);
      fileReports.push({
        kind,
        file,
        rows: 0,
        ready: 0,
        errors: 1,
        batches: 0,
        premiumCents: 0,
        issues: [{ row: rowMatch ? Number(rowMatch[1]) : 1, message }],
      });
      continue;
    }

    preparedBatches.set(kind, batchTexts);
    let rowOffset = 0;
    let totalRows = 0;
    let ready = 0;
    let errors = 0;
    let premiumCents = 0;
    const issues = [];

    for (const batchText of batchTexts) {
      const batchRows = parseImportCsv(batchText, kind);
      standIn(batchRows);
      const plan = await planImport(actor, { source, kind, rows: batchRows }, repository, team);
      const validSlice = [];

      for (let i = 0; i < plan.rows.length; i++) {
        const row = plan.rows[i];
        const csvRow = rowOffset + row.line;
        if (row.status === "error") {
          errors++;
          issues.push({ row: csvRow, message: scrubDiagnostic(row.message) });
        } else if (row.status === "existing") {
          errors++;
          issues.push({
            row: csvRow,
            message:
              kind === "policies"
                ? "Duplicate policy term inside this file."
                : "Duplicate external ID inside this file.",
          });
        } else {
          ready++;
          premiumCents += Number(row.data?.premiumCents || 0);
          validSlice.push(batchRows[i]);
        }
      }

      if (validSlice.length) {
        const reviewed = validSlice.length === batchRows.length
          ? plan
          : await planImport(actor, { source, kind, rows: validSlice }, repository, team);
        const applied = await applyImport(actor, { source, kind, rows: validSlice }, repository, service, reviewed.fingerprint, team);
        if (!applied.complete || applied.created !== validSlice.length) {
          throw new Error("The offline import rehearsal did not complete.");
        }
      }

      rowOffset += batchRows.length;
      totalRows += batchRows.length;
    }

    fileReports.push({
      kind,
      file,
      rows: totalRows,
      ready,
      errors,
      batches: batchTexts.length,
      premiumCents,
      issues,
    });
  }
} catch {
  // Never dump exceptions or stack traces containing source records.
  console.error("Offline rehearsal failed. No batches were written. Check the files and retry.");
  process.exitCode = 1;
} finally {
  repository.close();
}

if (process.exitCode) process.exit(process.exitCode);
const totalRows = fileReports.reduce((sum, r) => sum + r.rows, 0);
const totalReady = fileReports.reduce((sum, r) => sum + r.ready, 0);
const reconciliation = expectations.map(({ metric, kind, expected }) => {
  const file = fileReports.find((report) => report.kind === kind);
  const actual = metric === "premiumCents" ? file.premiumCents : file.ready;
  return { metric, expected, actual, matches: actual === expected };
});
const totalErrors = fileReports.reduce((sum, r) => sum + r.errors, 0)
  + reconciliation.filter((check) => !check.matches).length;
let batchesWritten = false;

if (values["split-dir"] !== undefined && totalErrors === 0) {
  const splitDir = resolve(values["split-dir"]);
  if (isInsideRepo(splitDir)) failUsage("Choose an output folder outside the repository.");
  mkdirSync(splitDir, { recursive: true, mode: 0o700 });
  chmodSync(splitDir, 0o700);
  for (const report of fileReports) {
    const batches = preparedBatches.get(report.kind) ?? [];
    const names = [];
    for (let i = 0; i < batches.length; i++) {
      const name = `${report.kind}.batch-${String(i + 1).padStart(3, "0")}.csv`;
      const dest = join(splitDir, name);
      writeFileSync(dest, batches[i], { flag: "wx", mode: 0o600 });
      names.push(name);
    }
    report.writtenBatches = names;
  }
  batchesWritten = true;
}

const summary = {
  ok: totalErrors === 0,
  source,
  totalRows,
  totalReady,
  totalErrors,
  ...(values["split-dir"] !== undefined ? { batchesWritten } : {}),
  // A count only. The addresses themselves are never printed.
  teamEmails: standIns.size,
  reconciliation,
  files: fileReports,
};

if (values.json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  for (const report of fileReports) {
    const status = report.errors === 0 ? "PASS" : "FAIL";
    const money =
      report.kind === "policies" && report.ready > 0
        ? `, $${(report.premiumCents / 100).toFixed(2)} draft premium`
        : "";
    const batches = report.batches > 0 ? `, ${report.batches} reviewed batch${report.batches === 1 ? "" : "es"}` : "";
    console.log(
      `${status}  ${report.kind} (${report.rows} row${report.rows === 1 ? "" : "s"}, ${report.ready} ready, ${report.errors} error${report.errors === 1 ? "" : "s"}${batches}${money})`,
    );
    for (const issue of report.issues.slice(0, 50)) {
      console.log(`      row ${issue.row}: ${issue.message}`);
    }
    if (report.issues.length > 50) {
      console.log(`      ... and ${report.issues.length - 50} more error(s).`);
    }
    if (report.writtenBatches?.length) {
      console.log(`      wrote: ${report.writtenBatches.join(", ")}`);
    }
  }
  for (const { metric, expected, actual, matches } of reconciliation) {
    const money = metric === "premiumCents";
    const format = (n) => money ? "$" + (n / 100).toFixed(2) : String(n);
    console.log(`${matches ? "MATCH" : "MISMATCH"}  ${money ? "premium" : metric}: source ${format(expected)}, ready ${format(actual)}`);
  }
  if (standIns.size)
    console.log(
      `NOTE  ${standIns.size} team email${standIns.size === 1 ? " is" : "s are"} named as owners. This check cannot see your team: each must match an active team member's sign-in email when the file is imported.`,
    );
  if (values["split-dir"] !== undefined && !batchesWritten) {
    console.log("\nNo batch files were written because validation errors remain.");
  }
  console.log(
    `\n${summary.ok ? "Ready for reviewed dry run" : "Fix errors before importing"}: ${totalReady} ready, ${totalErrors} error${totalErrors === 1 ? "" : "s"} across ${fileReports.length} file${fileReports.length === 1 ? "" : "s"}.`,
  );
}

process.exit(summary.ok ? 0 : 1);
