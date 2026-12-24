import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  changeHeader,
  pairedHeader,
  pairedTermHeader,
  parseChanges,
  termHeader,
} from "@openams/contracts";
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
async function fixture(t, staff) {
  const f = await setup(t, { carrierInbox: true, staff });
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
  assert.deepEqual(
    result.records.map((r) => r.kind),
    ["carrierchanges", "carrierwork", "carrierwork", "carrierwork"],
  );
  assert.deepEqual(
    result.records.slice(1).map((r) => r.data.row),
    [2, 3, 4],
  );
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
  assert.equal(held.data.rows[0].duplicate, true);
  const duplicateWork = (
    await f.repository.list("fixture", "carrierwork", { limit: 20 })
  ).items.find((w) => w.data.sourceId === held.id);
  assert.equal(duplicateWork.data.task, "check_duplicate");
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
  const [scheduled] = (
    await f.repository.list("fixture", "carrierwork", { limit: 10 })
  ).items;
  assert.equal(scheduled.data.task, "check_schedule");
  assert.equal(scheduled.data.dueDate, future);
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
  const preview = async () => {
    const response = await fetch(path, { headers: manager });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await preview()).checked, false);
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
  assert.equal((await preview()).checked, true);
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
  const later = new Date().getUTCFullYear() + 3;
  const starts = `${later}-01-01`;
  const service = new AmsService({
    repository: f.repository,
    members: async () => [],
    now: () => new Date(`${later}-01-02T12:00:00Z`),
  });
  const issued = await f.issue("APPLY", { expirationDate: `${later + 2}-01-01` });
  const plan = await f.endorse(issued, starts, "PLAN", 2000);
  const hash = await f.upload(
    csv(item("APPLY", "endorsement", starts, "PLAN", "20.00")),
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

test("a file checked against a policy that is later voided matches the policy entered in its place", async (t) => {
  const f = await fixture(t);
  const wrong = await f.command("accounts", { name: "Fixture Annex" });
  const mistaken = await f.endorse(await f.issue("FX-702", { accountId: wrong.id }));
  const hash = await f.upload(csv(item()));
  const first = await f.run(hash);
  assert.equal(first.data.rows[0].status, "matched");
  await f.post(
    "commands",
    {
      id: randomUUID(),
      kind: "policies",
      recordId: mistaken.id,
      expectedVersion: mistaken.version,
      action: "policy.void",
      data: {},
      reason: "Entered on the wrong account",
    },
    200,
    manager,
  );
  const missing = await f.run(hash, first);
  assert.equal(missing.data.rows[0].matchedPolicyId, undefined);
  assert.match(missing.data.rows[0].issues.join(), /^No policy with this number/);
  const right = await f.endorse(await f.issue());
  const again = await f.run(hash, missing);
  assert.equal(again.data.rows[0].status, "matched");
  assert.equal(again.data.rows[0].policyId, right.id);
});

test("a policy whose own history has a gap keeps an otherwise exact event in review", async (t) => {
  const f = await fixture(t);
  await f.endorse(await f.issue());
  const hash = await f.upload(csv(item()));
  const history = f.repository.recordHistory.bind(f.repository);
  const gap = t.mock.method(f.repository, "recordHistory", async (...args) =>
    (await history(...args)).filter((row) => row.action !== "create"),
  );
  const result = await f.run(hash);
  assert.equal(result.data.rows[0].status, "exception");
  assert.match(result.data.rows[0].issues.join(), /history is incomplete/);
  gap.mock.restore();
  const complete = await f.run(hash, result);
  assert.equal(complete.data.rows[0].status, "matched");
});

function roster() {
  return [
    ["desk", "member"],
    ["other", "member"],
    ["lead", "manager"],
    ["read", "viewer"],
    ["books", "accountant"],
    ["gone", "member"],
  ].map(([id, role]) => ({
    id,
    role,
    name: id,
    email: id + "@example.test",
    active: id !== "gone",
  }));
}
const who = (user, role = "member") => ({ "fixture-user": user, role });
const taskCommand = (work, action, data) => ({
  id: randomUUID(),
  action,
  kind: "carrierwork",
  recordId: work.id,
  expectedVersion: work.version,
  data,
  reason: "Private assignment rationale",
});
async function assignedFixture(t) {
  const staff = roster();
  const f = await fixture(t, staff);
  await f.command(
    "accounts",
    { serviceOwnerId: "desk", producerId: "member-1" },
    f.account,
  );
  // Another change on the same day leaves this one in doubt, so somebody looks into it.
  const policy = await f.endorse(
    await f.issue("FX-702", { producerId: "other" }),
    day,
    "END-16",
  );
  const hash = await f.upload(
    csv(item(), item("UNKNOWN-7", "cancellation", day, "CAN-1", "")),
  );
  const result = await f.post(
    "commands",
    request(hash),
    200,
    who("lead", "manager"),
  );
  const [batch, work, unknown] = result.records;
  const read = async (id = work.id) =>
    f.repository.get("fixture", "carrierwork", id);
  const list = async (user, role = "member", status = 200, extra = {}) => {
    const res = await fetch(f.url + "carrier-work", {
      headers: { ...who(user, role), ...extra },
    });
    assert.equal(res.status, status);
    return (await res.json()).items;
  };
  const send = (record, data, status = 200, user = "desk") =>
    f.post(
      "commands",
      taskCommand(record, "carrier.respond", data),
      status,
      who(user),
    );
  const route = (
    record,
    ownerId,
    dueDate = record.data.dueDate,
    status = 200,
  ) =>
    f.post(
      "commands",
      taskCommand(record, "carrier.assign", {
        ownerId,
        dueDate,
        note: "Private manager reason",
      }),
      status,
      who("lead", "manager"),
    );
  return {
    ...f,
    staff,
    policy,
    hash,
    batch,
    work,
    unknown,
    read,
    list,
    route,
    send,
  };
}

test("download exceptions select eligible owners, protect unknown policies and only disclose assigned checks", async (t) => {
  const f = await assignedFixture(t);
  const { batch, work, unknown } = f;
  assert.equal(work.data.ownerId, "desk");
  assert.equal(work.data.route, "service");
  assert.equal(work.data.sourceId, batch.id);
  assert.equal(work.data.link.policyId, f.policy.id);
  assert.equal(work.data.openedOn, today);
  assert.ok(work.data.dueDate > today);
  assert.equal(unknown.data.ownerId, "lead");
  assert.equal(unknown.data.task, "check_identity");
  assert.equal(unknown.data.dueDate, today);
  await f.route(unknown, "desk", today, 422);
  for (const owner of ["read", "books", "gone", "foreign"])
    await f.route(work, owner, today, 422);
  await f.route(work, "other", "2022-01-03", 422);
  const items = await f.list("desk");
  assert.deepEqual(items, [
    {
      id: work.id,
      version: work.version,
      task: "check_endorsement",
      status: "open",
      accountId: f.account.id,
      policyId: f.policy.id,
      dueDate: work.data.dueDate,
    },
  ]);
  assert.deepEqual(await f.list("other"), []);
  assert.deepEqual(
    await f.list("desk", "member", 200, { tenant: "different" }),
    [],
  );
  await f.list("gone", "member", 403);
  await f.list("books", "accountant", 403);
  await f.list("read", "viewer", 403);
  for (const suffix of ["", "/" + work.id, "/" + work.id + "/revisions/1"])
    assert.equal(
      (
        await fetch(f.url + "records/carrierwork" + suffix, {
          headers: who("desk"),
        })
      ).status,
      403,
    );
  for (const action of ["create", "archive", "restore", "update"])
    await f.post(
      "commands",
      taskCommand(work, action, work.data),
      403,
      manager,
    );
  await f.post(
    "commands",
    taskCommand(work, "carrier.assign", {
      ownerId: "other",
      dueDate: today,
      note: "Try",
    }),
    403,
    who("desk"),
  );
  await f.send(work, { type: "start" }, 403, "other");
  await f.send(work, { type: "ready", note: " " }, 400);
  await f.send(work, { type: "close" }, 400);
  await f.post(
    "commands",
    taskCommand(work, "carrier.respond", { type: "start" }),
    404,
    { ...who("desk"), tenant: "other" },
  );
});

test("a private staff handoff survives rechecks, cannot clear a hold and closes only on source resolution", async (t) => {
  const f = await assignedFixture(t);
  const held = await f.run(f.hash, f.batch, decision("hold"));
  const current = await f.read();
  assert.equal(current.data.dueDate, today);
  await f.route(current, "other", "2099-01-01", 422);
  const command = taskCommand(current, "carrier.respond", { type: "start" });
  const started = await f.post("commands", command, 200, who("desk"));
  const replay = await f.post("commands", command, 200, who("desk"));
  assert.equal(replay.replayed, true);
  for (const r of [started, replay]) {
    assert.deepEqual(r.records, []);
    assert.deepEqual(r.audit.records, []);
    assert.equal(r.audit.reason, "");
    assert.deepEqual(r.audit.details, {});
  }
  const working = await f.read();
  assert.equal(working.data.status, "working");
  await f.route(current, "other", today, 409);
  await f.send(working, {
    type: "help",
    note: "Need confirmation from reviewer",
  });
  const review = await f.read();
  assert.equal(review.data.status, "review");
  assert.equal(review.data.response.by, "desk");
  assert.deepEqual(await f.list("desk"), []);
  await f.send(review, { type: "start" }, 403);
  await f.run(f.hash, held, decision("resolve"), 422);
  const recheck = await f.run(f.hash, held);
  assert.deepEqual(await f.read(), review);
  await f.route(review, "other");
  const transferred = await f.read();
  assert.equal(transferred.data.route, "manual");
  assert.equal(transferred.data.response, undefined);
  assert.equal((await f.list("other")).length, 1);
  assert.doesNotMatch(
    JSON.stringify(await f.list("other")),
    /Private|reason|END-17/,
  );
  await f.send(working, { type: "start" }, 403);
  await f.send(transferred, { type: "start" }, 403);
  await f.send(
    transferred,
    { type: "ready", note: "Checked the record" },
    200,
    "other",
  );
  await f.endorse(f.policy);
  const exact = await f.run(f.hash, recheck);
  assert.equal((await f.read()).data.status, "review");
  const resolved = await f.run(f.hash, exact, decision("resolve"));
  const closed = await f.read();
  assert.equal(closed.data.status, "closed");
  assert.equal(closed.data.outcome, "matched");
  await f.route(closed, "desk", today, 409);
  const audit = await (
    await fetch(f.url + "audit", { headers: who("desk") })
  ).text();
  assert.doesNotMatch(
    audit,
    /Private manager reason|Private assignment|Need confirmation|Checked the record|carrierwork/,
  );
  const again = await f.run(f.hash, resolved, decision("hold"));
  assert.equal(again.data.rows[0].status, "held");
  const reopened = await f.read();
  assert.equal(reopened.id, closed.id);
  assert.equal(reopened.data.status, "open");
  assert.equal(reopened.data.response, undefined);
  assert.equal(reopened.data.ownerId, "desk");
  const history = await f.repository.revision(
    "fixture",
    "carrierwork",
    closed.id,
    review.revision,
  );
  assert.equal(history.data.response.note, "Need confirmation from reviewer");
});

test("inactive owners fall back to a policy producer and concurrent assignments cannot both win", async (t) => {
  const f = await assignedFixture(t);
  f.staff.find((m) => m.id === "desk").active = false;
  await f.list("desk", "member", 403);
  await f.send(f.work, { type: "start" }, 403);
  await f.run(f.hash, f.batch);
  const next = await f.read();
  assert.equal(next.data.route, "producer");
  assert.equal(next.data.ownerId, "other");
  const responses = await Promise.all(
    ["lead", "member-1"].map((ownerId) =>
      fetch(f.url + "commands", {
        method: "POST",
        headers: {
          ...who("lead", "manager"),
          "content-type": "application/json",
        },
        body: JSON.stringify(
          taskCommand(next, "carrier.assign", {
            ownerId,
            dueDate: today,
            note: "Transfer",
          }),
        ),
      }),
    ),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await f.read()).revision, next.revision + 1);
});

