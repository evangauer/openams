// Guided CSV migration (import-mapping.ts, import-mapping-view.tsx, import-dialog.tsx):
// legacy headers are matched locally, ignored columns need a person's choice, mapped rows
// parse exactly like the template, and the dry run must reconcile before import.
// Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  importHeaders,
  importKinds,
  importTemplates,
  parseImportCsv,
  readCsvRows,
  formatCsvRow,
} from "../src/features/agency/import-csv";
import {
  IGNORE_COLUMN,
  checkImportMapping,
  describeMapping,
  describeMappingIssues,
  importRowsFromTable,
  isTemplateHeaders,
  mappedTemplateCsv,
  readImportTable,
  reconcileImportPlan,
  requiredImportHeaders,
  suggestImportField,
  suggestImportMapping,
} from "../src/features/agency/import-mapping";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { ImportColumnMapping, ImportReconciliationSummary } = await import(
  "../src/features/agency/import-mapping-view"
);

// The required fields match what parseImportCsv enforces for every kind.
for (const kind of importKinds) {
  const [headers, sample] = readCsvRows(importTemplates[kind]);
  const keep = (names: readonly string[]) => {
    const indexes = headers.flatMap((h, i) => (names.includes(h) ? [i] : []));
    return `${formatCsvRow(indexes.map((i) => headers[i]))}\n${formatCsvRow(indexes.map((i) => sample[i]))}\n`;
  };
  assert.equal(parseImportCsv(keep(requiredImportHeaders[kind]), kind).length, 1, kind);
  for (const header of requiredImportHeaders[kind]) {
    assert.ok(importHeaders[kind].includes(header), `${kind}.${header} is a template header`);
    assert.throws(
      () => parseImportCsv(keep(requiredImportHeaders[kind].filter((h) => h !== header)), kind),
      /template headers/,
      `${kind} requires ${header}`,
    );
  }
  // Template files keep the exact-template flow, in any header case.
  assert.equal(isTemplateHeaders(kind, headers), true);
  assert.equal(isTemplateHeaders(kind, headers.map((h) => h.toUpperCase())), true);
  const table = readImportTable(importTemplates[kind]);
  assert.deepEqual(
    importRowsFromTable(kind, importTemplates[kind], table, []),
    parseImportCsv(importTemplates[kind], kind),
  );
  // Mapping a template file onto itself produces the same rows.
  assert.deepEqual(
    parseImportCsv(mappedTemplateCsv(table, suggestImportMapping(kind, table.headers)), kind),
    parseImportCsv(importTemplates[kind], kind),
  );
}

// A legacy policy export: recognized names are suggested, unknown ones wait for a person.
const legacy = [
  "Client ID,Policy #,LOB,Insurer,Eff Date,Exp Date,Written Premium,Commission %,Producer Code,",
  'ex-100,EX-GL-100,General liability,"Example Mutual, Inc.",2026-01-01,2027-01-01,12500.50,15,P7,',
  "ex-101,EX-AU-101,Commercial auto,Example Casualty,2026-02-01,2027-02-01,8000,12.5,P7,",
  "ex-102,EX-WC-102,Workers compensation,Example Mutual,2026-03-01,2027-03-01,4200,10,P9,",
].join("\r\n");
const table = readImportTable(legacy);
assert.equal(table.rows.length, 3);
assert.equal(isTemplateHeaders("policies", table.headers), false);
const suggested = suggestImportMapping("policies", table.headers);
assert.deepEqual(suggested, [
  "account_external_id",
  "policy_number",
  "line",
  "carrier",
  "effective_date",
  "expiration_date",
  "premium",
  "commission_rate",
  null,
  null,
]);
// Context matters: a client ID is the record itself in an accounts export.
assert.equal(suggestImportField("accounts", "Client ID"), "external_id");
assert.equal(suggestImportField("contacts", "Client ID"), "account_external_id");
assert.equal(suggestImportField("accounts", "Zip Code"), "zip");
assert.equal(suggestImportField("notes", "Note Text"), "body");
assert.equal(suggestImportField("tasks", "Subject"), "title");
assert.equal(suggestImportField("policies", "Producer Code"), null);
// The first claim wins; nothing is suggested twice.
assert.deepEqual(suggestImportMapping("policies", ["Premium", "Written Premium"]), ["premium", null]);

let check = checkImportMapping("policies", table, suggested);
assert.equal(check.ready, false);
assert.deepEqual(check.undecided, ["Producer Code", "Column 10"]);
assert.deepEqual(check.missing, []);
assert.match(describeMappingIssues(check).join(" "), /"Ignore" for Producer Code, Column 10/);
assert.throws(() => importRowsFromTable("policies", legacy, table, suggested), /Choose a field or "Ignore"/);

