// Guided CSV migration (import-mapping.ts, import-rows.ts, import-mapping-view.tsx,
// import-dialog.tsx): legacy headers are matched locally, ignored columns need a person's
// choice, mapped rows read exactly like the template, a bad row never hides the others and
// the dry run must reconcile before import. scripts/first-load.test.mjs sends a whole book.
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
  requiredImportHeaders,
  formatCsvRow,
  type ImportKind,
} from "../src/features/agency/import-csv";
import {
  IGNORE_COLUMN,
  PROBLEM_COLUMN,
  checkImportMapping,
  describeMapping,
  describeMappingIssues,
  isTemplateHeaders,
  readImportTable,
  reconcileImportPlan,
  suggestImportField,
  suggestImportMapping,
  type ImportMapping,
  type ImportTable,
} from "../src/features/agency/import-mapping";
import {
  describeDate,
  describeRate,
  importParts,
  problemCsv,
  readImportRows,
  slashedDates,
  smallRates,
  unsaid,
} from "../src/features/agency/import-rows";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { ImportColumnMapping, ImportProblems, ImportReading, ImportReconciliationSummary } =
  await import("../src/features/agency/import-mapping-view");
const valuesOf = (kind: ImportKind, table: ImportTable, mapping: ImportMapping) =>
  readImportRows(kind, table, mapping, "month_first").map((row) => {
    assert.equal(row.problem, undefined);
    return row.values;
  });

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
  assert.equal(isTemplateHeaders(kind, table.headers, table.rows), true);
  assert.deepEqual(
    valuesOf(kind, table, suggestImportMapping(kind, table.headers, table.rows)),
    parseImportCsv(importTemplates[kind], kind),
  );
  assert.deepEqual(
    valuesOf(kind, table, []),
    parseImportCsv(importTemplates[kind], kind),
  );
  // The same file with a column to leave behind is mapped, and produces the same rows.
  const wider = readImportTable(
    `${formatCsvRow([...headers, "Legacy flag"])}\n${formatCsvRow([...sample, "yes"])}\n`,
  );
  assert.equal(isTemplateHeaders(kind, wider.headers), false);
  assert.deepEqual(
    valuesOf(
      kind,
      wider,
      suggestImportMapping(kind, wider.headers).map((choice) => choice ?? IGNORE_COLUMN),
    ),
    parseImportCsv(importTemplates[kind], kind),
  );
}

