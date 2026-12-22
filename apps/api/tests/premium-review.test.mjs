import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./support/submission-fixture.mjs";

const manager = { role: "manager", "fixture-user": "lead" };
const rep = { "fixture-user": "rep" };
const producer = { "fixture-user": "member-1" };
const cmd = (r, action, data, reason = "Check the revised schedule") => ({
  id: randomUUID(),
  kind: r.kind,
  recordId: r.id,
  expectedVersion: r.version,
  action,
  data,
  reason,
});
const saved = (result, kind) => result.records.find((r) => r.kind === kind);

async function fixture(t) {
  const f = await setup(t, {
    staff: ["lead", "rep", "reader"].map((id) => ({
      id,
      name: "Fixture " + id,
      active: true,
      email: id + "@example.test",
      role: id === "lead" ? "manager" : id === "reader" ? "viewer" : "member",
    })),
  });
  const send = (body, headers = rep, status = 200) =>
    f.post("commands", body, status, headers);
  const draft = await f.command("policies", {
    accountId: f.account.id,
    number: "TERM-01",
    carrier: "Fixture East",
    line: "Equipment",
    effectiveDate: "2026-02-01",
    expirationDate: "2027-02-01",
    premiumCents: 160000,
  });
  const policy = saved(
    await send(cmd(draft, "policy.issue", { sourceReference: "Schedule 1" })),
    "policies",
  );
  const renewal = await f.command("renewals", {
    accountId: f.account.id,
    policyIds: [policy.id],
    title: "Equipment renewal",
    expirationDate: policy.data.expirationDate,
  });
  const receive = {
    type: "receive",
    dueDate: "2026-10-01",
    nextAction: "Check alternate options",
    ownerId: "member-1",
    offer: {
      policyId: policy.id,
      policyVersion: policy.version,
      reference: "Schedule 2",
      document: { id: f.doc.id, version: f.doc.version },
      effectiveDate: "2027-02-01",
      expirationDate: "2028-02-01",
      premiumCents: 192000,
      coverage: "matches",
    },
  };
  return { ...f, send, policy, renewal, receive };
}

test("Rep hands off one task, producer responds, manager reassigns and changed evidence reopens the same task", async (t) => {
  const { send, renewal, receive, url, repository } = await fixture(t);
  const first = cmd(renewal, "renewal.review", receive);
  const result = await send(first);
  const task = saved(result, "tasks");
  assert.equal(task.data.ownerId, "member-1");
  assert.equal(task.data.dueDate, receive.dueDate);
  assert.equal(task.data.renewalId, renewal.id);
  assert.equal(saved(result, "reminders").data.taskId, task.id);
  assert.equal((await send(first)).replayed, true);
  await send({ ...first, id: randomUUID() }, rep, 409);
  let r = saved(result, "renewals");
  const step = async (data, headers, reason) => {
    const result = await send(cmd(r, "renewal.review", data, reason), headers);
    r = saved(result, "renewals");
    return saved(result, "tasks");
  };
  await send(cmd(r, "renewal.review", { type: "accept" }), rep, 403);
  await step({ type: "accept" }, producer, "Taking this");
  const waiting = await step(
    { type: "wait", nextAction: "Check for reply", dueDate: "2026-10-02" },
    producer,
    "Need deductible",
  );
  assert.equal(waiting.data.status, "waiting");
  assert.equal(await step(receive, rep, "Second receipt"), undefined);
  assert.equal(r.data.premiumReview.status, "waiting");
  assert.equal(r.data.premiumReview.history.at(-1).type, "duplicate");
  const reassigned = await step(
    {
      type: "assign",
      ownerId: "lead",
      nextAction: "Review the reply",
      dueDate: "2026-10-03",
    },
    manager,
    "Covering absence",
  );
  assert.equal(reassigned.id, task.id);
  assert.equal(reassigned.data.ownerId, "lead");
  assert.equal(r.data.premiumReview.history[0].by, "rep");
  assert.equal(r.data.premiumReview.history[0].reason, first.reason);
  await send(cmd(r, "renewal.review", { type: "accept" }), producer, 403);
  const done = await step(
    {
      type: "resolve",
      nextAction: "Prepare comparison",
      dueDate: "2026-10-04",
    },
    manager,
    "Retain for comparison",
  );
  assert.equal(done.data.status, "done");
  assert.equal(await step(receive, rep, "Same source"), undefined);
  assert.equal(r.data.premiumReview.status, "reviewed");
  const reopened = await step(
    {
      ...receive,
      offer: { ...receive.offer, premiumCents: null, coverage: "changed" },
    },
    rep,
    "Amended offer",
  );
  assert.equal(reopened.id, task.id);
  assert.equal(reopened.data.status, "open");
  assert.equal(reopened.data.completedAt, null);
  assert.equal(r.data.premiumReview.offers[0].premiumCents, null);
  assert.equal(r.data.premiumReview.offers.length, 1);
  const closed = await send(
    cmd(r, "renewal.close", { stage: "lost" }, "Declined renewal"),
    producer,
  );
  assert.equal(saved(closed, "tasks").data.status, "done");
  assert.equal(
    saved(closed, "renewals").data.outcomeReason,
    "Declined renewal",
  );
  assert.equal(
    (await repository.list("fixture", "tasks", { limit: 25 })).items.length,
    1,
  );
  const headers = { tenant: "unrelated" };
  for (const path of [
    "renewals/" + r.id,
    "tasks/" + task.id,
    "renewals/" + r.id + "/revisions/2",
  ]) {
    const res = await fetch(url + "records/" + path, { headers });
    assert.equal(res.status, 404);
    assert.doesNotMatch(await res.text(), /Equipment|revised schedule/);
  }
  const search = await fetch(url + "records/renewals?query=Equipment", {
    headers,
  });
  assert.deepEqual((await search.json()).items, []);
  await send(first, headers, 404);
});

