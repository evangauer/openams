// End-to-end local rehearsal of a first load. A fictional book of 1,200 clients and 5,000
// terms, written the way older systems write it, goes from two whole CSV files to terms in
// force through the HTTP API and the code the import screen runs. Rows that can't be used
// are left out, answers are lost and the import is stopped on the way. A second, ordinary
// list has no IDs at all, and its policies only name their client. Temporary SQLite only,
// independent of any configured agency or provider.
import express from "express";
import { once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AmsListSchema } from "@openams/contracts";
import { createAmsRouter } from "../apps/api/dist/routes.js";
import { SqliteAmsRepository } from "../apps/api/dist/sqlite-repository.js";
import { LocalAmsFiles } from "../apps/api/dist/files.js";
import { sourceClients } from "../apps/web/src/features/agency/import-clients.ts";
import {
  checkImport,
  importTotals,
  runImport,
} from "../apps/web/src/features/agency/import-load.ts";
import {
  checkImportMapping,
  readImportTable,
  reconcileImportPlan,
  suggestImportMapping,
} from "../apps/web/src/features/agency/import-mapping.ts";
import {
  problemCsv,
  readImportRows,
  slashedDates,
} from "../apps/web/src/features/agency/import-rows.ts";
import {
  ACCEPT_SET,
  acceptCommand,
  acceptableDrafts,
  reconcileMigration,
} from "../apps/web/src/features/agency/migration-model.ts";
import { AgencyRequestError } from "../apps/web/src/features/agency/model.ts";

const tenant = "agency-a";
const manager = {
  id: "manager",
  role: "manager",
  name: "Fictional manager",
  active: true,
  email: "manager@example.test",
};
const source = "Fictional legacy system";
const ACCOUNTS = 1200,
  TERMS = 5000;
const dollars = (n) =>
  `"$${n.toLocaleString("en-US", { minimumFractionDigits: 2 })}"`;