// Even exact template headings can mean something else in a legacy export.
const types = readImportTable("external_id,name,type\nA,Fixture One,Lead\nB,Fixture Two,Client");
assert.equal(isTemplateHeaders("accounts", types.headers, types.rows), false);
const byWords = suggestImportMapping("accounts", types.headers, types.rows);
assert.deepEqual(byWords, ["external_id", "name", "status"]);
assert.deepEqual(unsaid("accounts", types, byWords, "type"), { rows: 2, all: true });
assert.deepEqual(unsaid("accounts", types, byWords, "status"), { rows: 0, all: false });
assert.deepEqual(
  readImportRows("accounts", types, byWords, "month_first", false, { type: "business" })
    .map((row) => [row.problem, row.values?.status, row.values?.type]),
  [[undefined, "prospect", "business"], [undefined, "active", "business"]],
);
const mixedStatus = readImportTable("external_id,name,Status\nA,Fixture One,Active\nB,Fixture Two,Personal");
assert.equal(isTemplateHeaders("accounts", mixedStatus.headers, mixedStatus.rows), false);
assert.deepEqual(
  valuesOf("accounts", mixedStatus, ["external_id", "name", IGNORE_COLUMN]).map((row) => row?.status),
  ["prospect", "prospect"],
);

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
assert.throws(
  () => readImportRows("policies", table, suggested, "month_first"),
  /Choose a field or "Ignore"/,
);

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
const rows = readImportRows("policies", table, mapping, "month_first");
assert.deepEqual(rows.map((row) => [row.line, row.identity, row.problem]), [
  [2, "EX-GL-100", undefined],
  [3, "EX-AU-101", undefined],
  [4, "EX-WC-102", undefined],
]);
assert.deepEqual(rows[0].values, {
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
assert.equal(rows[1].values?.commissionBps, 1250);
assert.ok(!JSON.stringify(rows).includes("P7"), "ignored columns never leave the browser");
assert.deepEqual(describeMapping(table, mapping).slice(-2), [
  { column: "Producer Code", field: "ignored" },
  { column: "Column 10", field: "ignored" },
]);

// Ordinary ways of writing a value are read. Anything else is that row's problem alone.
const written = (cells: Record<string, string>) => {
  const values = { external_id: "ex-1", name: "Example", ...cells };
  const file = readImportTable(
    `${formatCsvRow(Object.keys(values))}\n${formatCsvRow(Object.values(values))}\n`,
  );
  return readImportRows("accounts", file, [], "month_first")[0];
};
assert.equal(written({ status: "Active" }).values?.status, "active");
const term = (cells: Record<string, string>, order: "month_first" | "day_first" = "month_first") => {
  const values = {
    account_external_id: "ex-1",
    policy_number: "EX-1",
    line: "Business auto",
    carrier: "Example Mutual",
    effective_date: "2026-03-04",
    expiration_date: "2027-03-04",
    premium: "100",
    ...cells,
  };
  const file = readImportTable(
    `${formatCsvRow(Object.keys(values))}\n${formatCsvRow(Object.values(values))}\n`,
  );
  return readImportRows("policies", file, [], order)[0];
};
for (const [cell, cents] of [
  ["$12,500", 1250000],
  ["$ 1,250.5", 125050],
  ["1250.5000", 125050],
  ["0", 0],
  ["100", 10000],
] as const)
  assert.equal(term({ premium: cell }).values?.premiumCents, cents, cell);
for (const cell of ["12,50", "1,2340", "$", "12.345", "1 250", "€10"]) {
  const read = term({ premium: cell });
  assert.equal(read.values, null, cell);
  assert.equal(read.premiumCents, undefined, cell);
  assert.match(read.problem ?? "", /^Premium must be a plain number/, cell);
}
assert.equal(term({ commission_rate: "12.5%" }).values?.commissionBps, 1250);
for (const [cell, billing] of [
  ["Direct Bill", "direct"],
  ["agency-billed", "agency"],
  ["AGENCY", "agency"],
  ["Mortgagee", "Mortgagee"],
])
  assert.equal(term({ billing: cell }).values?.billing, billing);
for (const [cell, order, date] of [
  ["3/4/2026", "month_first", "2026-03-04"],
  ["3/4/2026", "day_first", "2026-04-03"],
  ["03-04-2026 12:00:00 AM", "month_first", "2026-03-04"],
  ["2026-03-04T00:00:00", "month_first", "2026-03-04"],
  ["2026-03-04 00:00:00.000", "day_first", "2026-03-04"],
] as const)
  assert.equal(term({ effective_date: cell }, order).values?.effectiveDate, date, cell);
for (const cell of ["2/30/2026", "14/3/2026", "3/4/26", "2026-3-4", "3/4/2026 9:30", "soon"]) {
  const read = term({ effective_date: cell });
  assert.deepEqual(
    [read.values, read.problem, read.premiumCents],
    [null, "Effective date is not a real date.", 10000],
    cell,
  );
}
// A date alone counts as noon UTC. A time without a zone is read in UTC on every computer.
const noted = (at: string, order: "month_first" | "day_first" = "month_first") => {
  const file = readImportTable(
    `external_id,account_external_id,body,occurred_at,source_created_at\nn-1,ex-1,Called,${at},${at}\n`,
  );
  const [row] = readImportRows("notes", file, [], order);
  assert.equal(row.values?.occurredAt, row.values?.sourceCreatedAt);
  return row.values?.occurredAt ?? row.problem;
};
for (const [cell, order, at] of [
  ["3/14/2026", "month_first", "2026-03-14T12:00:00Z"],
  ["4/3/2026", "day_first", "2026-03-04T12:00:00Z"],
  ["2026-03-14", "month_first", "2026-03-14T12:00:00Z"],
  ["3/14/2026 12:00:00 AM", "month_first", "2026-03-14T12:00:00Z"],
  ["3/14/2026 9:30 AM", "month_first", "2026-03-14T09:30:00.000Z"],
  ["3/14/2026 12:05 pm", "month_first", "2026-03-14T12:05:00.000Z"],
  ["2026-03-14 21:30:15.000", "month_first", "2026-03-14T21:30:15.000Z"],
  ["14/3/2026T9:30:15.486 pm", "day_first", "2026-03-14T21:30:15.486Z"],
  ["2026-03-14T00:00:01.5", "month_first", "2026-03-14T00:00:01.500Z"],
  // What the template asks for stays as it is.
  ["2025-01-10T15:00:00Z", "month_first", "2025-01-10T15:00:00Z"],
  ["2025-01-10T00:00:00Z", "month_first", "2025-01-10T00:00:00Z"],
] as const)
  assert.equal(noted(cell, order), at, cell);
for (const cell of [
  "14/3/2026", "3/14/2026 25:00", "3/14/2026 13:10 PM", "3/14/2026 12:34:60", "yesterday", "9:30 AM",
])
  assert.match(String(noted(cell)), /^Occurred at is not a real date\./, cell);

// A second import in another time zone must find the same notes, even a second apart.
const activities = readImportTable(
  "Client ID,Date,Body\nex-1,1/1/2026 10:15:25,Check offer\nex-1,1/1/2026 10:15:26,Check offer",
);
const activityMapping = suggestImportMapping("notes", activities.headers, activities.rows);
const localZone = process.env.TZ;
try {
  process.env.TZ = "America/New_York";
  const east = valuesOf("notes", activities, activityMapping);
  assert.deepEqual(east.map((row) => row?.occurredAt), [
    "2026-01-01T10:15:25.000Z", "2026-01-01T10:15:26.000Z",
  ]);
  assert.notEqual(east[0]?.externalId, east[1]?.externalId);
  process.env.TZ = "America/Los_Angeles";
  assert.deepEqual(valuesOf("notes", activities, activityMapping), east);
} finally {
  if (localZone === undefined) delete process.env.TZ;
  else process.env.TZ = localZone;
}
assert.deepEqual(
  slashedDates("notes", { headers: ["Date"], rows: [["3/4/2026 9:30 AM"]] }, ["occurred_at"]),
  { order: "month_first", example: "3/4/2026" },
);
// Everything wrong with a row is said at once.
assert.equal(
  term({ policy_number: "", line: "", expiration_date: "never", premium: "" }).problem,
  "Policy number and Line of business are blank. Expiration date is not a real date. Premium is required. Enter 0 only for a zero-premium term.",
);

// Only a number above 12 shows which way round a file writes its dates.
const dated = (...cells: string[]) =>
  slashedDates(
    "policies",
    { headers: ["Eff Date"], rows: cells.map((cell) => [cell]) },
    ["effective_date"],
  );
assert.equal(dated("2026-03-04", ""), null);
assert.deepEqual(dated("", "3/4/2026"), { order: "month_first", example: "3/4/2026" });
assert.deepEqual(dated("3/4/2026", "25/4/2026"), { order: "day_first", example: "3/4/2026" });
assert.deepEqual(dated("3/4/2026", "25/4/2026", "4/25/2026")?.order, "month_first");
const midnight = readImportTable([
  "Client ID,Policy #,LOB,Carrier,Effective,Expiration,Premium",
  "ex-1,FX-3,Auto,Example,03/04/2026T00:00:00,03/04/2027T00:00:00,100",
  "ex-1,FX-4,Auto,Example,31/03/2026T00:00:00,31/03/2027T00:00:00,100",
].join("\n"));
const midnightMapping = suggestImportMapping("policies", midnight.headers, midnight.rows);
const interpretation = slashedDates("policies", midnight, midnightMapping);
assert.deepEqual(interpretation, { order: "day_first", example: "03/04/2026" });
assert.equal(
  describeDate(interpretation.example, interpretation.order),
  "03/04/2026 is read as April 3, 2026.",
);
assert.deepEqual(
  readImportRows("policies", midnight, midnightMapping, interpretation.order)
    .map((row) => [row.values?.effectiveDate, row.values?.expirationDate]),
  [["2026-04-03", "2027-04-03"], ["2026-03-31", "2027-03-31"]],
);
assert.deepEqual(dated("3/4/2026", "25/4/2026T00:00:00Z", "4/4/2026 00:00"), {
  order: "day_first", example: "3/4/2026",
});
assert.equal(describeDate("3/4/2026", "month_first"), "3/4/2026 is read as March 4, 2026.");
assert.equal(describeDate("3/4/2026", "day_first"), "3/4/2026 is read as April 3, 2026.");
assert.equal(describeDate("25/4/2026", "month_first"), "25/4/2026 is not a real date read this way.");

// Rates that are all below 1 are probably fractions. One ordinary rate settles it.
const rated = (...cells: string[]) => {
  const file = readImportTable(
    `${importTemplates.policies.split("\n")[0]}\n${cells
      .map((rate, i) => `ex-1,EX-${i},Auto,Example,2026-01-01,2027-01-01,direct,100,0,0,${rate},`)
      .join("\n")}\n`,
  );
  const example = smallRates("policies", file, []);
  return [
    example,
    ...readImportRows("policies", file, [], "month_first", example !== null).map(
      (row) => row.values?.commissionBps,
    ),
  ];
};
assert.deepEqual(rated("0", "", "0.15", ".125", "0.1"), ["0.15", 0, 0, 1500, 1250, 1000]);
assert.deepEqual(rated("0.5", "12"), [null, 50, 1200]);
assert.deepEqual(rated("0.5%"), [null, 50]);
assert.deepEqual(rated("0", ""), [null, 0, 0]);
assert.equal(smallRates("accounts", readImportTable(importTemplates.accounts), []), null);
assert.equal(describeRate(".125", true), ".125 is read as 12.5%.");
assert.equal(describeRate(".125", false), ".125 is read as 0.125%.");
assert.equal(describeRate("0.07", true), "0.07 is read as 7%.");

// One bad row keeps its place and the rest are read.
const mixed = readImportTable(
  "Client ID,Account Name,Legacy flag\n1,Example,yes\n2,Example two\n,,only\n1,Same id,no\n3,Example three,\n",
);
const flagged: ImportMapping = ["external_id", "name", IGNORE_COLUMN];
const mixedRows = readImportRows("accounts", mixed, flagged, "month_first");
assert.deepEqual(
  mixedRows.map(({ line, problem, repeats }) => [line, problem, repeats]),
  [
    [2, undefined, undefined],
    [3, "This row has 2 columns and the header has 3.", undefined],
    [4, "The matched columns are blank in this row.", undefined],
    [5, "This is the same record as row 2.", true],
    [6, undefined, undefined],
  ],
);
// Those rows come back with their own cells, ignored ones too, and can be sent again.
const listed = mixedRows.flatMap(({ line, problem }) =>
  problem ? [{ line, message: problem }] : [],
);
const returned = readImportTable(problemCsv(mixed, listed));
assert.deepEqual(returned.headers, ["Client ID", "Account Name", "Legacy flag", PROBLEM_COLUMN]);
assert.deepEqual(returned.rows[2], ["1", "Same id", "no", "This is the same record as row 2."]);
assert.deepEqual(suggestImportMapping("accounts", returned.headers), [
  "external_id",
  "name",
  null,
  IGNORE_COLUMN,
]);
assert.deepEqual(
  readImportTable(problemCsv(returned, [{ line: 4, message: "Another reason" }])),
  { headers: returned.headers, rows: [["1", "Same id", "no", "Another reason"]] },
);

// Semicolons or tabs between the columns, whatever else is in the cells.
for (const separator of [";", "\t"])
  assert.deepEqual(readImportTable([["Name", "City"], ["Example, Dana", '"One; two"']].map((row) => row.join(separator)).join("\n")), {
    headers: ["Name", "City"], rows: [["Example, Dana", "One; two"]],
  });
assert.deepEqual(readImportTable("Name\nExample; Dana").rows, [["Example; Dana"]]);
// Excel leaves out empty last cells for 16 lines at a time. Any other short row stays short.
const excel = (cut: (line: number) => number, end = "") => {
  const lines = Array.from({ length: 40 }, (_, line) => ["Name", "City", "DBA", "Notes"].map((name) => (line ? "x" : name)).slice(0, cut(line)));
  return readImportTable(lines.map((line) => line.join(",")).join("\n") + end).rows.map((row) => row.length);
};
assert.deepEqual(new Set(excel((line) => (line < 16 ? 4 : line < 32 ? 2 : 3))), new Set([4]));
assert.deepEqual(excel((line) => (line === 20 ? 2 : 4)).filter((length) => length < 4), [2]);
assert.equal(excel((line) => (line > 0 && line < 16 ? 3 : 4)).filter((length) => length < 4).length, 15);
// A blank line counts as one of the 16, and the file can end with some.
assert.deepEqual(new Set(excel((line) => (line === 3 || line === 20 ? 0 : line < 16 ? 4 : line < 32 ? 2 : 3), "\n\n\n")), new Set([4]));
assert.throws(() => readImportTable("\n,,\n"), /has no header row/);
assert.throws(() => readImportTable("Name,City\n\n,\n"), /headers but no data rows/);

// A request holds up to 250 rows and stays under the size the server accepts.
const long = (line: number, size: number) => ({
  line,
  identity: String(line),
  values: { name: "x".repeat(size) },
});
assert.deepEqual(
  importParts(Array.from({ length: 600 }, (_, i) => long(i + 2, 10))).map((part) => part.length),
  [250, 250, 100],
);
assert.deepEqual(
  importParts([long(2, 200_000), long(3, 100_000), long(4, 100_000)]).map((part) => part.length),
  [1, 2],
);
const tooLong = readImportTable(`external_id,name\n1,${"x".repeat(280_000)}\n2,Example\n`);
assert.deepEqual(
  readImportRows("accounts", tooLong, [], "month_first").map((row) => row.problem),
  ["This row is too long to import.", undefined],
);
assert.throws(() => readImportTable("a,b\n"), /no data rows/);
assert.throws(() => readImportTable("a\n" + "1\n".repeat(50_001)), /at most 50,000 rows/);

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
  unread: 0,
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
// A row whose premium can't be read is counted, not guessed.
r = reconcileImportPlan(
  "policies",
  [...rows, { line: 5 }],
  plan(["ready", "ready", "ready", "error"], 2470050),
);
assert.equal(r.premium?.unread, 1);
assert.equal(r.balanced, true);
// Other kinds reconcile row counts only.
r = reconcileImportPlan("contacts", [{ line: 2 }, { line: 3 }], plan(["existing", "ready"], 0));
assert.equal(r.premium, null);
assert.equal(r.balanced, true);

assert.equal(reconcileImportPlan("accounts", [{ line: 2 }], {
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

// Dates that could be read either way are shown in words.
const dates = renderToStaticMarkup(
  createElement(ImportReading, {
    label: "Dates in this file",
    value: "day_first",
    options: { month_first: "Month/day/year", day_first: "Day/month/year" },
    note: describeDate("3/4/2026", "day_first"),
    onChange: () => {},
  }),
);
assert.match(dates, /<option value="day_first" selected="">Day\/month\/year/);
assert.match(dates, /3\/4\/2026 is read as April 3, 2026\./);

// Problems are listed once per reason, the most common first.
const problemList = (leaveOut: boolean | null) =>
  renderToStaticMarkup(
    createElement(ImportProblems, {
      problems: [
        { line: 9, message: "Policy number is blank." },
        ...Array.from({ length: 8 }, (_, i) => ({
          line: 1200 + i,
          message: `This is the same record as row ${100 + i}.`,
        })),
      ],
      download: () => {},
      leaveOut,
      others: 4991,
      onLeaveOut: () => {},
    }),
  ).replace(/<!-- -->/g, "");
const reasons = problemList(false);
assert.match(reasons, /9 rows need attention/);
// One row on its own says which row it repeats.
assert.match(
  renderToStaticMarkup(
    createElement(ImportProblems, {
      problems: [{ line: 4, message: "This is the same record as row 3." }],
      download: () => {},
      leaveOut: false,
      others: 2,
      onLeaveOut: () => {},
    }),
  ),
  /This is the same record as row 3\./,
);
assert.match(
  reasons,
  /<strong>8 rows<\/strong><span>This is the same record as an earlier row\.<small>Row 1,200, 1,201, 1,202, 1,203, 1,204, 1,205 and 2 more/,
);
assert.ok(reasons.indexOf("an earlier row") < reasons.indexOf("Policy number is blank"));
assert.match(reasons, /Leave these rows out and import the other 4,991/);
assert.doesNotMatch(reasons, /checked=""/);
assert.doesNotMatch(problemList(null), /Leave these rows out/);

// The dialog: nothing is sent while reading or mapping, and an import waits for a balanced
// dry run and for a person to leave out the rows it can't use.
const dialog = readFileSync(new URL("../src/features/agency/import-dialog.tsx", import.meta.url), "utf8");
const body = (name: string) => {
  const start = dialog.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return dialog.slice(start, dialog.indexOf("\n  }\n", start));
};
for (const name of ["chooseFile", "chooseColumn", "ignoreUndecided", "invalidate"])
  assert.doesNotMatch(body(name), /request|fetch\(|sender\(/, `${name} sends nothing`);
assert.equal(dialog.match(/sender\(/g)?.length, 2);
assert.match(body("validate"), /checkImport\(/);
assert.match(body("validate"), /if \(!signal\.aborted\)\n\s+setReview\(/);
assert.match(body("apply"), /if \(!check \|\| !canImport \|\| busy\) return;/);
assert.match(
  dialog,
  /const canImport =\s+current &&\s+!!check &&\s+!!reconciliation\?\.balanced &&\s+check\.ready > 0 &&\s+\(!check\.errors \|\| leaveOut\)/,
);
for (const name of ["chooseFile", "chooseColumn", "ignoreUndecided"]) assert.match(body(name), /invalidate\(\)/);
assert.match(body("ignoreUndecided"), /mapping\[index\] \?\? IGNORE_COLUMN/);

console.log("import mapping regression passed.");
