// A book too large to load at once: lists read through indexes, word search, newest
// first, reading by id, and an export of any size. Runs on both storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import express from "express";
import { AmsListSchema } from "@openams/contracts";
import { createAmsRouter } from "../dist/routes.js";
import { planImport, applyImport } from "../dist/import.js";
import { AmsService } from "../dist/service.js";
import { IN_LIMIT, importKey, matchesSearch, searchLookup, searchTokens, versioned } from "../dist/repository.js";
import { backend, openFiles, openRepository } from "./support/backend.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tenant = "fictional-large-agency";
const manager = { userId: "manager-1", tenantId: tenant, role: "manager", name: "Fictional Manager" };
const members = async () => [
  { id: "manager-1", name: "Fictional Manager", email: "manager@example.test", role: "manager", active: true },
];
const at = (n) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();
const record = (kind, id, n, data, archivedAt = null) =>
  versioned({
    id, kind, revision: 1, createdAt: at(n), updatedAt: at(n),
    createdBy: "manager-1", updatedBy: "manager-1", archivedAt, data,
  });
// Imported on one day, whenever each call happened: lists follow the calls.
const note = (id, n, accountId, body, archivedAt) =>
  record("notes", id, 1_000_000, { importOrigin: null, accountId, policyId: null, body, category: "note", occurredAt: at(n) }, archivedAt);
/** Ids that sort nothing like creation order. */
const shuffled = (n) => `n${String((n * 7919) % 10007).padStart(5, "0")}`;
async function seed(repository, records) {
  for (let start = 0; start < records.length; start += 100)
    await repository.transact(tenant, async (tx) => {
      records.slice(start, start + 100).forEach((row) => tx.put(row));
      tx.audit({
        id: randomUUID(), sequence: await tx.nextSequence(), commandId: randomUUID(), action: "create",
        actorId: "manager-1", actorName: "Fictional Manager", at: at(0), accountId: null, records: [], reason: "", details: {},
      });
    });
}
async function pages(repository, kind, options) {
  const rows = [];
  let cursor, calls = 0;
  do {
    const page = await repository.list(tenant, kind, { ...AmsListSchema.parse(options), ...(cursor ? { cursor } : {}) });
    rows.push(...page.items);
    cursor = page.nextCursor;
    calls++;
  } while (cursor);
  return { rows, calls };
}

const total = 1300;
const all = Array.from({ length: total }, (_, n) =>
  note(shuffled(n), n, n % 130 === 0 ? "acct-a" : n % 130 === 1 ? "acct-b" : "acct-z",
    n % 100 === 7 ? `Roofing estimate ${n} for the Café` : `Routine call ${n}`,
    n % 400 === 3 ? at(n) : null));
const live = all.filter((row) => !row.archivedAt);

test("lists by account, newest first, by search and by archive agree with a full read", async () => {
  const repository = openRepository(":memory:");
  try {
    await seed(repository, all);
    const newest = [...live].sort((a, b) => b.data.occurredAt.localeCompare(a.data.occurredAt)).map((r) => r.id);

    const recent = await pages(repository, "notes", { order: "recent", limit: 500 });
    assert.deepEqual(recent.rows.map((r) => r.id), newest);
    const first = await repository.list(tenant, "notes", AmsListSchema.parse({ order: "recent", limit: 5 }));
    assert.deepEqual(first.items.map((r) => r.id), newest.slice(0, 5));
    assert.equal(first.unordered, undefined);

    const wanted = (id) => live.filter((r) => r.data.accountId === id).map((r) => r.id).sort();
    for (const accountIds of [["acct-a"], ["acct-a", "acct-b"]]) {
      const page = await repository.list(tenant, "notes", { ...AmsListSchema.parse({ limit: 100 }), accountIds });
      assert.deepEqual(page.items.map((r) => r.id), accountIds.flatMap(wanted).sort());
      assert.equal(page.nextCursor, null, "one account is one read, however large the agency");
    }
    assert.deepEqual(
      (await repository.list(tenant, "notes", { ...AmsListSchema.parse({ order: "recent" }), accountIds: ["acct-a"] })).items.map((r) => r.id),
      newest.filter((id) => wanted("acct-a").includes(id)),
    );

    const roofing = live.filter((r) => r.data.body.startsWith("Roofing")).map((r) => r.id);
    for (const search of ["roof", "ROOFING estimate", "estimate caf", "café roofing"]) {
      const found = await pages(repository, "notes", { search, order: "recent", limit: 5 });
      assert.deepEqual(found.rows.map((r) => r.id), newest.filter((id) => roofing.includes(id)), search);
    }
    assert.equal((await pages(repository, "notes", { search: "oofing" })).rows.length, 0);
    assert.equal((await pages(repository, "notes", { search: "roofing plumber" })).rows.length, 0);
    assert.equal((await pages(repository, "notes", { search: "···" })).rows.length, 0);

    const archived = await pages(repository, "notes", { includeArchived: "only", order: "recent", limit: 2 });
    assert.deepEqual(archived.rows.map((r) => r.id), all.filter((r) => r.archivedAt).map((r) => r.id).reverse());
    assert.equal((await pages(repository, "notes", { includeArchived: "true", limit: 500 })).rows.length, total);

    const page = await repository.list(tenant, "notes", AmsListSchema.parse({ limit: 5 }));
    await assert.rejects(
      repository.list(tenant, "notes", AmsListSchema.parse({ limit: 5, order: "recent", cursor: page.nextCursor })),
      { code: "invalid_cursor" },
    );
  } finally {
    repository.close();
  }
});

