import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { as, office } from "./support/agency.mjs";

test("planning is independent of binding and unique per account and expiration", async (t) => {
  const f = await office(t);
  const account = await f.account();
  const data = {
    accountId: account.id,
    expirationDate: "2027-07-01",
    nextAction: "Request terms",
    ownerId: "member-1",
    dueDate: "2027-05-02",
    markets: [
      {
        carrier: "Fixture Market",
        access: "Direct",
        status: "quoted",
        premiumCents: 100000,
        followUp: "Confirm deductible",
        followUpDate: null,
        declineReason: "",
      },
    ],
    items: [{ title: "Schedule", from: "client", received: false }],
  };
  const [sheet] = await f.run("renewalsheets", "create", data);
  assert.deepEqual(sheet.data.markets, data.markets);
  assert.deepEqual(await f.list("renewals"), []);
  assert.deepEqual(await f.list("policies"), []);
  await assert.rejects(f.run("renewalsheets", "create", data));
  await assert.rejects(
    f.run("renewalsheets", "update", { ownerId: "missing" }, sheet),
    { code: "invalid_owner" },
  );
  await assert.rejects(
    f.run("renewalsheets", "update", { expirationDate: "2027-10-01" }, sheet),
  );
  await assert.rejects(
    f.run("renewalsheets", "update", { nextAction: "Other" }, sheet, "books-1"),
  );
  await f.run("renewalsheets", "update", { nextAction: "Check quotes" }, sheet);
  await assert.rejects(
    f.run("renewalsheets", "update", { nextAction: "Stale edit" }, sheet),
    { code: "stale_record" },
  );
  assert.equal((await f.get(sheet)).data.nextAction, "Check quotes");
  const note = {
    accountId: account.id,
    body: "Called about terms",
    renewalDate: data.expirationDate,
    occurredAt: "2027-05-01T12:00:00Z",
    category: "call",
  };
  await assert.rejects(
    f.run("notes", "create", { ...note, documentIds: ["missing"] }),
  );
  const [saved] = await f.run("notes", "create", note);
  assert.equal(saved.data.renewalDate, data.expirationDate);
});

test("a dated sheet and a linked case action save together, with both versions protected", async (t) => {
  const f = await office(t);
  const a = await f.account();
  const other = await f.account({ name: "Fictional Books" });
  const term = await f.add(a.id);
  const data = { accountId: a.id, expirationDate: term.data.expirationDate };
  const [renewal] = await f.run("renewals", "create", {
    ...data, title: "Review home", policyIds: [term.id], nextAction: "Old step",
  });
  const step = {
    id: renewal.id, expectedVersion: renewal.version,
    ownerId: "producer-1", nextAction: "Check the schedule", followUpDate: "2027-06-07",
  };
  const create = (patch = {}) => ({
    id: randomUUID(), kind: "renewalsheets", action: "create",
    data, renewalStep: step, ...patch,
  });
  const run = command => f.service.execute(as("member-1"), command);
  for (const patch of [{ accountId: other.id }, { expirationDate: "2028-07-01" }]) {
    await assert.rejects(run(create({ data: { ...data, ...patch } })), { code: "unrelated_renewal" });
  }
  await assert.rejects(run(create({ kind: "tasks" })), { code: "permission_denied" });
  await assert.rejects(run(create({ renewalStep: { ...step, ownerId: "missing" } })), { code: "invalid_owner" });
  assert.equal((await f.get(renewal)).version, renewal.version);
  const first = create();
  const { records } = await run(first);
  assert.deepEqual((await run(first)).records, records);
  const linked = f.pick(records, "renewals");
  const sheet = f.pick(records, "renewalsheets");
  assert.equal(linked.data.ownerId, step.ownerId);
  assert.equal(linked.data.nextAction, step.nextAction);
  assert.equal(linked.data.followUpDate, step.followUpDate);
  assert.equal(sheet.data.nextAction, "");
  const update = { action: "update", recordId: sheet.id, expectedVersion: sheet.version };
  await assert.rejects(run(create({ ...update, data: { broker: "No change" } })), { code: "stale_record" });
  assert.equal((await f.get(sheet)).version, sheet.version);
  // A stale sheet or a failed checklist validation must not leak a case edit.
  const change = { ...step, expectedVersion: linked.version, ownerId: "member-1" };
  await assert.rejects(run(create({ ...update, expectedVersion: "0".repeat(64), renewalStep: change })), { code: "stale_record" });
  await assert.rejects(run(create({ ...update, renewalStep: change, data: {
    items: [{ received: true, from: "client", title: "Proof", documentId: "missing" }],
  } })), { code: "not_found" });
  assert.equal((await f.get(linked)).version, linked.version);
  const result = await run(create({ ...update, renewalStep: change, data: { broker: "Fixture" } }));
  assert.equal(f.pick(result.records, "renewals").data.ownerId, "member-1");
  assert.equal(f.pick(result.records, "renewalsheets").data.broker, "Fixture");
});