// Missing and duplicate fields block validation with plain messages.
const broken = [...suggested];
broken[6] = "tax"; // premium no longer mapped
broken[7] = "tax"; // tax chosen twice
broken[8] = IGNORE_COLUMN;
broken[9] = IGNORE_COLUMN;
check = checkImportMapping("policies", table, broken);
assert.deepEqual(check.missing, ["premium"]);
assert.deepEqual(check.duplicates, [{ target: "tax", columns: ["Written Premium", "Commission %"] }]);
assert.deepEqual(check.undecided, []);
assert.equal(check.ready, false);
const issues = describeMappingIssues(check);
assert.match(issues[0], /required field: Premium\./);
assert.match(issues[1], /Tax is chosen for Written Premium and Commission %; keep one/);
// A choice outside the kind's template is never accepted.
const foreign = [...suggested];
foreign[8] = "values_json";
foreign[9] = IGNORE_COLUMN;
assert.deepEqual(checkImportMapping("policies", table, foreign).undecided, ["Producer Code"]);

// Once the unknown columns are explicitly ignored, the mapped rows parse like the template.
const mapping = [...suggested];
mapping[8] = IGNORE_COLUMN;
mapping[9] = IGNORE_COLUMN;
check = checkImportMapping("policies", table, mapping);
assert.equal(check.ready, true);
assert.equal(check.mapped, 8);
assert.equal(check.ignored, 2);
const rows = importRowsFromTable("policies", legacy, table, mapping);
assert.equal(rows.length, 3);
assert.deepEqual(rows[0], {
  accountExternalId: "ex-100",
  number: "EX-GL-100",
  line: "General liability",
  carrier: "Example Mutual, Inc.",
  effectiveDate: "2026-01-01",
  expirationDate: "2027-01-01",
  billing: "direct",
  premiumCents: 1250050,
  taxCents: 0,
  feeCents: 0,
  commissionBps: 1500,
});
assert.equal(rows[1].commissionBps, 1250);
assert.ok(!JSON.stringify(rows).includes("P7"), "ignored columns never leave the browser");
assert.deepEqual(describeMapping(table, mapping).slice(-2), [
  { column: "Producer Code", field: "ignored" },
  { column: "Column 10", field: "ignored" },
]);
// Values from mapped columns are still validated centrally.
const dollars = legacy.replace("12500.50", '"$12,500"');
assert.throws(
  () => importRowsFromTable("policies", dollars, readImportTable(dollars), mapping),
  /premium must be a plain number/,
);

// Local reading rejects malformed files before any mapping.
assert.throws(() => readImportTable("a,b\n1,2,3\n"), /Row 2 has 3 fields; expected 2/);
assert.throws(() => readImportTable("a,b\n"), /no data rows/);

// Reconciliation: every source row once, and policy premium by status.
const plan = (statuses: string[], premiumCents: number, lines = statuses.map((_, i) => i + 2)) => ({
  ready: statuses.filter((s) => s === "ready").length,
  existing: statuses.filter((s) => s === "existing").length,
  errors: statuses.filter((s) => s === "error").length,
  premiumCents,
  rows: statuses.map((status, i) => ({ line: lines[i], status })),
});
let r = reconcileImportPlan("policies", rows, plan(["ready", "existing", "error"], 1250050));
assert.equal(r.balanced, true);
assert.deepEqual(r.premium, {
  source: 2470050,
  ready: 1250050,
  existing: 800000,
  errors: 420000,
  unaccounted: 0,
  reported: 1250050,
  balanced: true,
});
// The server's ready premium disagrees with the rows it called ready.
r = reconcileImportPlan("policies", rows, plan(["ready", "existing", "error"], 1250000));
assert.equal(r.rowsBalanced, true);
assert.equal(r.premium?.balanced, false);
assert.equal(r.balanced, false);
// A row missing from the dry run, or one reported twice.
r = reconcileImportPlan("policies", rows, plan(["ready", "ready"], 2050050));
assert.equal(r.unaccounted, 1);
assert.equal(r.balanced, false);
assert.equal(r.premium?.unaccounted, 420000);
r = reconcileImportPlan("policies", rows, plan(["ready", "ready", "ready"], 3300050, [2, 3, 3]));
assert.equal(r.rowsBalanced, false);
// Other kinds reconcile row counts only.
r = reconcileImportPlan("contacts", [{}, {}], plan(["existing", "ready"], 0));
assert.equal(r.premium, null);
assert.equal(r.balanced, true);