test("an edit, an archive and a restore move a record between lists", async () => {
  const repository = openRepository(":memory:");
  const search = async (text, extra = {}) =>
    (await pages(repository, "notes", { search: text, ...extra })).rows.map((r) => r.id);
  try {
    const first = note("moving", 1, "acct-a", "Hail damage");
    await seed(repository, [first]);
    assert.deepEqual(await search("hail"), ["moving"]);
    const next = { ...first, revision: 2, data: { ...first.data, accountId: "acct-b", body: "Wind damage" } };
    await seed(repository, [versioned(next)]);
    assert.deepEqual(await search("hail"), []);
    assert.deepEqual(await search("wind"), ["moving"]);
    const by = async (id) => (await repository.list(tenant, "notes", { ...AmsListSchema.parse({}), accountIds: [id] })).items.length;
    assert.deepEqual([await by("acct-a"), await by("acct-b")], [0, 1]);
    await seed(repository, [versioned({ ...next, revision: 3, archivedAt: at(5) })]);
    assert.deepEqual(await search("wind"), []);
    assert.deepEqual(await search("wind", { includeArchived: "only" }), ["moving"]);
    await seed(repository, [versioned({ ...next, revision: 4 })]);
    assert.deepEqual(await search("wind"), ["moving"]);
  } finally {
    repository.close();
  }
});

test("an account's change history is found however much happened since", async () => {
  const repository = openRepository(":memory:");
  const entry = (sequence, accountId, accountIds) => ({
    id: randomUUID(), sequence, commandId: randomUUID(), action: "create", actorId: "manager-1", actorName: "Fictional Manager",
    at: at(sequence), accountId, ...(accountIds ? { accountIds } : {}), records: [], reason: "", details: {},
  });
  try {
    await repository.transact(tenant, async (tx) => {
      for (let n = 1; n <= 4; n++) tx.audit(entry(n, n === 3 ? "acct-b" : "acct-a", n === 3 ? ["acct-b", "acct-a"] : undefined));
    });
    for (let start = 5; start < 805; start += 200)
      await repository.transact(tenant, async (tx) => {
        for (let n = start; n < start + 200; n++) tx.audit(entry(n, "acct-z"));
      });
    const page = await repository.history(tenant, "acct-a", undefined, 3);
    assert.deepEqual(page.items.map((a) => a.sequence), [4, 3, 2]);
    const rest = await repository.history(tenant, "acct-a", Number(page.nextCursor), 3);
    assert.deepEqual(rest.items.map((a) => a.sequence), [1]);
    assert.equal(rest.nextCursor, null);
    assert.deepEqual((await repository.history(tenant, ["acct-b", "acct-c"])).items.map((a) => a.sequence), [3]);
  } finally {
    repository.close();
  }
});