for (const change of ["reassign", "complete", "close", "distinct", "finished"]) {
  test(`case edits retire only matching old sheet steps: ${change}`, async t => {
    const f = await office(t);
    const a = await f.account();
    const term = await f.add(a.id);
    const date = { accountId: a.id, expirationDate: term.data.expirationDate };
    const action = { nextAction: "Ask for a proposal", ownerId: "member-1" };
    const [renewal] = await f.run("renewals", "create", {
      ...date, ...action, title: "Review home", policyIds: [term.id], followUpDate: "2027-06-04",
    });
    const [sheet] = await f.run("renewalsheets", "create", {
      ...date, ...action, dueDate: change === "distinct" ? "2027-05-11" : "2027-06-04",
      stepDone: change === "finished", broker: "Fixture",
    });
    const result = change === "close"
      ? await f.act(renewal, "renewal.close", { stage: "lost" }, "Client chose another option.")
      : await f.act(renewal, "update", change === "complete"
          ? { nextAction: "", followUpDate: null }
          : { ownerId: "producer-1" });
    const updated = await f.get(sheet);
    if (change === "distinct" || change === "finished") {
      assert.equal(updated.version, sheet.version);
    } else {
      assert.equal(f.pick(result, "renewalsheets").version, updated.version);
      assert.equal(updated.data.nextAction, "");
      assert.equal(updated.data.ownerId, null);
      assert.equal(updated.data.dueDate, null);
      assert.equal(updated.data.broker, "Fixture");
    }
  });
}

test("a linked edit of an old copy writes one revision for each record", async t => {
  const f = await office(t);
  const a = await f.account();
  const term = await f.add(a.id);
  const data = { accountId: a.id, expirationDate: term.data.expirationDate,
    ownerId: "member-1", nextAction: "Check prior terms" };
  const [r] = await f.run("renewals", "create", {
    ...data, title: "Home", policyIds: [term.id],
  });
  const [s] = await f.run("renewalsheets", "create", data);
  const { records } = await f.service.execute(as("member-1"), {
    id: randomUUID(), action: "update", kind: "renewalsheets",
    recordId: s.id, expectedVersion: s.version, data: { broker: "Sample" },
    renewalStep: { id: r.id, expectedVersion: r.version, ownerId: "producer-1",
      nextAction: "Verify limits", followUpDate: "2027-05-25" },
    reason: "Confirm renewal plan",
  });
  assert.equal(records.length, 2);
  assert.equal(f.pick(records, "renewalsheets").revision, s.revision + 1);
  assert.equal((await f.get(s)).data.nextAction, "");
  assert.equal((await f.get(s)).data.broker, "Sample");
  assert.equal((await f.get(r)).data.nextAction, "Verify limits");
});

test("broker letters stay with their policy term and leave legacy planning and coverage intact", async (t) => {
  const f = await office(t);
  const account = await f.account();
  const first = await f.add(account.id);
  const second = await f.add(account.id, { number: "TEST-02", line: "Auto" });
  const other = await f.add((await f.account({ name: "Other fixture" })).id, { number: "TEST-03" });
  const later = await f.add(account.id, { number: "TEST-04", expirationDate: "2027-08-01" });
  const [sheet] = await f.run("renewalsheets", "create", {
    accountId: account.id, expirationDate: first.data.expirationDate, brokerStatus: "ours",
  });
  assert.equal(sheet.data.brokerLetters, undefined);
  const letter = (term, status = "sent") => ({ policyId: term.id, status });
  const update = (brokerLetters, by) =>
    f.run("renewalsheets", "update", { brokerLetters }, sheet, by);

  await assert.rejects(update([letter(first), letter(other)]), { code: "account_mismatch" });
  await assert.rejects(update([letter(later)]), { code: "broker_term" });
  await assert.rejects(update([letter(first), letter(first, "signed")]));
  await assert.rejects(update([letter(first, "bound")]));
  await assert.rejects(update([letter(first)], "books-1"));
  assert.equal((await f.get(sheet)).version, sheet.version);

  const letters = [letter(first), letter(second, "signed")];
  const [changed] = await update(letters);
  assert.equal(changed.data.brokerStatus, "ours");
  assert.deepEqual(changed.data.brokerLetters, letters);
  await assert.rejects(update([letter(first, "submitted")]), { code: "stale_record" });
  const [saved] = await f.run("renewalsheets", "update", { split: "Review" }, changed);
  assert.deepEqual(saved.data.brokerLetters, letters);
  assert.equal((await f.get(first)).version, first.version);
  assert.equal((await f.get(second)).version, second.version);
  assert.deepEqual(await f.list("tasks"), []);
  assert.deepEqual(await f.list("documents"), []);
});