test("a full change file creates one check per row and paged handoffs exclude earlier returns", async (t) => {
  const f = await assignedFixture(t);
  const seen = new Set([f.work.id]);
  for (const prefix of ["A", "B"]) {
    const rows = Array.from({ length: 50 }, (_, i) =>
      item("FX-702", "endorsement", day, prefix + i),
    );
    const hash = await f.upload(csv(...rows));
    const { records } = await f.post("commands", request(hash), 200, manager);
    assert.equal(records.length, 51);
    for (const [index, work] of records.slice(1).entries()) {
      assert.equal(work.data.row, index);
      assert.equal(work.data.ownerId, "desk");
      seen.add(work.id);
    }
    const recheck = await f.post(
      "commands",
      request(hash, records[0]),
      200,
      manager,
    );
    assert.equal(recheck.records.length, 1);
  }
  assert.equal(seen.size, 101);
  assert.deepEqual(new Set((await f.list("desk")).map((r) => r.id)), seen);
  await f.send(f.work, { type: "ready", note: "Policy checked" });
  seen.delete(f.work.id);
  const remaining = await f.list("desk");
  assert.equal(remaining.length, 100);
  assert.deepEqual(new Set(remaining.map((r) => r.id)), seen);
});

const terms = (...rows) => [termHeader, ...rows].join("\n") + "\n";
const other = (...fields) => item(...fields) + ",,,";
const renewal = (
  number = "FX-702",
  premium = "1100.00",
  prior = "",
  date = "2027-01-01",
  end = "2028-01-01",
  ref = "REN-1",
) =>
  [number, carrier, line, "renewal", date, ref, "", end, premium, prior].join(
    ",",
  );