test("Agency setting, source revisions, permissions and managed follow-up cannot be bypassed", async (t) => {
  const { send, renewal, receive, repository } = await fixture(t);
  const config = {
    kind: "workspace",
    id: randomUUID(),
    action: "workspace.configure",
    data: {
      calendarAcknowledged: true,
      name: "Fixture Agency",
      timeZone: "UTC",
      renewalIncreaseBps: 1425,
    },
  };
  await send(config, rep, 403);
  await send(
    { ...config, data: { ...config.data, renewalIncreaseBps: -1 } },
    manager,
    400,
  );
  await send(config, manager);
  assert.equal(
    (await repository.get("fixture", "workspace", "agency")).data
      .renewalIncreaseBps,
    1425,
  );
  assert.equal(await repository.get("unrelated", "workspace", "agency"), null);
  const first = cmd(renewal, "renewal.review", receive);
  await send(first, { role: "viewer", "fixture-user": "reader" }, 403);
  await send(
    cmd(renewal, "renewal.review", { ...receive, ownerId: "reader" }),
    rep,
    422,
  );
  for (const patch of [
    { policyVersion: "stale" },
    { document: { id: receive.offer.document.id, version: "old" } },
    { policyId: "elsewhere" },
  ])
    await send(
      cmd(renewal, "renewal.review", {
        ...receive,
        offer: { ...receive.offer, ...patch },
      }),
      rep,
      409,
    );
  const result = await send(first);
  const task = saved(result, "tasks"),
    r = saved(result, "renewals");
  await send(cmd(task, "task.complete", {}), producer, 409);
  await send(cmd(task, "update", { ownerId: "rep" }), rep, 409);
  await send(cmd(r, "update", { nextAction: "Skip review" }), rep, 409);
  await send(
    cmd(r, "update", {
      premiumReview: { ...r.data.premiumReview, status: "reviewed" },
    }),
    rep,
    409,
  );
  assert.equal(
    (await repository.get("fixture", "tasks", task.id)).version,
    task.version,
  );
});