test("a broker workflow links its tasks to one term without changing letter status", async (t) => {
  const f = await office(t);
  const account = await f.account();
  const term = await f.add(account.id);
  const other = await f.account({ name: "Second fixture" });
  const start = a => f.run("accounts", "account.startWorkflow", {
    title: "Broker of record",
    policyId: term.id,
    steps: [
      { title: "Review letter", ownerId: "member-1", dueDate: "2026-06-17" },
      { title: "Collect signature", ownerId: "producer-1", dueDate: "2026-06-20" },
    ],
  }, a);
  await assert.rejects(start(other), { code: "account_mismatch" });
  assert.deepEqual(await f.list("tasks"), []);
  await assert.rejects(start(account), { code: "stale_record" });
  const tasks = (await start(await f.get(account))).filter(r => r.kind === "tasks");
  assert.equal(tasks.length, 2);
  assert.ok(tasks.every(r => r.data.policyId === term.id && r.data.accountId === account.id));
  assert.deepEqual(tasks.map(r=>r.data.workflow.step), [1, 2]);
  assert.deepEqual(await f.list("renewalsheets"), []);
  assert.equal((await f.get(term)).version, term.version);
});

test("merged accounts retain one editable plan per broker letter on the same date", async (t) => {
  const f = await office(t);
  const a = await f.account();
  const b = await f.account({ name: "Fictional Studio" });
  const [policy] = await f.run("policies", "create", {
    accountId: b.id, line: "Auto", carrier: "Example Mutual", number: "M-2",
    premiumCents: 210000, effectiveDate: "2026-07-01", expirationDate: "2027-07-01",
  });
  const letter = status => ({ brokerLetters: [{policyId: policy.id, status}] });
  const make = (account, data = {}) => f.run("renewalsheets", "create", {
    accountId: account.id, expirationDate: policy.data.expirationDate, ...data,
  });
  const [first] = await make(a);
  const [second] = await make(b, letter("signed"));
  await f.act(b, "account.consolidate", {targetId:a.id,targetVersion:(await f.get(a)).version});
  await assert.rejects(f.act(first, "update", letter("sent")), {code:"broker_plan"});
  assert.deepEqual((await f.get(second)).data.brokerLetters,letter("signed").brokerLetters);
  await f.act(second,"update",letter("submitted"));
  assert.equal((await f.get(first)).data.brokerLetters, undefined);
  assert.deepEqual((await f.get(second)).data.brokerLetters,letter("submitted").brokerLetters);
});

test("only one broker workflow can be open per policy, including racing starts and reopened steps", async (t) => {
  const f = await office(t);
  const a = await f.account();
  const term = await f.add(a.id);
  const account = await f.get(a);
  const start = () => f.run("accounts","account.startWorkflow",{
    title:"Broker of record", policyId:term.id,
    steps:["Check instructions","Request signature","Submit","Confirm"].map(title => ({
      title,ownerId:"member-1",dueDate:"2026-06-21"
    })),
  },account);
  const starts = await Promise.allSettled([start(),start()]);
  assert.deepEqual(starts.filter(r => r.status === "rejected").map(r => r.reason.code),["broker_workflow_open"]);
  const tasks = await f.list("tasks");
  assert.equal(tasks.length,4);
  assert.equal(new Set(tasks.map(t => t.data.workflow.id)).size,1);
  for(const task of tasks.slice(0,3)) await f.act(task,"task.complete");
  await assert.rejects(start(), {code:"broker_workflow_open"});
  await f.act(tasks[3],"task.complete");
  await start();
  assert.equal((await f.list("tasks")).filter(t => t.data.status === "open").length,4);
  await assert.rejects(f.act(tasks[0],"task.reopen"), {code:"broker_workflow_open"});
});