test("status lists agree with a full read", async () => {
  const repository = openRepository(":memory:");
  try {
    const reminder = (id, n, status) =>
      record("reminders", id, n, {
        accountId: null, taskId: "task-1", generation: 1, type: "due", ownerId: n % 2 ? "manager-1" : "other-1",
        dueDate: "2026-11-05", title: "Fictional reminder", status, queueKey: null, deliveredAt: null, dismissedAt: null, dismissedBy: null, detail: "",
      });
    await seed(repository, Array.from({ length: 60 }, (_, n) => reminder(`r${59 - n}`, n, n % 20 < 2 ? "ready" : "dismissed")));
    const ready = await pages(repository, "reminders", { status: "ready", order: "recent" });
    assert.deepEqual(ready.rows.map((r) => r.id), ["r18", "r19", "r38", "r39", "r58", "r59"]);
    const mine = await pages(repository, "reminders", { status: "ready", ownerId: "manager-1" });
    assert.deepEqual(mine.rows.map((r) => r.id), ["r18", "r38", "r58"]);
  } finally {
    repository.close();
  }
});

test("search words", () => {
  const row = note("n", 1, "acct-a", "Re: POL-88213 — certificate for J. O'Brien, naïveté");
  for (const text of ["pol 882", "certif", "CERTIFICATE", "o'brien", "j", "naïv"]) assert.ok(matchesSearch(row, text), text);
  for (const text of ["ertificate", "88", "", "-"]) assert.ok(!matchesSearch(row, text), text);
  assert.deepEqual(searchLookup("a certificateholder"), ["certific"]);
  assert.deepEqual(searchLookup("—"), []);
});

test("search index covers every split of an identifier within the file query budget", () => {
  // Each bit inserts a word boundary. The last word may be longer than the search.
  for (const search of ["A1B2C345", "987654321", "F20260123456"]) {
    const lookup = searchLookup(search);
    assert.ok(lookup.length * 2 <= IN_LIMIT, search);
    for (let mask = 0; mask < 2 ** (search.length - 1); mask++) {
      const written = [...search].map((c, i) => c + ((mask >> i) & 1 ? "-" : "")).join("") + "X";
      const row = note("n", 1, "acct-a", written);
      assert.ok(matchesSearch(row, search), written);
      assert.ok(searchTokens(row).some((token) => lookup.includes(token)), written);
    }
  }
  for (const search of ["F".repeat(160) + "-123456", "A1".repeat(100), "+1 (614) 555-0164"]) {
    const lookup = searchLookup(search);
    assert.ok(lookup.length * 2 <= IN_LIMIT, search);
    const row = note("n", 1, "acct-a", search.replaceAll("-", ""));
    assert.ok(matchesSearch(row, search), search);
    assert.ok(searchTokens(row).some((token) => lookup.includes(token)), search);
  }
});

