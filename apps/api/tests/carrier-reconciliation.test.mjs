import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { changeHeader, pairedHeader, parseChanges } from "@openams/contracts";
import { setup } from "./support/submission-fixture.mjs";
import { fileHash } from "../dist/files.js";

const manager = { role: "manager" };
const today = new Date().toISOString().slice(0, 10);
const day = "2026-03-10";
const line = "Commercial property";
const carrier = "Evergreen Fixture";
const csv = (...rows) => [changeHeader, ...rows].join("\n") + "\n";
const item = (
  number = "FX-702",
  type = "endorsement",
  date = day,
  ref = "END-17",
  delta = "-125.25",
) => [number, carrier, line, type, date, ref, delta].join(",");
const decision = (type, index = 0, note = "Private desk note") => ({
  type,
  index,
  note,
  followUpOn: type === "hold" ? today : null,
});
const request = (sha256, prior, decision) => ({
  id: randomUUID(),
  kind: "carrierchanges",
  recordId: prior?.id,
  expectedVersion: prior?.version,
  action: "carrier.reconcile",
  data: { sha256, decision },
});
async function fixture(t) {
  const f = await setup(t, { carrierInbox: true });
  const upload = async (text, name = "weekly.changes.csv") => {
    const response = await fetch(f.url + "carrier-files", {
      method: "POST",
      headers: {
        ...manager,
        "content-type": "application/octet-stream",
        "x-file-name": name,
      },
      body: text,
    });
    assert.equal(response.status, 200);
    const hash = (await response.json()).sha256;
    assert.equal(hash, fileHash(Buffer.from(text)));
    return hash;
  };
  const run = async (hash, prior, decision, status = 200) =>
    (await f.post("commands", request(hash, prior, decision), status, manager))
      .records?.[0];
  const update = async (p, action, data) =>
    (
      await f.post("commands", {
        kind: p.kind,
        recordId: p.id,
        expectedVersion: p.version,
        id: randomUUID(),
        action,
        data,
        reason: "Fictional evidence",
      })
    ).records[0];
  const issue = async (number = "FX-702", patch = {}) =>
    update(
      await f.command("policies", {
        accountId: f.account.id,
        number,
        line,
        carrier,
        effectiveDate: "2026-01-01",
        expirationDate: "2027-01-01",
        premiumCents: 100000,
        ...patch,
      }),
      "policy.issue",
      { sourceReference: "Policy copy" },
    );
  const endorse = (p, date = day, ref = "END-17", delta = -12525) =>
    update(p, "policy.endorse", {
      effectiveDate: date,
      sourceReference: ref,
      premiumDeltaCents: delta,
    });
  const cancel = (p, date = "2026-05-15", ref = "CAN-24") =>
    update(p, "policy.cancel", { effectiveDate: date, sourceReference: ref });
  return { ...f, upload, run, update, issue, endorse, cancel };
}

test("change input keeps signed cents, quoted names and leading zeroes and rejects malformed batches", () => {
  const parsed = parseChanges(
    "\uFEFF" +
      csv(
        item("001").replace(carrier, '"Fixture, Co."'),
        item("002", undefined, day, "FREE", "0"),
      ).replaceAll("\n", "\r\n"),
  );
  assert.equal(parsed[0].number, "001");
  assert.equal(parsed[0].carrier, "Fixture, Co.");
  assert.equal(parsed[0].delta, -12525);
  assert.equal(parsed[1].delta, 0);
  for (const value of [
    "",
    "other header",
    csv(item() + "a"),
    csv(item().replace(day, "2026-02-30")),
    csv(item().replace("-125.25", "")),
    csv(item().replace("-125.25", "4.111")),
    csv(item().replace("endorsement", "renewal")),
    csv(...Array(51).fill(item())),
  ])
    assert.throws(() => parseChanges(value));
});