const renew = async (f, prior, patch = {}) => {
  const result = await f.post("commands", {
    kind: "policies",
    recordId: prior.id,
    expectedVersion: prior.version,
    id: randomUUID(),
    action: "policy.renew",
    data: {
      effectiveDate: "2027-01-01",
      expirationDate: "2028-01-01",
      premiumCents: 110000,
      ...patch,
    },
  });
  return result.records.find((r) => r.id !== prior.id);
};

test("a renewal needs the renewal template with its own end date and full premium", () => {
  const [change, renewed, renumbered] = parseChanges(
    terms(other(), renewal(), renewal("FX-900", "0", "FX-702")),
  );
  assert.equal(change.delta, -12525);
  assert.equal(change.expirationDate, undefined);
  assert.deepEqual(
    [renewed.kind, renewed.delta, renewed.expirationDate, renewed.premium],
    ["renewal", null, "2028-01-01", 110000],
  );
  assert.equal(renewed.priorNumber, undefined);
  assert.deepEqual(
    [renumbered.number, renumbered.priorNumber, renumbered.premium],
    ["FX-900", "FX-702", 0],
  );
  // Naming the same number as the prior one adds nothing.
  assert.equal(
    parseChanges(terms(renewal("FX-702", "1", "FX-702")))[0].priorNumber,
    undefined,
  );
  const paired = parseChanges(
    [pairedTermHeader, renewal() + "," + "a".repeat(64) + ",1,2"].join("\n"),
  );
  assert.deepEqual(paired[0].source, {
    sha256: "a".repeat(64),
    message: 1,
    transaction: 2,
  });
  for (const value of [
    // A renewal cannot use the shorter template.
    csv(item().replace("endorsement", "renewal")),
    terms(renewal("FX-702", "")),
    terms(renewal("FX-702", "-5")),
    terms(renewal("FX-702", "1100.00", "", "2027-01-01", "2027-01-01")),
    terms(renewal("FX-702", "1100.00", "", "2027-01-01", "")),
    terms(renewal().replace(",REN-1,,", ",REN-1,10,")),
    // Other changes keep the renewal columns blank.
    terms(item() + ",2028-01-01,,"),
    terms(item() + ",,5,"),
    terms(item() + ",,,FX-1"),
    terms(item()),
  ])
    assert.throws(() => parseChanges(value));
});