test("a phone or policy number is found however it was typed or saved", async () => {
  const written = {
    phone: "Call 614-555-0164 about the roof",
    fax: "Fax (614) 555 0164",
    pasted: "Text from 6145550164",
    abroad: "Text from +16145550164",
    half: "Text from 614-5550164",
    apart: "614 claims, 555 calls and 0164 notes",
    policy: "BOP-0012345 renews",
    term: "BOP0012345-26 renews",
    spaced: "Policy BOP 0012345 26",
    general: "DEMO-GL-1042 is quoted",
    joined: "DEMOGL1042 is quoted",
    partly: "DEMO-GL1042 is quoted",
    tax: "Tax ID 12-3456789",
    dash: "Policy 7700-1234 renews",
    long: "Policy FIX-258-123456-70 renews",
    pieces: "Policy 5-123-456-01 renews",
    pairs: "Policy FIX 012 34 56 renews",
    ends: "Policy 60123-45-67 renews",
    year: "Policy FIX-2026-00123 renews",
    extended: "Policy DEMO-24680135791234567",
    shortGroups: "Policy 82-34-56-78",
    mixedGroups: "Policy 8234-56-78-9",
    amount: "Paid $25.00, renews 11/2026",
    day: "Renews 11/2/2026",
    mail: "Write to fictional.assistant.to.dana2@example.test",
  };
  const rows = Object.entries(written).map(([id, body], n) => note(id, n, "acct-a", body));
  const phones = ["phone", "fax", "pasted", "abroad", "half"];
  const found = {
    "614-555-0164": phones, "6145550164": phones, "(614) 555-0164": phones, "+1 614.555.0164": phones, "text 614 555 0164": ["pasted", "abroad", "half"],
    "5550164": ["phone", "fax", "half"],
    "BOP-0012345": ["policy", "term", "spaced"], BOP0012345: ["policy", "term", "spaced"], bop001: ["policy", "term", "spaced"],
    "BOP-0012345-26": ["term", "spaced"],
    "DEMO-GL-1042": ["general", "joined", "partly"], DEMOGL1042: ["general", "joined", "partly"], "demogl-1042 quoted": ["general", "joined", "partly"],
    "fictional.assistant.to.dana2@example.test": ["mail"],
    // Typed without its dashes, a number is found wherever they are in the text.
    "12-3456789": ["tax"], "123456789": ["tax"],
    "77001234": ["dash"], "7700-1234": ["dash"], "7700123": ["dash"],
    FIX25812345670: ["long"], "FIX-258-123456-70": ["long"], "25812345670": ["long"],
    "512345601": ["pieces"], "5-123-456-01": ["pieces"],
    FIX0123456: ["pairs"], "FIX 0123456": ["pairs"], "0123456": ["pairs"],
    "601234567": ["ends"], FIX202600123: ["year"], fix2026001: ["year"],
    DEMO24680135791234567: ["extended"], "DEMO-24680135791234567": ["extended"],
    "82345678": ["shortGroups", "mixedGroups"], "823456789": ["mixedGroups"],
    "2581234567": [], // ten digits are a phone number
    "2500": [], "1/1/2026": [], "1/12/2026": [], "11/2/2026": ["day"], "614-555-0199": [], "BOP-0012346": [],
  };
  const repository = openRepository(":memory:");
  try {
    await seed(repository, rows);
    for (const [search, ids] of Object.entries(found)) {
      const matching = rows.filter((row) => matchesSearch(row, search));
      assert.deepEqual(matching.map((row) => row.id), ids, search);
      // The hosted database only reads records that have one of these entries in its index.
      const lookup = searchLookup(search);
      for (const row of matching)
        assert.ok(searchTokens(row).some((entry) => lookup.includes(entry)), `${search}, looked up for ${row.id}`);
      const listed = await pages(repository, "notes", { search, order: "recent", limit: 2 });
      assert.deepEqual(listed.rows.map((row) => row.id).reverse(), ids, `${search}, listed`);
    }
  } finally {
    repository.close();
  }
});