test("automatic change matching uses the actual endorsement revision, cancellation and reinstatement without changing the book", async (t) => {
  const f = await fixture(t);
  const endorsed = await f.endorse(await f.issue());
  const second = await f.endorse(endorsed, "2026-04-01", "END-18", 15050);
  const cancelled = await f.cancel(await f.issue("FX-703"));
  const reinstated = await f.update(
    await f.cancel(await f.issue("FX-704"), "2026-06-01", "CAN-27"),
    "policy.reinstate",
    { effectiveDate: "2026-06-10", sourceReference: "REST-1" },
  );
  const data = await readFile(
    new URL(
      "../../../docs/examples/Policy-activity.changes.csv",
      import.meta.url,
    ),
  );
  const hash = await f.upload(data);
  const command = request(hash);
  const result = await f.post("commands", command, 200, manager);
  const batch = result.records[0];
  assert.equal(result.records.length, 1);
  const rows = batch.data.rows;
  assert.deepEqual(
    rows.map((r) => r.status),
    ["matched", "matched", "exception", "exception", "exception"],
  );
  assert.equal(rows[0].recorded.revision, endorsed.revision);
  assert.equal(rows[0].policyVersion, second.version);
  assert.equal(rows[1].policyId, cancelled.id);
  assert.equal(rows[2].recorded.delta, 15050);
  assert.equal(rows[3].recorded.reinstatedOn, "2026-06-10");
  assert.equal(rows[4].policyId, undefined);
  assert.equal(
    (await f.post("commands", command, 200, manager)).replayed,
    true,
  );
  await f.run(hash, undefined, undefined, 409);
  for (const p of [second, cancelled, reinstated])
    assert.deepEqual(await f.repository.get("fixture", "policies", p.id), p);
  const duplicate = await f.run(await f.upload(csv(item())));
  assert.equal(duplicate.data.rows[0].status, "duplicate");
  const held = await f.run(duplicate.data.sha256, duplicate, decision("hold"));
  assert.equal(held.data.rows[0].status, "held");
  assert.match(held.data.rows[0].issues[0], /already linked/);
  await f.run(held.data.sha256, held, decision("resolve"), 422);
  const repeat = await f.run(hash, batch);
  assert.equal(repeat.data.rows[0].status, "matched");
  const history = await f.repository.revision(
    "fixture",
    "carrierchanges",
    batch.id,
    1,
  );
  assert.deepEqual(history, batch);
});

test("a later cancellation keeps earlier reinstatements distinct and an unknown cancellation in review", async (t) => {
  const f = await fixture(t);
  const restored = await f.update(
    await f.cancel(await f.issue()),
    "policy.reinstate",
    {
      effectiveDate: "2026-05-20",
      sourceReference: "RES-1",
    },
  );
  await f.cancel(restored, "2026-06-02", "SECOND");
  const batch = await f.run(
    await f.upload(
      csv(
        item("FX-702", "cancellation", "2026-05-15", "CAN-24", ""),
        item("FX-702", "cancellation", "2026-06-02", "SECOND", ""),
        item("FX-702", "cancellation", "2026-06-03", "UNKNOWN", ""),
      ),
    ),
  );
  const [earlier, current, missing] = batch.data.rows;
  assert.equal(earlier.recorded.status, "reinstated");
  assert.equal(earlier.status, "exception");
  assert.equal(current.status, "matched");
  assert.match(missing.issues[0], /No cancellation recorded/);
});

test("an open hold survives a matching change and requires an exact result and a manager's resolution", async (t) => {
  const f = await fixture(t);
  const p = await f.issue();
  const hash = await f.upload(csv(item()));
  const original = await f.run(hash);
  assert.equal(original.data.rows[0].status, "exception");
  await f.run(
    hash,
    original,
    { ...decision("hold"), followUpOn: "2000-01-01" },
    422,
  );
  const hold = await f.run(hash, original, decision("hold"));
  await f.run(hash, original, decision("dismiss"), 409);
  await f.run(hash, hold, decision("resolve"), 422);
  await f.endorse(p);
  const rechecked = await f.run(hash, hold);
  assert.equal(rechecked.data.rows[0].status, "held");
  assert.equal(rechecked.data.rows[0].review.note, "Private desk note");
  const cleared = await f.run(hash, rechecked, decision("resolve"));
  assert.equal(cleared.data.rows[0].status, "matched");
  await f.run(hash, cleared, decision("dismiss"), 422);
  const hidden = await f.run(hash, cleared, decision("hold"));
  const dismissed = await f.run(hash, hidden, decision("dismiss"));
  assert.equal(
    (await f.run(hash, dismissed, decision("reopen"))).data.rows[0].status,
    "matched",
  );
  const audit = JSON.stringify(
    (await f.repository.history("fixture")).items.filter(
      (row) => row.action === "carrier.reconcile",
    ),
  );
  for (const value of ["Private desk note", hash, "END-17"])
    assert.ok(!audit.includes(value));
});