test("unrecorded changes are offered for recording, and the ordinary policy commands turn the next check into matches", async (t) => {
  const f = await fixture(t);
  const first = await f.issue();
  const second = await f.issue("FX-703");
  const hash = await f.upload(
    terms(
      other(),
      other("FX-703", "cancellation", "2026-05-15", "CAN-24", ""),
      renewal(),
    ),
  );
  const batch = await f.run(hash);
  assert.deepEqual(
    batch.data.rows.map((r) => [r.status, r.recordable, r.policyId]),
    [
      ["exception", true, first.id],
      ["exception", true, second.id],
      ["exception", true, first.id],
    ],
  );
  assert.match(batch.data.rows[2].issues[0], /No renewal term is recorded/);
  // Checking alone changes nothing.
  for (const p of [first, second])
    assert.deepEqual(await f.repository.get("fixture", "policies", p.id), p);
  const open = async () =>
    (await f.repository.list("fixture", "carrierwork", { limit: 20 })).items
      .filter((w) => w.data.sourceId === batch.id)
      .map((w) => [w.data.row, w.data.category, w.data.status])
      .sort();
  // Nothing is in doubt, so recording them is all that is left. Only the change in
  // coverage goes to the client's own people straight away.
  assert.deepEqual(await open(), [[1, "cancellation", "open"]]);

  const endorsed = await f.endorse(first);
  await f.cancel(second);
  const draft = await renew(f, endorsed);
  assert.equal(draft.data.status, "draft");
  assert.equal(draft.data.previousPolicyId, first.id);
  // A draft is shown for comparison and is not yet a match.
  const pending = await f.run(hash, batch);
  assert.deepEqual(
    pending.data.rows.map((r) => r.status),
    ["matched", "matched", "exception"],
  );
  assert.equal(pending.data.rows[2].recordable, undefined);
  assert.equal(pending.data.rows[2].recorded.status, "draft");
  assert.match(pending.data.rows[2].issues[0], /still a draft/);

  const issued = await f.update(draft, "policy.issue", {
    sourceReference: "REN-1",
  });
  const checked = await f.run(hash, pending);
  assert.deepEqual(
    checked.data.rows.map((r) => [r.status, r.recordable, r.issues.length]),
    [
      ["matched", undefined, 0],
      ["matched", undefined, 0],
      ["matched", undefined, 0],
    ],
  );
  assert.deepEqual(checked.data.rows[2].recorded, {
    kind: "renewal",
    status: "issued",
    effectiveDate: "2027-01-01",
    reference: "REN-1",
    delta: null,
    termId: issued.id,
    number: "FX-702",
    expirationDate: "2028-01-01",
    premium: 110000,
  });
  assert.equal(checked.data.rows[2].policyId, first.id);
  assert.deepEqual(await open(), [
    [1, "cancellation", "closed"],
    [2, "renewal", "closed"],
  ]);
  // The same renewal in a second file is a duplicate, never a second match.
  const again = await f.run(await f.upload(terms(renewal()), "again.changes.csv"));
  assert.equal(again.data.rows[0].status, "duplicate");
  // A later endorsement on a renewed term shows on a recheck.
  const earlier = await f.issue("FX-710", {
    effectiveDate: "2025-01-01",
    expirationDate: "2026-01-01",
  });
  const current = await f.update(
    await renew(f, earlier, {
      effectiveDate: "2026-01-01",
      expirationDate: "2027-01-01",
    }),
    "policy.issue",
    { sourceReference: "REN-7" },
  );
  const row = renewal("FX-710", "1100.00", "", "2026-01-01", "2027-01-01", "REN-7");
  const past = await f.run(await f.upload(terms(row), "past.changes.csv"));
  assert.equal(past.data.rows[0].status, "matched");
  await f.endorse(current, day, "END-30", 5000);
  const later = await f.run(past.data.sha256, past);
  assert.equal(later.data.rows[0].status, "exception");
  assert.match(later.data.rows[0].issues[0], /later endorsement/);
});