test("Renewal reporting dates survive handoffs and late closure, with explicit attributed check-ins", async (t) => {
  const { send, renewal, receive } = await fixture(t);
  assert.equal(renewal.data.firstAssignedAt, null);
  const update = (record, data) => cmd(record, "update", data);
  for (const field of ["firstAssignedAt", "closedAt", "firstOverdueDate"]) {
    await send(
      update(renewal, {
        [field]:
          field === "firstOverdueDate" ? "2026-01-01" : renewal.createdAt,
      }),
      rep,
      409,
    );
  }
  const first = saved(
    await send(cmd(renewal, "renewal.review", receive)),
    "renewals",
  );
  assert.equal(first.data.firstAssignedAt, first.updatedAt);
  const answers = {
    sideMessage: "yes",
    spreadsheet: "unknown",
    previousSystem: "yes",
    reason: "Needed the original schedule",
  };
  const check = (r, data = answers) => cmd(r, "renewal.checkIn", data);
  await send(check(first), { role: "viewer" }, 403);
  await send(check(first), { role: "accountant" }, 403);
  await send(check(first), { tenant: "another-agency" }, 404);
  await send(check(first, { ...answers, by: "lead" }), rep, 400);
  await send(check(first, { ...answers, reason: "   " }), rep, 400);
  await send(check(first, { ...answers, spreadsheet: "no" }), rep, 422);
  const request = check(first);
  const result = await send(request, rep);
  assert.equal(result.records.length, 1);
  const r = saved(result, "renewals");
  assert.deepEqual(r.data.checkIn, { ...answers, by: "rep", at: r.updatedAt });
  assert.deepEqual(r.data.premiumReview, first.data.premiumReview);
  assert.equal((await send(request)).replayed, true);
  await send(check(first), rep, 409);
  await send(
    update(r, { checkIn: { ...r.data.checkIn, reason: "Edited" } }),
    rep,
    409,
  );
  const moved = saved(
    await send(
      cmd(r, "renewal.review", {
        type: "assign",
        ownerId: "lead",
        nextAction: "Confirm values",
        dueDate: "2027-01-01",
      }),
      manager,
    ),
    "renewals",
  );
  assert.equal(moved.data.firstAssignedAt, first.updatedAt);
  const closed = saved(
    await send(
      cmd(moved, "renewal.close", { stage: "lost" }, "Client declined"),
      manager,
    ),
    "renewals",
  );
  assert.equal(closed.data.closedAt, closed.updatedAt);
  const final = saved(
    await send(check(closed, { ...answers, spreadsheet: "no" }), producer),
    "renewals",
  );
  assert.equal(final.data.checkIn.spreadsheet, "no");
  assert.equal(final.data.checkIn.by, "member-1");
  const { checkIn, ...rest } = final.data;
  const { checkIn: old, ...prior } = closed.data;
  assert.deepEqual(rest, prior);
});

test("An explicit renewal follow-up becomes overdue only after the agency day, even after rescheduling", async () => {
  const { recordRenewalDates } = await import("../dist/renewal-marketing.js");
  const at = "2026-12-21T02:00:00.000Z";
  const data = { stage: "review", ownerId: "rep", followUpDate: "2026-12-20" };
  recordRenewalDates(data, undefined, "create", at, "2026-12-20");
  assert.equal(data.firstAssignedAt, at);
  const same = { ...data };
  recordRenewalDates(same, { data }, "update", at, "2026-12-20");
  assert.equal(same.firstOverdueDate, undefined);
  const moved = { ...same, followUpDate: "2026-12-26" };
  recordRenewalDates(moved, { data: same }, "update", at, "2026-12-21");
  assert.equal(moved.firstOverdueDate, "2026-12-20");
  const closed = { ...moved, followUpDate: null, stage: "lost" };
  recordRenewalDates(
    closed,
    { data: moved },
    "renewal.close",
    at,
    "2026-12-27",
  );
  assert.equal(closed.firstOverdueDate, "2026-12-20");
  const legacy = { stage: "review", ownerId: "rep" };
  recordRenewalDates(
    legacy,
    { data: { ...legacy } },
    "update",
    at,
    "2026-12-21",
  );
  assert.equal(legacy.firstAssignedAt, undefined);
});