test("shared identities, term boundaries, missing changes, duplicate rows and cancellation adjustments never auto-match", async (t) => {
  const f = await fixture(t);
  const a = await f.command("accounts", { name: "Fixture Annex" });
  await f.endorse(await f.issue());
  await f.issue("FX-702", {
    accountId: a.id,
    effectiveDate: "2023-01-01",
    expirationDate: "2024-01-01",
  });
  await f.cancel(await f.issue("NEXT"), "2027-01-01", "BOUND");
  await f.issue("NEXT", {
    effectiveDate: "2027-01-01",
    expirationDate: "2028-01-01",
  });
  await f.cancel(await f.issue("FEE"), day, "ADJ");
  const rows = (
    await f.run(
      await f.upload(
        csv(
          item(),
          item("NEXT", "cancellation", "2027-01-01", "BOUND", ""),
          item("FEE", "cancellation", day, "ADJ", "-10"),
          item("REP"),
          item("REP"),
        ),
      ),
    )
  ).data.rows;
  assert.deepEqual(
    rows.map((r) => r.status),
    ["exception", "exception", "exception", "duplicate", "duplicate"],
  );
  assert.match(rows[0].issues.join(), /shared/);
  assert.match(rows[1].issues.join(), /Multiple terms/);
  assert.match(rows[2].issues.join(), /premium/);
});

test("carrier, line and reference discrepancies show the recorded values and never pass as matches", async (t) => {
  const f = await fixture(t);
  await f.endorse(await f.issue());
  const row = (
    await f.run(
      await f.upload(
        csv(
          item()
            .replace(carrier, "Another Fixture")
            .replace(line, "Equipment")
            .replace("END-17", "END-42"),
        ),
      ),
    )
  ).data.rows[0];
  assert.equal(row.status, "exception");
  assert.equal(row.policyCarrier, carrier);
  assert.equal(row.policyLine, line);
  assert.equal(row.recorded.reference, "END-17");
  assert.equal(row.issues.length, 3);
});

test("a scheduled endorsement stays pending until applied and a withdrawal reopens the exception", async (t) => {
  const f = await fixture(t);
  const future = new Date(Date.now() + 86400000 * 10)
    .toISOString()
    .slice(0, 10);
  const p = await f.issue("FUT", { expirationDate: "2035-01-01" });
  const schedule = await f.endorse(p, future, "FUT-1", 0);
  const hash = await f.upload(
    csv(item("FUT", "endorsement", future, "FUT-1", "0")),
  );
  const first = await f.run(hash);
  assert.equal(first.data.rows[0].status, "scheduled");
  assert.equal(first.data.rows[0].recorded.scheduleId, schedule.id);
  await f.update(schedule, "policyChange.withdraw", {});
  const second = await f.run(hash, first);
  assert.equal(second.data.rows[0].status, "exception");
  assert.equal(second.data.rows[0].recorded.status, "withdrawn");
});

test("manager changes verify stored bytes, agency, exact AL3 position and server-only fields", async (t) => {
  const f = await fixture(t);
  const issued = await f.endorse(await f.issue("CP-4924"));
  await f.endorse(issued, day, "END-19", 0);
  const al3 = await f.upload(
    await readFile(
      new URL("../../../docs/examples/Renewals-Workshop.001", import.meta.url),
    ),
    "original.001",
  );
  const body = (position) =>
    pairedHeader + "\n" + item("CP-4924") + "," + al3 + ",1," + position;
  const hash = await f.upload(body(2));
  const path = f.url + "carrier-files/" + hash + "/changes";
  for (const role of ["member", "viewer", "accountant"]) {
    await f.post("commands", request(hash), 403, { role });
    assert.equal((await fetch(path, { headers: { role } })).status, 403);
    assert.equal(
      (await fetch(f.url + "records/carrierchanges", { headers: { role } }))
        .status,
      403,
    );
  }
  assert.equal((await fetch(path, { headers: manager })).status, 200);
  await f.post("commands", request(hash), 404, { ...manager, tenant: "other" });
  for (const pos of [1, 3])
    await f.run(await f.upload(body(pos)), undefined, undefined, 422);
  await f.run(await f.upload("not a file"), undefined, undefined, 422);
  await f.post(
    "commands",
    { ...request(hash), data: { sha256: hash, rows: [] } },
    400,
    manager,
  );
  await f.post(
    "commands",
    { ...request(hash), action: "create" },
    403,
    manager,
  );
  const first = await f.run(hash);
  assert.equal(first.data.rows[0].status, "matched");
  assert.equal(first.data.rows[0].fact.source.transaction, 2);
  const second = await f.run(await f.upload(body(2) + "\n"));
  assert.equal(second.data.rows[0].status, "duplicate");
  // Even a separate, exact event cannot consume the same AL3 position.
  const again = await f.run(
    await f.upload(body(2).replace("END-17,-125.25", "END-19,0")),
  );
  assert.equal(again.data.rows[0].recorded.reference, "END-19");
  assert.equal(again.data.rows[0].status, "duplicate");
  // An unsuccessful claim did not take the new event's reservation.
  const independent = await f.run(
    await f.upload(csv(item("CP-4924", "endorsement", day, "END-19", "0"))),
  );
  assert.equal(independent.data.rows[0].status, "matched");
  t.mock.method(f.files, "get", async () => Buffer.from("damaged"));
  await f.run(hash, first, undefined, 409);
});