test("a renewal follows a changed number and is never offered when the expiring term or its successor is in doubt", async (t) => {
  const f = await fixture(t);
  const first = await f.issue();
  const run = async (...rows) =>
    (await f.run(await f.upload(terms(...rows), randomUUID() + ".changes.csv")))
      .data.rows;
  const [renumbered, missing, gap, wrongCarrier] = await run(
    renewal("FX-900", "1100.00", "FX-702"),
    renewal("FX-900", "1100.00", "FX-000", "2027-01-01", "2028-01-01", "REN-0"),
    renewal("FX-702", "1100.00", "", "2027-02-01", "2028-02-01", "REN-2"),
    renewal("FX-702", "1100.00", "", "2027-01-01", "2028-01-01", "REN-3").replace(
      carrier,
      "Another Fixture",
    ),
  );
  assert.deepEqual(
    [renumbered.status, renumbered.recordable, renumbered.policyId],
    ["exception", true, first.id],
  );
  assert.match(missing.issues[0], /prior number/);
  assert.equal(missing.recordable, undefined);
  assert.match(gap.issues[0], /No single issued term ends/);
  assert.equal(gap.policyId, undefined);
  assert.equal(wrongCarrier.recordable, undefined);
  assert.equal(wrongCarrier.policyCarrier, carrier);

  // A notice of nonrenewal keeps the renewal in review.
  const noticed = await f.update(first, "policy.nonrenew", {
    noticeDate: "2026-06-01",
    sourceReference: "NR-1",
  });
  const [afterNotice] = await run(renewal());
  assert.equal(afterNotice.recordable, undefined);
  assert.match(afterNotice.issues[0], /nonrenewal notice/);
  const cleared = await f.update(noticed, "policy.withdrawNonrenewal", {
    sourceReference: "NR-2",
  });

  // The new number is recorded on the linked term and matches by the prior one.
  const issued = await f.update(
    await renew(f, cleared, { number: "FX-900", premiumCents: 120000 }),
    "policy.issue",
    { sourceReference: "REN-1" },
  );
  const [different, exact, unknown] = await run(
    renewal("FX-900", "1100.00", "FX-702"),
    renewal("FX-900", "1200.00", "FX-702", "2027-01-01", "2028-01-01", "REN-4"),
    renewal("FX-901", "1200.00", "FX-702", "2027-01-01", "2028-01-01", "REN-5"),
  );
  assert.equal(different.status, "exception");
  assert.equal(different.recordable, undefined);
  assert.equal(different.recorded.premium, 120000);
  assert.match(different.issues[0], /Term premium differs/);
  assert.equal(exact.status, "matched");
  assert.equal(exact.recorded.termId, issued.id);
  assert.match(unknown.issues[0], /Policy number differs/);

  // A cancelled expiring term is never renewed from a file.
  const cancelled = await f.cancel(await f.issue("FX-705"), "2026-09-01", "CAN-9");
  const [afterCancel] = await run(renewal("FX-705"));
  assert.equal(afterCancel.policyId, cancelled.id);
  assert.equal(afterCancel.recordable, undefined);
  assert.match(afterCancel.issues[0], /expiring term is cancelled/);

  // An unlinked term already covering the dates stops the offer.
  await f.issue("FX-706");
  await f.issue("FX-707", {
    effectiveDate: "2027-03-01",
    expirationDate: "2028-03-01",
  });
  const [overlap] = await run(renewal("FX-707", "1100.00", "FX-706"));
  assert.equal(overlap.recordable, undefined);
  assert.match(overlap.issues[0], /overlaps the renewal dates/);
});