/** A new agency behind the HTTP API, and what the import screen uses to reach it. */
async function openAgency(t) {
  const dir = await mkdtemp(join(tmpdir(), "openams-first-load-"));
  const repo = new SqliteAmsRepository(join(dir, "agency.sqlite"));
  const app = express();
  app.use(express.json({ limit: "300kb" }));
  app.use(
    createAmsRouter({
      authenticate: (_req, _res, next) => next(),
      actor: () => ({
        tenantId: tenant,
        userId: manager.id,
        role: manager.role,
        name: manager.name,
      }),
      enabled: async () => true,
      repository: () => repo,
      files: new LocalAmsFiles(join(dir, "files")),
      members: async () => [manager],
      workspaceName: async () => "Fixture agency",
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    repo.close();
    await rm(dir, { recursive: true, force: true });
  });
  const waits = [];
  const sent = [];
  /** What goes wrong with the next requests to a path: "busy", or "lost" after saving. */
  const faults = { "import/validate": [], "import/apply": [] };
  const post = async (path, body) => {
    sent.push(path);
    const fault = faults[path]?.shift();
    if (fault === "busy") throw new AgencyRequestError(429, "rate_limited", "Busy");
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/ams/${path}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    const value = await response.json();
    if (fault === "lost") throw new TypeError("Failed to fetch");
    if (!response.ok)
      throw new AgencyRequestError(response.status, value.error, value.message);
    return value;
  };
  const seen = [];
  const sender = {
    post,
    progress: (done) => seen.push(done),
    wait: async (ms) => void waits.push(ms),
  };
  const all = async (kind) => {
    const items = [];
    let cursor;
    do {
      const page = await repo.list(
        tenant,
        kind,
        AmsListSchema.parse({ limit: 500, ...(cursor && { cursor }) }),
      );
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  };
  return { repo, post, sender, faults, waits, seen, all, sent: () => sent.splice(0) };
}
function read(kind, text, answers) {
  const table = readImportTable(text);
  const mapping = suggestImportMapping(kind, table.headers, table.rows);
  assert.equal(checkImportMapping(kind, table, mapping).ready, true);
  const dates = slashedDates(kind, table, mapping);
  const order = dates?.order ?? "month_first";
  const rows = readImportRows(kind, table, mapping, order, false, answers);
  return { table, dates, rows };
}

test("a 5,000-term fictional book goes from two files to terms in force", async (t) => {
  const { repo, post, sender, faults, waits, seen, all, sent } = await openAgency(t);
  const started = Date.now();

  // Clients first. Every one is new.
  const clients = read(
    "accounts",
    [
      "Client ID,Client Name,Status,Zip Code",
      ...Array.from(
        { length: ACCOUNTS },
        (_, i) => `C-${i},Fictional client ${i},Active,43215`,
      ),
    ].join("\r\n"),
  );
  assert.equal(clients.dates, null);
  let check = await checkImport("accounts", source, clients.rows, sender);
  assert.deepEqual([check.ready, check.errors, check.parts.length], [ACCOUNTS, 0, 5]);
  assert.equal((await repo.history(tenant)).items.length, 0);
  let outcomes = new Map();
  await runImport(check, outcomes, sender, () => false);
  assert.equal(importTotals(check, outcomes).created, ACCOUNTS);
  assert.equal(seen.at(-1), ACCOUNTS);

  // The policy list has seven rows nobody could import as they stand.
  const lines = Array.from({ length: TERMS }, (_, i) => {
    const month = (i % 12) + 1;
    return [
      `C-${i % ACCOUNTS}`,
      `FX-${String(i).padStart(5, "0")}`,
      ["General liability", "Business auto", "Commercial property"][i % 3],
      i % 2 ? "Evergreen Fixture" : "Juniper Sample Mutual",
      `${month}/14/2026`,
      `${month}/14/2027 0:00`,
      i % 10 ? "Direct Bill" : "Agency",
      dollars(1000 + i),
      "12.0000%",
    ];
  });
  const spoil = (row, column, value) => (lines[row][column] = value);
  spoil(10, 0, "C-UNKNOWN");
  spoil(700, 4, "2/30/2026");
  spoil(1500, 7, "");
  spoil(1501, 7, "call office");
  lines[2600] = [...lines[2599]];
  lines[3300].push("one too many");
  spoil(4999, 1, "");
  const text = [
    "Client ID,Policy #,LOB,Insurer,Eff Date,Exp Date,Bill Type,Written Premium,Commission %",
    ...lines.map((cells) => cells.join(",")),
  ].join("\r\n");
  const policies = read("policies", text);
  assert.deepEqual(policies.dates, { order: "month_first", example: "1/14/2026" });
  assert.deepEqual(
    policies.rows.flatMap(({ line, problem }) => (problem ? [[line, problem]] : [])),
    [
      [702, "Effective date is not a real date."],
      [1502, "Premium is required. Enter 0 only for a zero-premium term."],
      [
        1503,
        "Premium must be a plain number with at most two decimal places, without currency symbols.",
      ],
      [2602, "This is the same record as row 2601."],
      [3302, "This row has 10 columns and the header has 9."],
      [5001, "Policy number is blank."],
    ],
  );
  faults["import/validate"].push(null, "busy", "lost");
  check = await checkImport("policies", source, policies.rows, sender);
  assert.deepEqual(waits.splice(0), [10_000, 3_000]);
  assert.deepEqual([check.ready, check.existing, check.errors], [TERMS - 7, 0, 7]);
  assert.match(check.rows[10].message, /Import the active account/);
  assert.equal(check.rows.length, TERMS);
  assert.equal(reconcileImportPlan("policies", policies.rows, check).balanced, true);
  assert.equal((await all("policies")).length, 0);

  // The first answer is lost after the server saved the rows, then a person stops.
  faults["import/apply"].push("lost", null, "busy");
  outcomes = new Map();
  let stop = false;
  const stopping = {
    ...sender,
    progress: (done) => {
      sender.progress(done);
      stop = done > 1000;
    },
  };
  await runImport(check, outcomes, stopping, () => stop);
  let totals = importTotals(check, outcomes);
  assert.equal(totals.complete, false);
  // The lost response cannot prove who created those rows. A retry confirms
  // only that they exist. Never claim another writer’s work as ours.
  const recovered = check.parts[0].rows.filter(({ line }) =>
    check.rows.some((row) => row.line === line && row.status === "ready"),
  ).length;
  assert.equal(totals.existing, recovered);
  assert.ok(totals.created + recovered > 1000 && totals.created + recovered < 1500);
  assert.equal((await all("policies")).length, totals.created + recovered);
  // It carries on from there without sending saved parts again.
  sent();
  await runImport(check, outcomes, sender, () => false);
  totals = importTotals(check, outcomes);
  assert.deepEqual(totals, {
    created: TERMS - 7 - recovered,
    existing: recovered,
    errors: 0,
    leftOut: 7,
    total: TERMS - 7,
    complete: true,
  });
  assert.ok(sent().filter((path) => path === "import/apply").length <= 16);
  const saved = await all("policies");
  assert.equal(saved.length, TERMS - 7);
  const sample = saved.find((policy) => policy.data.number === "FX-04998");
  const { effectiveDate, expirationDate, billing, premiumCents, commissionBps } =
    sample.data;
  assert.deepEqual(
    { effectiveDate, expirationDate, billing, premiumCents, commissionBps },
    {
      effectiveDate: "2026-07-14",
      expirationDate: "2027-07-14",
      billing: "direct",
      premiumCents: 599800,
      commissionBps: 1200,
    },
  );
  // Its history names the row in the file it came from.
  const [entry] = (await repo.history(tenant, sample.data.accountId, undefined, 1)).items;
  assert.match(entry.reason, /CSV row \d+; batch/);
  assert.ok((await repo.recordHistory(tenant, "policies", sample.id))[0].reason.includes("CSV row 5000;"));

  // The rows left out come back as a file to correct. Three need only their premium,
  // date and number.
  const problems = check.rows.filter((row) => row.status === "error");
  const fixed = readImportTable(problemCsv(policies.table, problems));
  assert.equal(fixed.headers.at(-1), "OpenAMS problem");
  assert.equal(fixed.rows.length, 7);
  fixed.rows[1][4] = "2/28/2026";
  fixed.rows[2][7] = "$2,500.00";
  fixed.rows[6][1] = "FX-04999";
  const again = readImportRows(
    "policies",
    fixed,
    suggestImportMapping("policies", fixed.headers),
    "month_first",
  );
  check = await checkImport("policies", source, again, sender);
  // The repeated row is now on its own, and is the term already saved.
  assert.deepEqual([check.ready, check.existing, check.errors], [3, 1, 3]);
  outcomes = new Map();
  await runImport(check, outcomes, sender, () => false);
  assert.equal(importTotals(check, outcomes).created, 3);

  // The whole list again adds nothing.
  check = await checkImport("policies", source, policies.rows, sender);
  assert.equal(check.ready, 0);
  assert.equal(check.existing, TERMS - 7);
  const loaded = Date.now() - started;

  // The terms that agree with the file are accepted together.
  const compared = policies.rows.filter((row) => row.values && !row.repeats);
  const report = reconcileMigration(
    { accounts: await all("accounts"), policies: await all("policies") },
    { actor: { tenantId: tenant, userId: "manager", role: "manager" }, members: [manager] },
    source,
    [
      {
        kind: "policies",
        name: "policies.csv",
        rows: compared.map((row) => row.values),
        lines: compared.map((row) => row.line),
      },
    ],
    "batch",
  );
  const missing = report.rows.filter((row) => row.outcome === "Missing");
  assert.deepEqual(missing.map((row) => row.line), [12]);
  const drafts = acceptableDrafts(report.rows);
  assert.equal(drafts.length, TERMS - 7);
  const accepting = Date.now();
  for (let at = 0; at < drafts.length; at += ACCEPT_SET)
    await post(
      "commands",
      acceptCommand(
        drafts.slice(at, at + ACCEPT_SET),
        "Compared counts and premium with the fictional source totals",
        randomUUID(),
      ),
    );
  const terms = await all("policies");
  assert.equal(terms.filter((p) => p.data.status === "active").length, TERMS - 7);
  t.diagnostic(
    `${ACCOUNTS} clients and ${TERMS} terms loaded in ${loaded} ms and accepted in ${Date.now() - accepting} ms on SQLite`,
  );
});

test("an ordinary client list and its policies come in without IDs, once", async (t) => {
  const { sender, all } = await openAgency(t);
  const from = "clients 2026";
  const book = async () => ({ accounts: await all("accounts"), policies: await all("policies") });
  const load = async (kind, lines, answers) => {
    const clients = sourceClients(await book(), from);
    const { rows } = read(kind, lines.join("\r\n"), { ...answers, clients });
    const check = await checkImport(kind, from, rows, sender);
    const outcomes = new Map();
    await runImport(check, outcomes, sender, () => false);
    const { created, existing, errors } = importTotals(check, outcomes);
    assert.equal(errors, 0);
    return { created, existing, leftOut: check.rows.filter((row) => row.status === "error") };
  };
  const list = [
    "Name,Phone,City,State,ZIP,Type",
    "Fixture Bakery,555-0101,Boston,MA,02139,Commercial",
    "Zoë Example,555-0102,Columbus,OH,43215,Personal",
    "Sam Example,555-0103,Columbus,OH,43215,Personal",
    "Sam Example,555-0104,Dublin,OH,43017,Personal",
  ];
  assert.deepEqual(await load("accounts", list, { status: "active" }), { created: 4, existing: 0, leftOut: [] });
  const saved = await all("accounts");
  assert.deepEqual(
    saved.map(({ data }) => [data.name, data.type, data.status]).sort(),
    [
      ["Fixture Bakery", "business", "active"],
      ["Sam Example", "person", "active"],
      ["Sam Example", "person", "active"],
      ["Zoë Example", "person", "active"],
    ],
  );
  // Saved again from a spreadsheet, with one more client in it: only that one is new.
  const later = [...list, "New Example,555-0105,Columbus,OH,43215,Commercial"].map((line) =>
    line.replace(",02139,", ",2139,").toUpperCase(),
  );
  assert.deepEqual(await load("accounts", later, { status: "prospect" }), { created: 1, existing: 4, leftOut: [] });
  // The same list with the old system's IDs, once somebody finds them.
  const numbered = list.map((line, index) => `${index ? index : "Client ID"},${line}`);
  const conflicts = await load("accounts", numbered, { status: "active" });
  assert.deepEqual([conflicts.created, conflicts.existing, conflicts.leftOut.length], [0, 0, 4]);
  for (const row of conflicts.leftOut) assert.match(row.message, /another ID/);
  assert.equal((await all("accounts")).length, 5);

  const policies = [
    "Insured,Policy #,LOB,Carrier,Effective,Expiration,Premium",
    'Fixture Bakery,FX-1,Property,Fixture Mutual,3/1/2026,3/1/2027,"$1,250.00"',
    "ZOE EXAMPLE,FX-2,Personal auto,Fixture Mutual,3/14/2026,3/14/2027,900",
    "Sam Example,FX-3,Personal auto,Fixture Mutual,3/14/2026,3/14/2027,800",
    "Nobody Example,FX-4,Personal auto,Fixture Mutual,3/14/2026,3/14/2027,700",
  ];
  const first = await load("policies", policies);
  assert.equal(first.created, 2);
  assert.deepEqual(first.leftOut.map((row) => [row.line, row.message.split(".")[0]]), [
    [4, "More than one client has this name"],
    [5, "No client from this source has this name"],
  ]);
  const { accounts, policies: terms } = await book();
  const owner = new Map(accounts.map((account) => [account.id, account.data.name]));
  assert.deepEqual(
    terms.map(({ data }) => [data.number, owner.get(data.accountId), data.premiumCents]).sort(),
    [["FX-1", "Fixture Bakery", 125000], ["FX-2", "Zoë Example", 90000]],
  );
  assert.equal((await load("policies", policies)).created, 0);

  // The original name-only match has to survive the round trip to acceptance.
  const { rows } = read("policies", policies.slice(0, 3).join("\n"), { clients: sourceClients(await book(), from) });
  const report = reconcileMigration(await book(), { actor: manager, members: [manager] }, from,
    [{ kind: "policies", name: "policies.csv", rows: rows.map((row) => row.values) }], "batch");
  const drafts = acceptableDrafts(report.rows);
  assert.equal(drafts.length, 2);
  const selection = acceptCommand(drafts, "Checked the original file", randomUUID());
  const other = (await sender.post("commands", {
    id: randomUUID(), kind: "accounts", action: "create",
    data: { name: "Zoë Example", source: from, externalId: "20" },
  })).records[0];
  const held = async () => {
    await assert.rejects(sender.post("commands", selection), (error) => error.code === "import_changed");
    assert.deepEqual((await all("policies")).map((p) => p.data.status), ["draft", "draft"]);
  };
  await held();
  // A join restores a single name, but the reviewed account has changed.
  const target = accounts.find((account) => account.data.name === other.data.name);
  await sender.post("commands", {
    id: randomUUID(), kind: "accounts", action: "account.consolidate",
    recordId: other.id, expectedVersion: other.version, reason: "Duplicate fictional client",
    data: { targetId: target.id, targetVersion: target.version },
  });
  await held();
});

test("an account created by another import after preview is already present", async (t) => {
  const { sender, all } = await openAgency(t);
  const check = () => checkImport("accounts", source,
    read("accounts", `ID,Name,Status,Type\nG-1,Fixture Garden,Active,Business`).rows, sender);
  const first = await check();
  const second = await check();
  const outcomes = new Map();
  await runImport(first, new Map(), sender, () => false);
  await runImport(second, outcomes, sender, () => false);
  assert.equal(outcomes.get(2).status, "existing");
  assert.equal(importTotals(second, outcomes).created, 0);
  assert.equal((await all("accounts")).length, 1);
});

test("an ID collision after preview leaves the row for review without claiming a save", async (t) => {
  const { sender, all } = await openAgency(t);
  const preview = (csv) => checkImport("accounts", source, read("accounts", csv).rows, sender);
  const first = await preview("Name,Status,Type\nFixture Garden,Active,Business");
  const other = await preview("ID,Name,Status,Type\nfixture garden,Fixture Mill,Active,Business");
  assert.equal(first.ready, 1);
  await runImport(other, new Map(), sender, () => false);
  const outcomes = new Map();
  await runImport(first, outcomes, sender, () => false);
  assert.equal(outcomes.get(2).status, "error");
  assert.equal(importTotals(first, outcomes).created, 0);
  assert.deepEqual((await all("accounts")).map(({ data }) => data.name), ["Fixture Mill"]);
});