test("applying a scheduled endorsement changes the next scan to a single exact match", async (t) => {
  const f = await fixture(t);
  const { AmsService } = await import("../dist/service.js");
  const service = new AmsService({
    repository: f.repository,
    members: async () => [],
    now: () => new Date("2030-01-02T12:00:00Z"),
  });
  const issued = await f.issue("APPLY", { expirationDate: "2032-01-01" });
  const plan = await f.endorse(issued, "2030-01-01", "PLAN", 2000);
  const hash = await f.upload(
    csv(item("APPLY", "endorsement", "2030-01-01", "PLAN", "20.00")),
  );
  const first = await f.run(hash);
  assert.equal(first.data.rows[0].status, "scheduled");
  const result = await service.execute(
    {
      tenantId: "fixture",
      userId: "member-1",
      name: "Reviewer",
      role: "manager",
    },
    {
      id: randomUUID(),
      action: "policyChange.apply",
      kind: plan.kind,
      recordId: plan.id,
      expectedVersion: plan.version,
      data: {},
      reason: "Recorded change",
    },
  );
  const applied = await f.run(hash, first);
  assert.equal(applied.data.rows[0].status, "matched");
  assert.equal(
    applied.data.rows[0].recorded.revision,
    result.records[0].revision,
  );
});

test("simultaneous re-exports reserve each event once and a later reinstatement invalidates cancellation matching", async (t) => {
  const f = await fixture(t);
  const p = await f.cancel(await f.issue(), day, "CANCEL");
  const content = csv(item("FX-702", "cancellation", day, "CANCEL", ""));
  const hashes = [await f.upload(content), await f.upload(content + "\n")];
  const results = await Promise.all(
    hashes.map(async (hash) => {
      const response = await fetch(f.url + "commands", {
        method: "POST",
        headers: { ...manager, "content-type": "application/json" },
        body: JSON.stringify(request(hash)),
      });
      if (response.status === 409) return f.run(hash);
      assert.equal(response.status, 200);
      return (await response.json()).records[0];
    }),
  );
  assert.deepEqual(results.map((r) => r.data.rows[0].status).sort(), [
    "duplicate",
    "matched",
  ]);
  const matched = results.find((r) => r.data.rows[0].status === "matched");
  await f.update(p, "policy.reinstate", {
    effectiveDate: day,
    sourceReference: "NO-LAPSE",
  });
  const changed = await f.run(matched.data.sha256, matched);
  assert.equal(changed.data.rows[0].recorded.status, "reinstated");
  assert.equal(changed.data.rows[0].status, "exception");
});

test("a change to the agency during comparison aborts the scan before any reservation or review", async (t) => {
  const f = await fixture(t);
  const term = await f.issue();
  const hash = await f.upload(csv(item()));
  const read = f.repository.history.bind(f.repository);
  t.mock.method(
    f.repository,
    "history",
    async (...args) => {
      const snapshot = await read(...args);
      await f.endorse(term);
      return snapshot;
    },
    { times: 1 },
  );
  const failed = await f.post("commands", request(hash), 409, manager);
  assert.match(failed.message, /changed during the scan/);
  const checked = await f.run(hash);
  assert.equal(checked.revision, 1);
  assert.equal(checked.data.rows[0].status, "matched");
});

test("a partial policy search stops the file and truncated history keeps an otherwise exact event in review", async (t) => {
  const f = await fixture(t);
  await f.endorse(await f.issue());
  const hash = await f.upload(csv(item()));
  const incomplete = t.mock.method(f.repository, "list", async () => ({
    items: [],
    nextCursor: "more",
  }));
  await f.run(hash, undefined, undefined, 409);
  incomplete.mock.restore();
  const latest = (await f.repository.history("fixture")).items[0];
  const truncated = t.mock.method(
    f.repository,
    "history",
    async (_tenant, _id, before) => ({
      items: before === undefined ? [latest] : [],
      nextCursor: String((before ?? latest.sequence) - 1),
    }),
  );
  const result = await f.run(hash);
  assert.equal(result.data.rows[0].status, "exception");
  assert.match(result.data.rows[0].issues.join(), /history is incomplete/);
  truncated.mock.restore();
  const complete = await f.run(hash, result);
  assert.equal(complete.data.rows[0].status, "matched");
});