test("an endorsement or cancellation is offered only when the policy is active and nothing else is in doubt", async (t) => {
  const f = await fixture(t);
  await f.issue();
  await f.endorse(await f.issue("FX-703"), day, "OTHER-1", 1000);
  await f.cancel(await f.issue("FX-704"), "2026-02-01", "CAN-1");
  await f.command("policies", {
    accountId: f.account.id,
    number: "FX-708",
    line,
    carrier,
    effectiveDate: "2026-01-01",
    expirationDate: "2027-01-01",
    premiumCents: 100000,
  });
  const batch = await f.run(
    await f.upload(
      csv(
        item(),
        // More credit than the term premium.
        item("FX-702", "endorsement", day, "END-99", "-1000.01"),
        // The same date is already recorded under another reference.
        item("FX-703"),
        // Inside a recorded cancellation.
        item("FX-704"),
        item("FX-704", "cancellation", "2026-03-01", "CAN-2", ""),
        item("FX-702", "cancellation", "2026-05-15", "CAN-24", "40.00"),
        item("FX-702", "endorsement", day, "END-18", "0").replace(
          line,
          "General liability",
        ),
        // Only a draft exists.
        item("FX-708"),
      ),
    ),
  );
  assert.deepEqual(
    batch.data.rows.map((r) => r.recordable ?? false),
    [true, false, false, false, false, true, false, false],
  );
  assert.equal(batch.data.rows[2].recorded.reference, "OTHER-1");
  // The amount note stays with a recordable cancellation.
  assert.match(batch.data.rows[5].issues[0], /cancellation premium separately/);
});
test("a reinstatement is offered only for the open cancellation, records through the ordinary command and then matches", async (t) => {
  const f = await fixture(t);
  const cancelled = await f.cancel(await f.issue(), "2026-05-15", "CAN-24");
  await f.issue("FX-703");
  await f.cancel(await f.issue("FX-704"), "2026-06-01", "CAN-27");
  const text = csv(
    item("FX-702", "reinstatement", "2026-05-20", "REIN-1", ""),
    // Not cancelled.
    item("FX-703", "reinstatement", "2026-05-20", "REIN-2", ""),
    // Before the recorded cancellation.
    item("FX-704", "reinstatement", "2026-05-20", "REIN-3", ""),
    // A premium amount is advice and does not block recording.
    item("FX-704", "reinstatement", "2026-06-01", "REIN-4", "55.00"),
    // The line differs from the policy.
    item("FX-704", "reinstatement", "2026-06-02", "REIN-5", "").replace(
      line,
      "General liability",
    ),
  );
  assert.equal(parseChanges(text)[0].kind, "reinstatement");
  const hash = await f.upload(text);
  const batch = await f.run(hash);
  assert.deepEqual(
    batch.data.rows.map((r) => [r.status, r.recordable ?? false]),
    [
      ["exception", true],
      ["exception", false],
      ["exception", false],
      ["exception", true],
      ["exception", false],
    ],
  );
  assert.match(batch.data.rows[1].issues[0], /not cancelled/);
  assert.match(batch.data.rows[2].issues[0], /before the recorded cancellation/);
  assert.match(batch.data.rows[3].issues[0], /reinstatement premium separately/);
  // Whether coverage is in force is due the same day, like a cancellation.
  const work = (
    await f.repository.list("fixture", "carrierwork", { limit: 20 })
  ).items.filter((w) => w.data.sourceId === batch.id);
  assert.equal(work.length, 5);
  for (const w of work) assert.equal(w.data.category, "reinstatement");
  const first = work.find((w) => w.data.row === 0).data;
  assert.equal(first.task, "check_cancellation");
  assert.equal(first.dueDate, today);
  // The check changed no policy.
  assert.deepEqual(
    await f.repository.get("fixture", "policies", cancelled.id),
    cancelled,
  );

  const active = await f.update(cancelled, "policy.reinstate", {
    effectiveDate: "2026-05-20",
    sourceReference: "REIN-1",
  });
  assert.equal(active.data.status, "active");
  assert.equal(active.data.reinstatements[0].cancellationReference, "CAN-24");
  const next = await f.run(hash, batch);
  assert.equal(next.data.rows[0].status, "matched");
  assert.equal(next.data.rows[0].recorded.status, "reinstated");
  assert.equal(next.data.rows[0].recorded.effectiveDate, "2026-05-20");

  // The earlier cancellation still shows its reinstatement and needs review.
  const earlier = await f.run(
    await f.upload(csv(item("FX-702", "cancellation", "2026-05-15", "CAN-24", ""))),
  );
  assert.equal(earlier.data.rows[0].status, "exception");
  assert.equal(earlier.data.rows[0].recorded.reinstatedOn, "2026-05-20");

  // A different date or reference never passes as the recorded reinstatement.
  const differs = await f.run(
    await f.upload(
      csv(
        item("FX-702", "reinstatement", "2026-05-21", "REIN-1", ""),
        item("FX-702", "reinstatement", "2026-05-20", "REIN-9", ""),
      ),
    ),
  );
  assert.deepEqual(
    differs.data.rows.map((r) => [r.status, r.issues[0]]),
    [
      ["exception", "Effective date differs."],
      ["exception", "Carrier reference differs."],
    ],
  );

  // Cancelled again: the old row keeps its match but flags the timeline, and a
  // new reinstatement is offered without being confused with the first.
  await f.cancel(active, "2026-08-01", "CAN-30");
  const again = await f.run(
    await f.upload(
      csv(
        item("FX-702", "reinstatement", "2026-05-20", "REIN-1", ""),
        item("FX-702", "reinstatement", "2026-08-03", "REIN-7", ""),
      ),
      "again.changes.csv",
    ),
  );
  assert.match(again.data.rows[0].issues.join(" "), /cancelled again/);
  assert.equal(again.data.rows[1].recordable, true);
  assert.equal(again.data.rows[1].recorded, undefined);
});
const fresh = (
  number = "NB-100",
  premium = "1000.00",
  date = "2026-01-01",
  end = "2027-01-01",
  ref = "NEW-1",
) =>
  [number, carrier, line, "new_business", date, ref, "", end, premium, ""].join(
    ",",
  );