async function api(repository, files) {
  const app = express();
  app.use(express.json());
  app.use(createAmsRouter({
    authenticate: (_q, _s, next) => next(),
    actor: (request) => ({ ...manager, role: request.headers["x-role"] || "manager" }),
    enabled: () => true, members, repository: () => repository, files: () => files, workspaceName: async () => "Fictional Agency",
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/ams`, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

test("records are read by id, and the export has no size limit", async () => {
  const repository = openRepository(":memory:");
  const dir = await mkdtemp(join(tmpdir(), "openams-large-"));
  await seed(repository, all);
  const server = await api(repository, openFiles(dir));
  try {
    const [a, b] = live;
    const gone = all.find((r) => r.archivedAt);
    const read = await fetch(`${server.url}/records/notes?ids=${[a.id, b.id, gone.id, "missing", a.id].join(",")}`).then((r) => r.json());
    assert.deepEqual(read.items.map((r) => r.id), [a.id, b.id]);
    assert.equal((await fetch(`${server.url}/records/notes?ids=${Array(101).fill("a").join(",")}`)).status, 400);

    const response = await fetch(`${server.url}/export`);
    assert.match(response.headers.get("content-disposition"), /agency-records\.json/);
    const file = await response.json();
    assert.equal(file.schemaVersion, 1);
    assert.equal(file.workspaceId, tenant);
    assert.ok(file.startedAt <= file.finishedAt);
    assert.deepEqual(new Set(file.records.map((r) => r.id)), new Set(all.map((r) => r.id)));
    assert.equal(file.records.length, total);
    assert.equal((await fetch(`${server.url}/export`, { headers: { "x-role": "viewer" } })).status, 403);

    // A failure part-way ends the download as a failure, and frees the next export.
    const list = repository.list.bind(repository);
    repository.list = async (t, kind, options) => {
      if (kind === "notes" && options.cursor) throw new Error("fixture failure");
      return list(t, kind, options);
    };
    await assert.rejects(fetch(`${server.url}/export`).then((r) => r.text()));
    repository.list = async () => { throw new Error("fixture failure"); };
    assert.equal((await fetch(`${server.url}/export`)).status, 500);
    repository.list = list;
    assert.equal((await (await fetch(`${server.url}/export`)).json()).records.length, total);
  } finally {
    await server.close();
    repository.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("an import finds earlier rows by their key, without reading the whole history", async () => {
  const repository = openRepository(":memory:");
  try {
    const source = "Fictional Legacy";
    const account = { source, kind: "accounts", rows: [{ name: "Fictional Bakery", externalId: "A-1" }, { name: "Fictional Garage", externalId: "A-2" }] };
    const save = async (input) => {
      const plan = await planImport(manager, input, repository);
      return applyImport(manager, input, repository, new AmsService({ repository, members }), plan.fingerprint);
    };
    await save(account);
    const rows = (accountExternalId) => [{ accountExternalId, externalId: "N-1", body: "Fictional history", occurredAt: at(1) }];
    await save({ source, kind: "notes", rows: rows("A-1") });
    const list = repository.list.bind(repository);
    const kinds = new Set();
    repository.list = (t, kind, options) => (kinds.add(kind), list(t, kind, options));
    const again = await planImport(manager, { source: source.toUpperCase(), kind: "notes", rows: rows("A-1") }, repository);
    assert.deepEqual([again.existing, again.ready, again.errors], [1, 0, 0]);
    assert.ok(!kinds.has("notes"));
    const moved = await planImport(manager, { source, kind: "notes", rows: rows("A-2") }, repository);
    assert.match(moved.rows[0].message, /another account/);
    assert.notEqual(importKey("notes", { source, externalId: "N-1" }), importKey("tasks", { source, externalId: "N-1" }));
  } finally {
    repository.close();
  }
});

test("an agency stored before the indexes stays complete, then speeds up once indexed", { skip: backend !== "firebase" }, async () => {
  const repository = openRepository(":memory:");
  const { firebaseServices } = await import("./support/backend.mjs");
  const { firestore } = await firebaseServices();
  const { FieldValue } = await import("firebase-admin/firestore");
  const some = all.slice(0, 250);
  await seed(repository, some);
  // Put the agency back to how an earlier version stored it.
  const home = firestore.collection(repository.root).doc(tenant);
  const stored = await home.collection("kinds").doc("notes").collection("records").get();
  const batch = firestore.batch();
  for (const doc of stored.docs)
    batch.update(doc.ref, { accountId: FieldValue.delete(), recentAt: FieldValue.delete(), status: FieldValue.delete(), words: FieldValue.delete() });
  batch.delete(home.collection("meta").doc("record-index"));
  await batch.commit();
  const check = async (unordered) => {
    const byAccount = await repository.list(tenant, "notes", { ...AmsListSchema.parse({}), accountIds: ["acct-a"] });
    assert.equal(byAccount.items.length, 2);
    assert.equal((await pages(repository, "notes", { search: "roofing", limit: 1 })).rows.length, 3);
    const recent = await repository.list(tenant, "notes", AmsListSchema.parse({ order: "recent" }));
    assert.equal(recent.unordered, unordered);
    assert.equal((await pages(repository, "notes", { includeArchived: "only" })).rows.length, 1);
  };
  await check(true);
  // A later change must not claim the older records are indexed.
  await seed(repository, [note("later", 5000, "acct-z", "Later")]);
  await check(true);
  const history = async () => (await repository.history(tenant, "acct-a")).items.length;
  const before = await history();
  assert.equal(await repository.reindex(tenant), 251 + 4);
  assert.equal(await history(), before);
  await check(undefined);
  // Index definitions not deployed yet: the same answers, by scanning.
  for (const name of ["listPage", "historyPage"]) {
    const read = repository[name].bind(repository);
    repository[name] = async (...args) => {
      if (args.at(-1)) throw Object.assign(new Error("The query requires an index."), { code: 9 });
      return read(...args);
    };
  }
  await check(true);
  assert.equal(await history(), before);
});
