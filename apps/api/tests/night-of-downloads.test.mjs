// A fictional night of 120 carrier transactions: what reads and agrees is recorded
// together or by the agency's rules, and everything in doubt is left to a person. Runs on
// both storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { changeHeader, changeLimit, pairedHeader, readChangeFile, splitChangeFile } from "@openams/contracts";
import { AmsService } from "../dist/service.js";
import { media, pathFor } from "../dist/carrier-files.js";
import { versioned } from "../dist/repository.js";
import { downloadRun } from "../dist/carrier-arrivals.js";
import { fileHash } from "../dist/files.js";
import { setup } from "./support/submission-fixture.mjs";
import { download, sampleLayout } from "./support/download.mjs";

const manager = { role: "manager" };
const carrier = "Evergreen Fixture";
const line = "Commercial property";
const [start, end, after] = ["2026-02-01", "2027-02-01", "2028-02-01"];
const range = (count, make) => Array.from({ length: count }, (_, n) => make(n));
const code = (prefix, n) => `${prefix}-${String(n).padStart(3, "0")}`;

async function office(t) {
  const f = await setup(t, {
    carrierInbox: true,
    // Paired senders need an active manager behind their key.
    staff: [{ id: "member-1", role: "manager", active: true, name: "Fixture Manager", email: "staff@example.test" }],
  });
  const call = async (path, body, { status = 200, method = "POST" } = {}) => {
    const response = await fetch(f.url + path, {
      method,
      headers: { ...manager, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value).slice(0, 300));
    return value;
  };
  const read = (path) => call(path, undefined, { method: "GET" });
  const upload = async (bytes, name) => {
    const response = await fetch(f.url + "carrier-files", {
      method: "POST",
      headers: { ...manager, "content-type": "application/octet-stream", "x-file-name": name },
      body: bytes,
    });
    assert.equal(response.status, 200);
    return (await response.json()).sha256;
  };
  const save = async (kind, action, data, record, reason = "Fictional evidence") =>
    (
      await f.post("commands", {
        id: randomUUID(), kind, action, data, reason,
        ...(record && { recordId: record.id, expectedVersion: record.version }),
      }, 200, manager)
    ).records;
  const add = async (number, data = {}) =>
    (await save("policies", "policy.add", {
      accountId: f.account.id, number, line, carrier, effectiveDate: start, expirationDate: end,
      premiumCents: 100_000, commissionBps: 1000, sourceReference: "Policy copy", ...data,
    })).find((r) => r.kind === "policies");
  const list = async (kind) => {
    const items = [];
    let cursor;
    do {
      const page = await f.repository.list("fixture", kind, { limit: 500, cursor, includeArchived: "false" });
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return items;
  };
  const rules = async (downloadRules) => {
    const setup = await f.repository.get("fixture", "workspace", "agency");
    return save("workspace", "workspace.configure", {
      name: "Fictional Agency", timeZone: "UTC", calendarAcknowledged: true, ...(downloadRules && { downloadRules }),
    }, setup && { id: "agency", version: setup.version });
  };
  const onArrival = async () => {
    await call("carrier-files/layout", sampleLayout);
    await call("carrier-files/layout/arrival", { on: true });
  };
  const file = async (name) => (await read("carrier-files")).files.find((row) => row.name === name);
  const batches = async () =>
    (await list("carrierchanges")).sort((a, b) => a.data.name.localeCompare(b.data.name));
  /** Like recordRows on the page, resume only the rows left after a time limit. */
  const recordAll = async (choose = () => true) => {
    const total = { files: 0, recorded: 0, failed: [] };
    for (const batch of await batches()) {
      let rows = batch.data.rows.flatMap((row, index) =>
        row.recordable && row.status === "exception" && choose(row) ? [{ index, note: `Carrier file ${batch.data.name}` }] : []);
      if (!rows.length) continue;
      total.files++;
      let version = batch.version;
      while (rows.length) {
        const result = await call(`carrier-files/${batch.data.sha256}/record`, { version, rows });
        const done = [...result.recorded, ...result.failed.map((r) => r.index)];
        const next = rows.filter(({ index }) => !done.includes(index));
        assert.ok(next.length < rows.length, "Recording must make progress");
        assert.equal(rows.length - next.length, done.length, "Each answer belongs to one pending row");
        assert.equal(result.more, next.length > 0);
        total.recorded += result.recorded.length;
        total.failed.push(...result.failed);
        version = result.batch.version;
        rows = next;
      }
    }
    return total;
  };
  const states = async () => {
    const counts = {};
    for (const { data } of await batches())
      for (const { status } of data.rows) counts[status] = (counts[status] ?? 0) + 1;
    return counts;
  };
  const history = async (record) => (await f.repository.recordHistory("fixture", record.kind, record.id)).at(-1);
  return { ...f, call, read, upload, save, add, list, rules, onArrival, file, batches, recordAll, states, history };
}

/** 120 transactions: 97 agree with the book, 23 need a person. */
async function night(f) {
  const renewed = [], endorsed = [], cancelled = [], restored = [];
  for (const n of range(40, (n) => n)) renewed.push(await f.add(code("REN", n)));
  for (const n of range(45, (n) => n)) endorsed.push(await f.add(code("END", n)));
  for (const n of range(8, (n) => n)) cancelled.push(await f.add(code("CAN", n)));
  for (const n of range(4, (n) => n)) {
    const policy = await f.add(code("RST", n));
    restored.push((await f.save("policies", "policy.cancel", { effectiveDate: "2026-05-01", sourceReference: "C" }, policy))[0]);
  }
  for (const n of range(4, (n) => n)) await f.add(code("GEN", n), { line: "General liability" });
  const items = [
    ...range(40, (n) => ({ type: "REN", number: code("REN", n), date: end, end: after, premium: 104_000, reference: code("R", n) })),
    ...range(45, (n) => ({ type: "END", number: code("END", n), date: "2026-06-01", delta: n % 2 ? 2_500 : -2_500, reference: code("E", n) })),
    ...range(8, (n) => ({ type: "CAN", number: code("CAN", n), date: "2026-06-15", reference: code("C", n) })),
    ...range(4, (n) => ({ type: "RST", number: code("RST", n), date: "2026-05-01", reference: code("S", n) })),
    // Exceptions: no such policy, another line, a type this layout doesn't read, a blank amount.
    ...range(6, (n) => ({ type: "END", number: code("NONE", n), date: "2026-06-01", delta: 100, reference: code("N", n) })),
    ...range(4, (n) => ({ type: "END", number: code("GEN", n), date: "2026-06-01", delta: 100, reference: code("G", n) })),
    ...range(9, (n) => ({ type: "BIL", number: code("END", n), date: "2026-06-01", reference: code("B", n) })),
    ...range(4, (n) => ({ type: "END", number: code("END", n + 10), date: "2026-07-01", reference: code("M", n) })),
  ];
  assert.equal(items.length, 120);
  // Carriers send a night in no particular order.
  return { file: download(items.sort((a, b) => a.reference.slice(-2).localeCompare(b.reference.slice(-2)))), renewed, endorsed, cancelled, restored };
}
const layoutWith = { ...sampleLayout, fields: { ...sampleLayout.fields, kind: { ...sampleLayout.fields.kind, map: { ...sampleLayout.fields.kind.map, RST: "reinstatement" } } } };

test("120 transactions are read and checked on arrival, and 97 that agree are recorded across three batches", { timeout: 300_000 }, async (t) => {
  const f = await office(t);
  const { file, renewed, endorsed, cancelled, restored } = await night(f);
  await f.call("carrier-files/layout", layoutWith);
  await f.call("carrier-files/layout/arrival", { on: true });
  const sha256 = await f.upload(file, "Night-1.al3");
  // A slow store may leave files for the scheduled run. Go on until all are checked.
  const run = scheduled(f);
  while ((await run("fixture", Date.now() + 60_000)).more);
  const received = await f.file("Night-1.al3");
  assert.deepEqual(
    [received.reading.changes, received.reading.unread, received.reading.files.length, received.reading.checked],
    [107, 13, 3, 3],
  );
  // Without a rule nothing changed on a policy.
  assert.deepEqual(await f.states(), { exception: 107 });
  assert.equal((await f.repository.get("fixture", "policies", endorsed[0].id)).version, endorsed[0].version);
  // What can't be read waits for someone to look at the original.
  let open = await f.read("carrier-files/open");
  assert.deepEqual([open.waiting.length, open.unread.map((row) => [row.name, row.unread])], [0, [["Night-1.al3", 13]]]);

  const done = await f.recordAll();
  assert.deepEqual([done.files, done.recorded, done.failed], [3, 97, []]);
  assert.deepEqual(await f.states(), { matched: 97, exception: 10 });
  const now = (record) => f.repository.get("fixture", "policies", record.id);
  assert.deepEqual(
    await Promise.all(endorsed.slice(0, 2).map(async (p) => (await now(p)).data.premiumCents)),
    [97_500, 102_500],
  );
  assert.deepEqual(
    [(await now(cancelled[0])).data.status, (await now(cancelled[0])).data.cancellationDate, (await now(restored[0])).data.status],
    ["cancelled", "2026-06-15", "active"],
  );
  const next = (await f.list("policies")).filter((p) => p.data.previousPolicyId === renewed[0].id);
  assert.deepEqual(
    next.map(({ data, revision }) => [data.status, data.number, data.expirationDate, data.premiumCents, data.sourceReference, revision]),
    [["active", "REN-000", after, 104_000, "R-000", 1]],
  );
  // Each is one ordinary save by the person who recorded it.
  const entry = await f.history(endorsed[0]);
  assert.deepEqual([entry.action, entry.actorId, entry.details.sourceReference], ["policy.endorse", "member-1", "E-000"]);
  assert.match(entry.reason, /^Carrier file Read-/);
  const [first] = await f.batches();
  const marked = first.data.rows.filter((row) => row.recording);
  assert.ok(marked.length);
  assert.ok(marked.every((row) => row.status === "matched" && row.recording.by === "member-1" && !row.recording.rule));

  // Marking the original reviewed closes what couldn't be read.
  await f.call(`carrier-files/${sha256}/review`, {});
  open = await f.read("carrier-files/open");
  assert.deepEqual([open.waiting, open.unread], [[], []]);
  // The same file again adds nothing.
  await f.upload(file, "Night-1-again.al3");
  assert.equal((await f.batches()).length, 3);
});

function scheduled(f) {
  // What the scheduled run does, with the same stores as the server.
  return downloadRun({
    repository: () => f.repository, files: f.files, carrierFiles: { store: f.carrierStore },
    members: async () => [{ id: "member-1", role: "member", active: true, name: "Fixture Producer", email: "staff@example.test" }],
  });
}

test("rules record only the types a manager chose, only where nothing is in doubt, and never name a person", { timeout: 120_000 }, async (t) => {
  const f = await office(t);
  await f.onArrival();
  await f.rules({ endorsement: "record", renewal: "record", cancellation: "record" });
  const [plain, renewing, refund, doubtful, twice] = [
    await f.add("AUTO-1"), await f.add("AUTO-2"), await f.add("AUTO-3"), await f.add("AUTO-4", { line: "General liability" }), await f.add("AUTO-5"),
  ];
  const excessive = await f.add("AUTO-7");
  // It waits for the day it takes effect.
  const starts = "2027-03-01";
  const waits = new Date().toISOString().slice(0, 10) < starts;
  const ended = (await f.save("policies", "policy.cancel", { effectiveDate: "2026-05-01", sourceReference: "C" }, await f.add("AUTO-6")))[0];
  await f.upload(download([
    { type: "END", number: "AUTO-1", date: "2026-06-01", delta: 5_000, reference: "E-1" },
    { type: "REN", number: "AUTO-2", date: end, end: after, premium: 130_000, reference: "R-2" },
    // Dated in the next term, which exists only once the renewal above is recorded.
    { type: "END", number: "AUTO-2", date: starts, delta: 1_000, reference: "E-2" },
    { type: "CAN", number: "AUTO-3", date: "2026-06-15", delta: -20_000, reference: "C-3" },
    { type: "END", number: "AUTO-4", date: "2026-06-01", delta: 5_000, reference: "E-4" },
    // Two changes of one policy in one night.
    { type: "END", number: "AUTO-5", date: "2026-06-01", delta: 5_000, reference: "E-5" },
    { type: "CAN", number: "AUTO-5", date: "2026-06-20", reference: "C-5" },
    { type: "CAN", number: "AUTO-7", date: "2026-06-20", delta: -9_000_000, reference: "C-7" },
  ]), "Night-2.al3");
  const [batch] = await f.batches();
  assert.deepEqual(batch.data.rows.map(({ fact, status, recording }) => [fact.reference, status, recording?.rule ?? false]), [
    ["E-1", "matched", true], ["R-2", "matched", true], ["E-2", waits ? "scheduled" : "matched", true],
    ["C-3", "matched", true], ["E-4", "exception", false],
    ["E-5", "matched", true], ["C-5", "matched", true],
    // More than the term premium can't come back, so a person looks at it.
    ["C-7", "exception", false],
  ]);
  const now = (record) => f.repository.get("fixture", "policies", record.id);
  assert.equal((await now(plain)).data.premiumCents, 105_000);
  assert.deepEqual([(await now(twice)).data.premiumCents, (await now(twice)).data.status], [105_000, "cancelled"]);
  assert.match((await now(twice)).data.cancellationReason, /row 7\. Recorded by the agency's rule for cancellations\.$/);
  assert.deepEqual([(await now(refund)).data.status, (await now(refund)).data.returnPremiumCents], ["cancelled", 20_000]);
  for (const untouched of [excessive, doubtful, ended]) assert.equal((await now(untouched)).version, untouched.version);
  const entry = await f.history(plain);
  assert.deepEqual([entry.actorId, entry.actorName], ["ams_downloads", "Download rules"]);
  // A steep renewal is recorded and still waits for a conversation with the client.
  const [next] = (await f.list("policies")).filter((p) => p.data.previousPolicyId === renewing.id);
  assert.deepEqual([next.data.status, next.data.premiumCents], ["active", waits ? 130_000 : 131_000]);

  // With the rules off again, the next night only waits.
  await f.rules({});
  await f.upload(download([{ type: "END", number: "AUTO-1", date: "2026-07-01", delta: 5_000, reference: "E-9" }]), "Night-3.al3");
  assert.equal((await now(plain)).data.premiumCents, 105_000);
  // Saving the agency's profile without mentioning the rules keeps them.
  await f.rules({ renewal: "record" });
  await f.rules();
  assert.deepEqual((await f.repository.get("fixture", "workspace", "agency")).data.downloadRules, { renewal: "record" });
});

test("one change that can't be recorded never holds up the others, and a repeated request saves nothing twice", { timeout: 120_000 }, async (t) => {
  const f = await office(t);
  await f.onArrival();
  const [one, two, three] = [await f.add("MAN-1"), await f.add("MAN-2"), await f.add("MAN-3")];
  const sha = await f.upload(download([
    { type: "END", number: "MAN-1", date: "2026-06-01", delta: 100, reference: "E-1" },
    { type: "END", number: "MAN-2", date: "2026-06-01", delta: 200, reference: "E-2" },
    { type: "END", number: "MAN-1", date: "2026-06-05", delta: 300, reference: "E-3" },
    { type: "END", number: "MAN-3", date: "2026-06-05", delta: 400, reference: "E-4" },
    { type: "END", number: "MAN-0", date: "2026-06-05", delta: 500, reference: "E-5" },
  ]), "Night-4.al3");
  const [batch] = await f.batches();
  // Someone enters the second change by hand, and corrects the fourth policy, meanwhile.
  await f.save("policies", "policy.endorse", { effectiveDate: "2026-06-01", sourceReference: "E-2", premiumDeltaCents: 200 }, two);
  await f.save("policies", "policy.correct", { feeCents: 1_000 }, three);
  const request = { version: batch.version, rows: [0, 1, 2, 3, 4].map((index) => ({ index, note: `Row ${index + 1}` })) };
  const path = `carrier-files/${batch.data.sha256}/record`;
  const result = await f.call(path, request);
  assert.deepEqual(result.recorded, [0, 1, 2, 3]);
  assert.deepEqual(result.failed, [{ index: 4, message: "No policy with this number." }]);
  assert.deepEqual(result.batch.data.rows.map((row) => row.status), ["matched", "matched", "matched", "matched", "exception"]);
  // Only what was recorded from the file says so.
  assert.deepEqual(result.batch.data.rows.map((row) => Boolean(row.recording)), [true, false, true, true, false]);
  const now = async (record) => (await f.repository.get("fixture", "policies", record.id)).data.premiumCents;
  assert.deepEqual([await now(one), await now(two), await now(three)], [100_400, 100_200, 100_400]);
  const refused = await f.call(path, request, { status: 409 });
  assert.equal(refused.error, "stale_record");
  assert.deepEqual([await now(one), await now(two)], [100_400, 100_200]);

  // The same request again, when only its answer was lost, finds the changes recorded.
  const repeated = await f.call(path, { ...request, rows: request.rows.slice(0, 4) });
  assert.deepEqual([repeated.recorded, repeated.failed, repeated.batch.version], [[0, 1, 2, 3], [], result.batch.version]);
  assert.deepEqual(
    repeated.records.filter((r) => r.kind === "policies").map((r) => r.data.premiumCents).sort(),
    [100_200, 100_400, 100_400],
  );
  assert.deepEqual([await now(one), await now(two)], [100_400, 100_200]);
  // Later work on a policy is no new question about the file it was recorded from.
  const latest = await f.repository.get("fixture", "policies", three.id);
  await f.save("policies", "policy.endorse", { effectiveDate: "2026-06-05", sourceReference: "HAND", premiumDeltaCents: 1 }, latest);
  const [checked] = await f.save("carrierchanges", "carrier.reconcile", { sha256: batch.data.sha256 }, result.batch);
  assert.deepEqual(checked.data.rows.map((row) => row.status), ["matched", "matched", "matched", "matched", "exception"]);

  await f.call(path, { ...request, version: checked.version, rows: [{ index: 9, note: "x" }] }, { status: 400 });
  await f.call(path, { ...request, rows: [] }, { status: 400 });
  await f.call(path, { ...request, rows: [request.rows[0], request.rows[0]] }, { status: 400 });
  assert.equal((await fetch(f.url + path, { method: "POST", headers: { role: "member", "content-type": "application/json" }, body: JSON.stringify(request) })).status, 403);
  assert.equal((await fetch(f.url + `carrier-files/${sha}/record`, { method: "POST", headers: { ...manager, "content-type": "application/json" }, body: JSON.stringify(request) })).status, 404);
});

test("changes to one policy are recorded in the order they take effect, however the file lists them", { timeout: 120_000 }, async (t) => {
  const f = await office(t);
  await f.onArrival();
  const [renewing, ending] = [await f.add("ORD-1"), await f.add("ORD-2")];
  await f.upload(download([
    { type: "REN", number: "ORD-1", date: end, end: after, premium: 120_000, reference: "R-1" },
    { type: "CAN", number: "ORD-2", date: "2026-09-30", reference: "C-2" },
    { type: "END", number: "ORD-1", date: "2026-06-15", delta: 10_000, reference: "E-1" },
    { type: "END", number: "ORD-2", date: "2026-06-15", delta: 5_000, reference: "E-2" },
  ]), "Night-5.al3");
  const done = await f.recordAll();
  // A cancelled policy takes no endorsement, so that one had to come first.
  assert.deepEqual([done.recorded, done.failed], [4, []]);
  const now = (record) => f.repository.get("fixture", "policies", record.id);
  assert.deepEqual(
    [(await now(ending)).data.status, (await now(ending)).data.cancellationDate, (await now(ending)).data.premiumCents],
    ["cancelled", "2026-09-30", 105_000],
  );
  // The renewal is compared with the premium the policy ends with.
  const next = (await f.list("policies")).find((p) => p.data.previousPolicyId === renewing.id);
  const endorsed = await f.history(renewing);
  assert.deepEqual([endorsed.action, (await now(renewing)).data.premiumCents, next.data.premiumCents], ["policy.endorse", 110_000, 120_000]);
  assert.ok((await now(renewing)).updatedAt < next.createdAt);
});

test("every change of a policy in one file is recorded, however many there are", { timeout: 120_000 }, async (t) => {
  const f = await office(t);
  await f.onArrival();
  const days = range(9, (n) => `2026-06-${String(n + 1).padStart(2, "0")}`);
  const busy = (number) => [
    { type: "REN", number, date: end, end: after, premium: 120_000, reference: `${number}-R` },
    ...days.map((date, n) => ({ type: "END", number, date, delta: 1_000, reference: `${number}-${n}` })),
  ];
  const check = async (policy) => {
    const policies = await f.list("policies");
    const next = policies.filter((p) => p.data.previousPolicyId === policy.id);
    assert.deepEqual([policies.find((p) => p.id === policy.id).data.premiumCents, next.map((p) => p.data.premiumCents)], [109_000, [120_000]]);
  };
  // By a person, in one batch, and by the agency's rules.
  const byHand = await f.add("ALL-1");
  await f.upload(download(busy("ALL-1")), "Night-6.al3");
  const done = await f.recordAll();
  assert.deepEqual([done.files, done.recorded, done.failed], [1, 10, []]);
  await check(byHand);
  const byRule = await f.add("ALL-2");
  await f.rules({ renewal: "record", endorsement: "record" });
  await f.upload(download(busy("ALL-2")), "Night-7.al3");
  const run = scheduled(f);
  while ((await run("fixture", Date.now() + 60_000)).more);
  assert.deepEqual(await f.states(), { matched: 20 });
  await check(byRule);
});

test("punctuation cannot choose an insured, even for a file checked before a competing policy arrived", async (t) => {
  const f = await office(t);
  await f.onArrival();
  const insured = await f.save("accounts", "create", { name: "Fictional Annex", status: "active" });
  const original = await f.add("CP-0440");
  const change = { type: "END", number: "CP-0440", date: "2026-06-01", delta: 900, reference: "FIX-44" };
  await f.upload(download([change]), "First.dat");
  assert.equal((await f.batches())[0].data.rows[0].recordable, true);
  const other = await f.add("CP 0440", { accountId: insured[0].id });
  const saved = await f.recordAll();
  assert.deepEqual([saved.recorded, saved.failed.length], [0, 1]);
  await f.rules({ endorsement: "record", renewal: "record", cancellation: "record" });
  await f.upload(download([
    { ...change, reference: "FIX-45" },
    { type: "CAN", number: "CP 0440", date: end, reference: "FIX-46" },
    { type: "REN", number: "CP-0440", date: end, end: after, premium: 125_000, reference: "FIX-47" },
  ]), "Later.dat");
  const rows = (await f.batches()).flatMap((b) => b.data.rows);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.match(row.issues[0], /shared across accounts/);
    assert.ok(!row.policyId && !row.recordable && !row.recording);
  }
  for (const p of [original, other])
    assert.equal((await f.repository.get("fixture", "policies", p.id)).version, p.version);
  assert.equal((await f.list("policies")).length, 2);
});

test("a competing policy saved between the number check and the write stops the change", async (t) => {
  const f = await office(t);
  await f.onArrival();
  const [insured] = await f.save("accounts", "create", { name: "Fictional Annex", status: "active" });
  const policy = await f.add("CP-0330");
  await f.upload(download([{ type: "END", number: "CP-0330", date: "2026-06-01", delta: 900, reference: "FIX-33" }]), "Race.dat");
  const history = f.repository.recordHistory.bind(f.repository);
  let added = false;
  f.repository.recordHistory = async (...args) => {
    const records = await history(...args);
    if (!added && args[2] === policy.id) {
      added = true;
      await f.add("CP 0330", { accountId: insured.id });
    }
    return records;
  };
  const saved = await f.recordAll();
  assert.equal(added, true);
  assert.deepEqual([saved.recorded, saved.failed.length], [0, 1]);
  assert.equal((await f.repository.get("fixture", "policies", policy.id)).version, policy.version);
  assert.match((await f.batches())[0].data.rows[0].issues[0], /shared across accounts/);
});

test("an arrival rule sees both sides of a repeated reference across separate messages and batches", async (t) => {
  const f = await office(t);
  await f.onArrival();
  await f.rules({ endorsement: "record" });
  const keep = await f.add("CP-001");
  const good = await f.add("CP-002");
  const first = { type: "END", number: "CP-001", date: "2026-06-01", delta: 12_500, reference: "FIX-27" };
  const changes = [first, ...range(changeLimit - 1, (i) => ({
    ...first, number: code("CP", i + 2), reference: code("OTH", i),
  }))];
  const last = { ...first, number: "cp001", reference: "fix 27", delta: -4_500 };
  const bytes = Buffer.concat([download(changes), download([last])]);
  await f.upload(bytes, "Two.dat");
  const batches = await f.batches();
  assert.deepEqual(batches.map((b) => b.data.rows.length), [50, 1]);
  for (const batch of batches) {
    const [row] = batch.data.rows;
    assert.equal(row.status, "duplicate");
    assert.ok(!row.recordable && !row.recording);
    const retry = await f.call(`carrier-files/${batch.data.sha256}/record`, {
      version: batch.version, rows: [{ index: 0, note: "Check duplicate" }],
    });
    assert.deepEqual(retry.recorded, []);
  }
  await f.upload(bytes, "Again.dat");
  assert.equal((await f.repository.get("fixture", "policies", keep.id)).version, keep.version);
  assert.equal((await f.repository.get("fixture", "policies", good.id)).data.premiumCents, 112_500);
});

test("CSV parts retain file-wide conflicts, source restrictions, malformed rows and original order", () => {
  const row = (n) => [code("FX", n), carrier, line, "endorsement", "2026-06-01", "REF-12", "2.50"].join(",");
  const rows = range(changeLimit, row);
  rows[2] = '"bad quote';
  const last = row(0).replace("FX-000", "fx000").replace("REF-12,2.50", "ref 12,-5.00");
  const parts = splitChangeFile([changeHeader, ...rows, last, row(100)].join("\n"));
  const [left, right] = parts.map((part) => readChangeFile(part.csv));
  assert.deepEqual([left[0].fact.repeated, right[0].fact.repeated], [true, true]);
  assert.match(left[2].problem, /quote/);
  assert.deepEqual([left[3].line, left[3].fact.number, right[1].fact.number], [4, "FX-003", "FX-100"]);
  assert.ok(!left[3].fact.repeated && !right[1].fact.repeated);
  const paired = (n, sha = "a") => row(n) + "," + sha.repeat(64) + ",1," + (n + 1);
  const same = paired(0).replace("REF-12", "OTHER");
  const csv = [pairedHeader, ...range(changeLimit, (n) => paired(n)), same, paired(52, "b"), paired(53)].join("\n");
  const [a, b] = splitChangeFile(csv).map((part) => readChangeFile(part.csv));
  assert.equal(a[0].fact.repeated, true);
  assert.ok(b[0].problem && b[1].problem);
  assert.equal(b[2].fact.source.transaction, 54);
  assert.throws(() => readChangeFile(changeHeader.replace("carrier,line", '"carrier,line"') + "\n" + row(1)));
});

test("an old split review waiting for recording is rechecked against its saved parts before writing", async (t) => {
  const f = await office(t);
  const keep = await f.add("PX-000");
  const changes = range(changeLimit + 1, (i) => ({
    type: "END", number: code("PX", i % changeLimit), date: "2026-06-01",
    reference: "E-1", delta: i === changeLimit ? -4500 : 12500,
  }));
  const origin = await f.upload(download(changes), "Old.al3");
  const rows = changes.map((c, i) =>
    [c.number, carrier, line, "endorsement", c.date, c.reference, c.delta / 100, origin, 1, i + 1].join(","),
  );
  const files = [], at = new Date().toISOString();
  for (const part of [rows.slice(0, changeLimit), rows.slice(changeLimit)]) {
    const bytes = Buffer.from([pairedHeader, ...part].join("\r\n") + "\r\n");
    const sha256 = fileHash(bytes);
    await f.files.put(pathFor("fixture", sha256), bytes, media);
    await f.carrierStore.put("fixture", {
      sha256, name: "Old-" + files.length + ".changes.csv", bytes: bytes.length,
      source: "reader", origin, receivedAt: at, receivedBy: "member-1", reviewedAt: null, reviewedBy: null,
    });
    files.push(sha256);
  }
  await f.carrierStore.annotate("fixture", origin, { at, layout: "Old", changes: rows.length, unread: 0, files });
  const [batch] = await f.save("carrierchanges", "carrier.reconcile", { sha256: files[0] });
  const row = batch.data.rows[0];
  assert.equal(row.status, "duplicate");
  // Reproduce the prior release's pending review with its first row marked ready.
  delete batch.data.sourceChecked;
  delete row.fact.repeated;
  row.issues.shift();
  row.status = "exception";
  row.recordable = true;
  const { version, ...review } = batch;
  const prior = versioned({ ...review, revision: batch.revision + 1 });
  await f.repository.transact("fixture", async (tx) => tx.put(prior));
  const result = await f.call(`carrier-files/${files[0]}/record`, {
    version: prior.version, rows: [{ index: 0, note: "Old reviewed receipt" }],
  });
  assert.deepEqual(result.recorded, []);
  assert.equal(result.batch.data.rows[0].status, "duplicate");
  assert.equal((await f.repository.get("fixture", "policies", keep.id)).version, keep.version);
});

test("a surviving policy number cannot corroborate a transaction cut short later in the file", async (t) => {
  const f = await office(t);
  const keep = await f.add("CP-002");
  await f.add("CP-001");
  const changes = ["CP-001", "CP-002"].map((number) => ({
    type: "END", number, date: "2026-06-01", delta: 500, reference: "E-1",
  }));
  const file = await f.upload(download(changes).subarray(0, -62), "Short.al3");
  const csv = [pairedHeader, ...changes.map(({ number }, n) =>
    [number, carrier, line, "endorsement", "2026-06-01", "E-1", "5.00", file, 1, n + 1].join(","),
  )].join("\n");
  const sha256 = await f.upload(Buffer.from(csv), "Source.changes.csv");
  const [review] = await f.save("carrierchanges", "carrier.reconcile", { sha256 });
  assert.match(review.data.rows[1].issues[0], /incomplete/);
  assert.equal((await f.recordAll()).recorded, 1);
  assert.equal((await f.repository.get("fixture", "policies", keep.id)).version, keep.version);
});

test("two previously checked files cannot each record the same source with different dates and references", async (t) => {
  const f = await office(t);
  const number = "CP-003";
  const term = await f.add(number);
  const source = await f.upload(download([
    { type: "END", number, date: "2026-06-01", delta: 12_500, reference: "E-1" },
  ]), "One.al3");
  const check = async (n, amount) => {
    const row = [number, carrier, line, "endorsement", "2026-06-0" + n, "E-" + n, amount, source, 1, 1];
    const sha256 = await f.upload(Buffer.from(pairedHeader + "\n" + row.join(",")), n + ".changes.csv");
    return (await f.save("carrierchanges", "carrier.reconcile", { sha256 }))[0];
  };
  const first = await check(1, "125.00"), other = await check(2, "-45.00");
  assert.ok(first.data.rows[0].recordable && other.data.rows[0].recordable);
  const original = AmsService.prototype.recheckRecorded;
  let owner;
  t.mock.method(AmsService.prototype, "recheckRecorded", async function (...args) {
    // Check the interval between saving a policy and updating its review.
    owner ??= await f.repository.transact("fixture", (tx) => tx.keyOwner(`carrier-download:${source}:1:1`));
    return original.apply(this, args);
  });
  const record = (batch) => f.call(`carrier-files/${batch.data.sha256}/record`, {
    version: batch.version, rows: [{ index: 0, note: "Check actual receipt" }],
  });
  assert.deepEqual((await record(first)).recorded, [0]);
  assert.equal(owner, `change:${first.data.sha256}:0`);
  assert.deepEqual((await record(other)).recorded, []);
  assert.equal((await check(3, "80.00")).data.rows[0].status, "duplicate");
  assert.equal((await f.repository.get("fixture", "policies", term.id)).data.premiumCents, 112_500);
});

test("automatic renewals require positive premiums and equal term lengths across leap years", async (t) => {
  const f = await office(t);
  await f.onArrival();
  await f.rules({ renewal: "record" });
  const terms = [
    await f.add("RN-001", { premiumCents: 0 }), await f.add("RN-002"),
    await f.add("RN-003"), await f.add("RN-004", { effectiveDate: "2026-08-01" }),
    await f.add("RN-005", { effectiveDate: end, expirationDate: after }),
  ];
  await f.upload(download(terms.map(({ data: p }, i) => ({
    type: "REN", number: p.number, date: p.expirationDate, reference: "RENEW",
    end: i === 2 ? "2027-08-01" : i === 4 ? "2029-02-01" : after, premium: i === 1 ? 0 : 125_000,
  }))), "Terms.dat");
  const [batch] = await f.batches();
  for (const [i, row] of batch.data.rows.slice(0, 4).entries()) {
    assert.match(row.issues[0], i < 2 ? /zero/ : /term length/);
    assert.ok(!row.recordable && !row.recording);
  }
  assert.equal(batch.data.rows[4].recording?.rule, true);
  assert.equal((await f.list("policies")).length, 6);
});

test("copied coverages require a separate declarations check even with the renewal rule enabled", async (t) => {
  const f = await office(t);
  await f.onArrival();
  await f.rules({ renewal: "record" });
  const covered = await f.add("CP-100", { coverages: [{ name: "Building", deductible: "$1,000" }] });
  const plain = await f.add("CP-200");
  await f.upload(download([covered, plain].map(({ data: { number } }) => ({
    type: "REN", number, date: end, end: after, reference: number + "-R", premium: 110_000,
  }))), "Renewals.dat");
  const [batch] = await f.batches();
  const [review, automatic] = batch.data.rows;
  assert.equal(automatic.recording?.rule, true);
  assert.equal(review.status, "exception");
  assert.match(review.issues[0], /declarations/);
  const record = (rows) => f.call(`carrier-files/${batch.data.sha256}/record`, { version: batch.version, rows });
  const row = { index: 0, note: "Checked declarations" };
  const confirmed = { ...row, coverageChecked: true };
  for (const rows of [[row], [confirmed, { ...row, index: 1 }]]) {
    const result = await record(rows);
    assert.equal(result.failed[0].index, 0);
    assert.match(result.failed[0].message, /individually/);
    assert.equal((await f.list("policies")).length, 3);
  }
  assert.deepEqual((await record([confirmed])).recorded, [0]);
  assert.equal((await f.list("policies")).length, 4);
});

test("someone who keeps saving a policy holds up its change, not the request", { timeout: 60_000 }, async (t) => {
  const f = await office(t);
  await f.onArrival();
  const policy = await f.add("BSY-1");
  await f.add("BSY-2");
  await f.upload(download(["BSY-1", "BSY-2"].map((number) => ({ type: "END", number, date: "2026-06-15", delta: 5_000, reference: `${number}-E` }))), "Night-8.al3");
  // A colleague's save lands right after every look at the policy.
  const get = f.repository.get.bind(f.repository);
  let saves = 0;
  let saving = false;
  f.repository.get = async (...args) => {
    const record = await get(...args);
    if (!saving && record?.id === policy.id) {
      saving = true;
      await f.save("policies", "policy.correct", { notes: `Note ${++saves}` }, record);
      saving = false;
    }
    return record;
  };
  const busy = await f.recordAll();
  delete f.repository.get;
  assert.deepEqual([busy.recorded, busy.failed.length], [1, 1]);
  assert.ok(saves > 5 && saves < 40, `${saves} saves`);
  const quiet = await f.recordAll();
  assert.deepEqual([quiet.recorded, quiet.failed, await f.states()], [1, [], { matched: 2 }]);
});

test("a long or partly wrong change file is split and read row by row, and none is forgotten however many follow", { timeout: 120_000 }, async (t) => {
  const f = await office(t);
  for (const n of range(3, (n) => n)) await f.add(code("CSV", n));
  const row = (number, amount = "10.00") => [number, carrier, line, "endorsement", "2026-06-01", `REF-${number}`, amount].join(",");
  const rows = range(changeLimit + 7, (n) => row(code("CSV", n)));
  rows[1] = row("CSV-001", "ten dollars");
  rows[4] = `${row("CSV-004")},one column too many`;
  rows[5] = `"CSV-005,${carrier}`;
  // A spreadsheet may put quotes around the column names.
  const header = changeHeader.split(",").map((name) => `"${name}"`).join(",");
  const odd = Buffer.concat([Buffer.from([header, ...rows, "CSV-Q"].join("\n")), Buffer.from([0xff]), Buffer.from(row("X").slice(1) + "\n")]);
  const sha256 = await f.upload(odd, "Weekly.changes.csv");
  const files = (await f.read("carrier-files")).files;
  const original = files.find((file) => file.sha256 === sha256);
  assert.deepEqual([original.reading.split, original.reading.files.length], [true, 2]);
  const parts = original.reading.files.map((id) => files.find((file) => file.sha256 === id));
  assert.deepEqual(parts.map(({ name, unread }) => [name, unread]), [
    ["Weekly-rows-1-50.changes.csv", 3], ["Weekly-rows-51-58.changes.csv", 1],
  ]);
  const check = async (id, status = 200) =>
    (await f.post("commands", { id: randomUUID(), kind: "carrierchanges", action: "carrier.reconcile", data: { sha256: id } }, status, manager));
  assert.match((await check(sha256, 422)).message, /split into 2 files/);
  const [batch] = (await check(parts[0].sha256)).records;
  assert.equal(batch.data.rows.length, 47);
  assert.deepEqual(batch.data.unread.map(({ line, number }) => [line, number]), [[2, "CSV-001"], [5, "CSV-004"], [6, "CSV-005"]]);
  // Each row still says where it is in the file.
  assert.deepEqual(batch.data.rows.slice(0, 5).map((r) => r.line ?? null), [null, 3, 4, 7, 8]);
  assert.deepEqual(batch.data.rows.slice(0, 2).map((r) => r.recordable ?? false), [true, true]);

  // 60 later deliveries don't push the unchecked part out of sight.
  for (const n of range(60, (n) => n)) await f.upload(Buffer.from(`%PDF-1.4 fictional ${n}`), `Notice-${n}.pdf`);
  const open = await f.read("carrier-files/open");
  assert.deepEqual(open.waiting.map((file) => file.sha256), [parts[1].sha256]);
  assert.equal((await f.read("session")).carrierChangesWaiting, 1);
  assert.equal(fileHash(odd), sha256);
});

test("a paired sender's change file follows the rules, a file uploaded by hand waits, and the scheduled run finishes what was cut off", { timeout: 120_000 }, async (t) => {
  const f = await office(t);
  for (const n of range(4, (n) => n)) await f.add(code("SND", n));
  const now = async (n) =>
    (await f.list("policies")).find((p) => p.data.number === code("SND", n)).data.premiumCents;
  const file = (n, reference) =>
    Buffer.from([changeHeader, [code("SND", n), carrier, line, "endorsement", "2026-06-01", reference, "10.00"].join(",")].join("\n"));
  const { key } = await f.call("carrier-files/key", {}, { status: 201 });
  const send = async (body, name) => {
    const response = await fetch(f.url.replace(/ams\/$/, "carrier-files"), {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/octet-stream", "x-file-name": name, "x-file-sha256": fileHash(body) },
      body,
    });
    assert.equal(response.status, 200);
  };
  // No rule: it waits for a person, whoever sent it.
  await send(file(0, "A"), "First.changes.csv");
  assert.deepEqual((await f.read("carrier-files/open")).waiting.map((row) => row.name), ["First.changes.csv"]);
  await f.rules({ endorsement: "record" });
  await send(file(1, "B"), "Second.changes.csv");
  assert.equal(await now(1), 101_000);
  // A file someone uploads by hand is that person's to check.
  await f.upload(file(2, "C"), "Third.changes.csv");
  assert.equal(await now(2), 100_000);
  assert.deepEqual((await f.read("carrier-files/open")).waiting.map((row) => row.name), ["First.changes.csv", "Third.changes.csv"]);

  // The server stopped after the receipt. The next scheduled run goes on, once.
  const cut = file(3, "D");
  const sha256 = fileHash(cut);
  await f.files.put(`ams-documents/fixture/carrier-files/${sha256}`, cut, "application/octet-stream");
  await f.carrierStore.put("fixture", {
    sha256, name: "Fourth.changes.csv", bytes: cut.length, source: "connector", pending: "check",
    receivedAt: new Date().toISOString(), receivedBy: "member-1", reviewedAt: null, reviewedBy: null,
  });
  const run = scheduled(f);
  assert.deepEqual(await run("fixture", Date.now() - 1), { checked: 0, recorded: 0, more: true });
  assert.deepEqual(await run("fixture", Date.now() + 60_000), { checked: 1, recorded: 1, more: false });
  assert.deepEqual(await run("fixture", Date.now() + 60_000), { checked: 0, recorded: 0, more: false });
  assert.deepEqual([await now(0), await now(2), await now(3)], [100_000, 100_000, 101_000]);
  assert.equal(await now(1), 101_000);
});