test("new business never picks an insured: an unknown number waits for an account, a matching draft is offered for issuance and an issued policy matches", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () => parseChanges(csv(item("NB-100", "new_business", "2026-01-01", "NEW-1", ""))),
    /renewal template/,
  );
  assert.throws(
    () => parseChanges(terms(fresh().replace(/,$/, ",OLD-1"))),
    /prior number blank/,
  );
  assert.throws(() => parseChanges(terms(fresh("NB-100", ""))), /term premium/);
  const draft = (number, patch = {}) =>
    f.command("policies", {
      accountId: f.account.id,
      number,
      line,
      carrier,
      effectiveDate: "2026-01-01",
      expirationDate: "2027-01-01",
      premiumCents: 100000,
      ...patch,
    });
  const waiting = await draft("NB-101");
  await draft("NB-102", { premiumCents: 90000 });
  await f.issue("NB-103");
  await f.issue("NB-104", { effectiveDate: "2025-01-01", expirationDate: "2026-01-01" });
  const renewed = await renew(f, await f.issue("NB-105"), {
    number: "NB-106",
  });
  assert.equal(renewed.data.number, "NB-106");
  const hash = await f.upload(
    terms(
      fresh("NB-100"),
      fresh("NB-101"),
      // The draft's premium differs.
      fresh("NB-102"),
      fresh("NB-103"),
      // The number exists for an earlier term only.
      fresh("NB-104"),
      // The term under this number renews another.
      fresh("NB-106", "1100.00", "2027-01-01", "2028-01-01"),
      fresh("NB-103", "1000.00", "2026-01-01", "2027-01-01", "NEW-2").replace(
        line,
        "General liability",
      ),
    ),
    "new.changes.csv",
  );
  const batch = await f.run(hash);
  assert.deepEqual(
    batch.data.rows.map((r) => [
      r.status,
      r.creatable ?? false,
      r.recordable ?? false,
      r.policyId ? 1 : 0,
    ]),
    [
      ["exception", true, false, 0],
      ["exception", false, true, 1],
      ["exception", false, false, 1],
      ["matched", false, false, 1],
      ["exception", false, false, 0],
      ["exception", false, false, 1],
      ["exception", false, false, 1],
    ],
  );
  assert.match(batch.data.rows[0].issues[0], /No policy with this number yet/);
  assert.equal(batch.data.rows[1].recorded.status, "draft");
  assert.match(batch.data.rows[2].issues[0], /differs from the draft/);
  assert.match(batch.data.rows[4].issues[0], /other dates/);
  assert.match(batch.data.rows[5].issues.join(" "), /not new business/);
  assert.equal(batch.data.rows[6].policyLine, line);
  // The check added and changed no policy.
  assert.deepEqual(
    await f.repository.get("fixture", "policies", waiting.id),
    waiting,
  );
  assert.equal(
    (await f.repository.list("fixture", "policies", { limit: 50 })).items.filter(
      (p) => p.data.number === "NB-100",
    ).length,
    0,
  );
  const work = (
    await f.repository.list("fixture", "carrierwork", { limit: 20 })
  ).items.filter((w) => w.data.sourceId === batch.id);
  // The draft that agrees only waits to be recorded, so it is nobody's exception.
  assert.equal(work.length, 5);
  for (const w of work) assert.equal(w.data.category, "new_business");
  // No policy, so only a manager can take the unknown number.
  assert.equal(work.find((w) => w.data.row === 0).data.task, "check_identity");

  // Issuing the draft, and adding the unknown policy to a chosen account with
  // the ordinary commands, turn both rows into matches.
  await f.update(waiting, "policy.issue", { sourceReference: "NEW-1" });
  const added = (
    await f.post("commands", {
      id: randomUUID(),
      kind: "policies",
      action: "create",
      reason: "",
      data: {
        accountId: f.account.id,
        number: "NB-100",
        carrier,
        line,
        effectiveDate: "2026-01-01",
        expirationDate: "2027-01-01",
        premiumCents: 100000,
      },
    })
  ).records[0];
  await f.update(added, "policy.issue", { sourceReference: "NEW-1" });
  const next = await f.run(hash, batch);
  assert.deepEqual(
    next.data.rows.slice(0, 2).map((r) => [r.status, r.recorded.status]),
    [
      ["matched", "issued"],
      ["matched", "issued"],
    ],
  );
  assert.equal(next.data.rows[0].creatable, undefined);
  assert.equal(next.data.rows[0].recorded.termId, added.id);
});