const dropped = readImportTable("Client ID,Account Name,Legacy flag\n1,Example,yes\n,,only");
assert.throws(() => mappedTemplateCsv(dropped, ["external_id", "name", IGNORE_COLUMN]), /Row 3 has no data/);
assert.equal(reconcileImportPlan("accounts", [{}], {
  ...plan(["existing"], 0), ready: 1, existing: 0,
}).balanced, false);

// The mapping step: labelled selects, explicit ignore option, text states, live summary.
const unfinished = renderToStaticMarkup(
  createElement(ImportColumnMapping, {
    kind: "policies",
    table,
    mapping: broken.map((c, i) => (i >= 8 ? null : c)),
    check: checkImportMapping("policies", table, broken.map((c, i) => (i >= 8 ? null : c))),
    onChange: () => {},
    onIgnoreUndecided: () => {},
  }),
);
assert.match(unfinished, /<legend>Match your columns to policy terms<\/legend>/);
assert.match(unfinished, /nothing is sent until you\s+validate/);
assert.match(unfinished, /OpenAMS field for column Producer Code/);
assert.match(unfinished, /<option value="__ignore__">Ignore this column<\/option>/);
assert.match(unfinished, /<optgroup label="Required">/);
assert.match(unfinished, /aria-invalid="true"/);
assert.match(unfinished, /Chosen twice/);
assert.match(unfinished, /Needs a choice/);
assert.match(unfinished, /role="status" aria-live="polite"/);
assert.match(unfinished, /Mapping not finished/);
assert.match(unfinished, /Ignore all 2 undecided columns/);
assert.match(unfinished, /e\.g\. “Example Mutual, Inc\.”/);
const finished = renderToStaticMarkup(
  createElement(ImportColumnMapping, {
    kind: "policies",
    table,
    mapping,
    check: checkImportMapping("policies", table, mapping),
    onChange: () => {},
  }),
);
assert.match(finished, /Ready to validate\.<\/strong> 8 mapped, 2 ignored, 3 rows read locally/);
assert.doesNotMatch(finished, /aria-invalid/);

const balanced = renderToStaticMarkup(
  createElement(ImportReconciliationSummary, {
    kind: "policies",
    reconciliation: reconcileImportPlan("policies", rows, plan(["ready", "existing", "error"], 1250050)),
  }),
);
assert.match(balanced, /<caption>Policy premium reconciliation<\/caption>/);
assert.match(balanced, /Source rows<\/dt><dd>3</);
assert.match(balanced, /Already present/);
assert.match(balanced, /In rows with errors/);
assert.match(balanced, /role="status">Balanced: 3 source rows/);
const mismatch = renderToStaticMarkup(
  createElement(ImportReconciliationSummary, {
    kind: "policies",
    reconciliation: reconcileImportPlan("policies", rows, plan(["ready", "ready"], 2050050)),
  }),
);
assert.match(mismatch, /role="alert"><strong>Does not reconcile\.<\/strong>/);
assert.match(mismatch, /accounts for 2 of 3 source rows \(1 unmatched\)/);
assert.match(mismatch, /Not reported by the dry run/);
assert.match(mismatch, /Import is held until the dry run balances/);

// The dialog: nothing is sent while reading or mapping, import waits for a balanced dry
// run, and late answers for an earlier state are dropped.
const dialog = readFileSync(new URL("../src/features/agency/import-dialog.tsx", import.meta.url), "utf8");
const body = (name: string) => {
  const start = dialog.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return dialog.slice(start, dialog.indexOf("\n  }\n", start));
};
for (const name of ["chooseFile", "chooseColumn", "ignoreUndecided", "invalidate"])
  assert.doesNotMatch(body(name), /request|fetch\(/, `${name} sends nothing`);
assert.equal(dialog.match(/request</g)?.length, 2);
assert.match(body("validate"), /"import\/validate"/);
assert.match(body("validate"), /if \(token !== revision\.current\) return;\n\s+setInput\(value\);/);
assert.match(body("apply"), /reconciliation\?\.balanced/);
assert.match(body("apply"), /fingerprint: plan\.fingerprint/);
assert.match(dialog, /const canImport =\n\s+!!plan && !!reconciliation\?\.balanced && plan\.ready > 0 && !plan\.errors && !result\?\.complete/);
for (const name of ["chooseFile", "chooseColumn", "ignoreUndecided"]) assert.match(body(name), /invalidate\(\)/);
assert.match(body("ignoreUndecided"), /mapping\[index\] \?\? IGNORE_COLUMN/);

console.log("import mapping regression passed.");
