// Correcting what was entered on an issued policy, and voiding one entered in error.
// Runs on both storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { matchChanges } from "../dist/change-matching.js";
import { AmsService } from "../dist/service.js";
import { openRepository } from "./support/backend.mjs";

const tenant = "fictional-corrections";
const people = [
  ["manager-1", "manager"], ["member-1", "member"], ["producer-1", "member"], ["books-1", "accountant"],
].map(([id, role]) => ({ id, role, name: `Fictional ${id}`, email: `${id}@example.test`, active: true }));
const as = (id) => ({ userId: id, tenantId: tenant, role: people.find((p) => p.id === id).role, name: `Fictional ${id}` });
const carrier = "Evergreen Fixture";
const line = "Commercial property";
const change = (number, kind, effectiveDate, reference, extra = {}) => ({
  number, carrier, line, kind, effectiveDate, reference, delta: null, ...extra,
});

async function office(t) {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const service = new AmsService({
    repository, members: async () => people, now: () => new Date("2026-06-15T12:00:00Z"),
  });
  const run = async (kind, action, data, previous, by = "manager-1", reason = "Fictional reason") =>
    (
      await service.execute(as(by), {
        id: randomUUID(), kind, action, data, reason,
        ...(previous && { recordId: previous.id, expectedVersion: previous.version }),
      })
    ).records;
  const account = async (name) => (await run("accounts", "create", { name }))[0];
  const issue = async (accountId, number, extra = {}) => {
    const [draft] = await run("policies", "create", {
      accountId, number, line, carrier, effectiveDate: "2026-01-01",
      expirationDate: "2027-01-01", premiumCents: 100_000, ...extra,
    });
    return (await run("policies", "policy.issue", { sourceReference: "Policy copy" }, draft))[0];
  };
  const correct = async (policy, data, by, reason) =>
    (await run("policies", "policy.correct", data, policy, by, reason)).find((r) => r.kind === "policies");
  const read = async (...facts) => (await matchChanges(repository, tenant, facts)).results;
  const list = async (kind, includeArchived = "false") =>
    (await repository.list(tenant, kind, { limit: 100, includeArchived })).items;
  return { repository, service, run, account, issue, correct, read, list };
}

test("moving a policy copies its building facts without another account's rent roll", async (t) => {
  const f = await office(t);
  const from = await f.account("Example Property");
  const to = await f.account("Example Portfolio");
  const [building] = await f.run("exposures", "create", {
    accountId: from.id, kind: "building", name: "Annex", values: { yearBuilt: 1990 },
    buildingSchedule: { rentRoll: [{ unit: "A", use: "commercial", tenant: "Fictional Shop", monthlyRentCents: 80000 }] },
  });
  const policy = await f.issue(from.id, "BUILD-1", { exposureIds: [building.id] });
  const corrected = await f.correct(policy, { accountId: to.id });
  const copy = await f.repository.get(tenant, "exposures", corrected.data.exposureIds[0]);
  assert.equal(copy.data.accountId, to.id);
  assert.equal(copy.data.values.yearBuilt, 1990);
  assert.equal(copy.data.buildingSchedule, undefined);
  assert.deepEqual((await f.repository.get(tenant, "exposures", building.id)).data, building.data);
});

test("a policy on the wrong account moves with its expected commission and the next download matches", async (t) => {
  const f = await office(t);
  const [wrong, right] = [await f.account("Fictional Annex"), await f.account("Fictional Workshop")];
  await f.issue(right.id, "WRG-1", { effectiveDate: "2025-01-01", expirationDate: "2026-01-01" });
  const [document] = await f.run("exposures", "create", { accountId: wrong.id, kind: "location", name: "Shop" });
  const policy = await f.issue(wrong.id, "WRG-1", { commissionBps: 1500, exposureIds: [document.id] });
  const cancel = change("WRG-1", "cancellation", "2026-03-01", "C-1");
  assert.match((await f.read(cancel))[0].issues[0], /shared/);

  const moved = await f.correct(policy, { accountId: right.id });
  assert.equal(moved.id, policy.id);
  assert.equal(moved.data.accountId, right.id);
  // The shop stays where it was entered; the policy takes a copy of it along.
  const [shop] = moved.data.exposureIds;
  assert.notEqual(shop, document.id);
  assert.equal((await f.repository.get(tenant, "exposures", shop)).data.accountId, right.id);
  const [commission] = await f.list("commissions");
  assert.deepEqual([commission.data.accountId, commission.data.expectedCents], [right.id, 15_000]);
  const [row] = await f.read(cancel);
  assert.equal(row.recordable, true, row.issues.join());
  assert.equal(row.accountId, right.id);
  // Both accounts keep the change in their history.
  for (const { id } of [wrong, right])
    assert.equal((await f.repository.history(tenant, id)).items[0].action, "policy.correct");
  assert.equal((await f.repository.history(tenant, wrong.id)).items[0].reason, "Fictional reason");
  // The old account can hold that number and term again.
  await f.issue(wrong.id, "WRG-1");
});

test("a voided policy leaves the book, frees its number and lets an earlier download match the right one", async (t) => {
  const f = await office(t);
  const [wrong, right] = [await f.account("Fictional Annex"), await f.account("Fictional Workshop")];
  const policy = await f.issue(wrong.id, "VD-1", { commissionBps: 1000 });
  const [flat] = await f.run("policies", "policy.cancel", { effectiveDate: "2026-01-01", sourceReference: "Entered in error" }, policy);
  const kept = await f.issue(right.id, "VD-1");
  const cancel = change("VD-1", "cancellation", "2026-03-01", "C-1");
  assert.match((await f.read(cancel))[0].issues[0], /shared/);
  await assert.rejects(f.run("policies", "policy.void", {}, flat, "member-1"), { code: "manager_required" });
  await assert.rejects(f.run("policies", "policy.void", {}, flat, "manager-1", ""), { code: "reason_required" });
  const records = await f.run("policies", "policy.void", {}, flat);
  assert.deepEqual(records.map((r) => [r.kind, !!r.archivedAt]), [["commissions", true], ["policies", true]]);
  const [row] = await f.read(cancel);
  assert.equal(row.policyId, kept.id);
  assert.equal(row.recordable, true, row.issues.join());
  assert.equal((await f.list("policies")).length, 1);
  assert.equal((await f.list("commissions")).length, 0);
  await assert.rejects(f.run("policies", "policy.reinstate", { effectiveDate: "2026-02-01", sourceReference: "R" }, records[1]), { code: "not_found" });
  await f.issue(wrong.id, "VD-1");
});

test("a rate set after issuance creates the expected commission, and later corrections keep it in step", async (t) => {
  const f = await office(t);
  const { id } = await f.account("Fictional Workshop");
  const issued = await f.issue(id, "RATE-1");
  assert.equal((await f.list("commissions")).length, 0);
  const rated = await f.correct(issued, { commissionBps: 1250, producerId: "producer-1", taxCents: 4_000, feeCents: 2_500 });
  assert.deepEqual([rated.data.taxCents, rated.data.feeCents, rated.data.status], [4_000, 2_500, "active"]);
  let [commission] = await f.list("commissions");
  assert.deepEqual(
    [commission.data.expectedCents, commission.data.producerId, commission.data.transaction, commission.data.transactionDate],
    [12_500, "producer-1", "new_business", "2026-01-01"],
  );
  const repriced = await f.correct(rated, { premiumCents: 120_000, effectiveDate: "2026-01-15" });
  [commission] = await f.list("commissions");
  assert.deepEqual([commission.data.premiumCents, commission.data.expectedCents, commission.data.transactionDate], [120_000, 15_000, "2026-01-15"]);
  const [endorsed] = await f.run("policies", "policy.endorse", { effectiveDate: "2026-03-01", sourceReference: "E", premiumDeltaCents: 10_000 }, repriced);
  // Received money stays posted; what is still expected follows the new rate.
  [commission] = (await f.list("commissions")).filter((c) => c.data.transaction === "new_business");
  await f.run("commissions", "commission.receive", { amountCents: 15_000, date: "2026-06-01", statementReference: "S-1" }, commission);
  const again = await f.correct(endorsed, { commissionBps: 1000 });
  const after = await f.list("commissions");
  assert.deepEqual(after.map((c) => c.data.expectedCents).sort((a, b) => a - b), [1_000, 15_000]);
  await assert.rejects(f.run("policies", "policy.void", {}, again), /1 received commission/);
  const [journal] = await f.list("journals");
  await f.run("journals", "journal.reverseCommission", { date: "2026-06-10", sourceReference: "S-2" }, journal);
  await f.run("policies", "policy.void", {}, again);
  assert.equal((await f.list("commissions")).length, 0);
});

test("a policy in use is not moved or voided, and the message says by what", async (t) => {
  const f = await office(t);
  const { id } = await f.account("Fictional Workshop");
  const other = await f.account("Fictional Annex");
  const policy = await f.issue(id, "USE-1", { billing: "agency" });
  const [claim] = await f.run("claims", "create", { accountId: id, policyId: policy.id, dateOfLoss: "2026-02-01", reportedDate: "2026-02-02", description: "Fictional loss" });
  const [next] = await f.run("policies", "policy.renew", { number: "USE-2", effectiveDate: "2027-01-01", expirationDate: "2028-01-01", premiumCents: 1 }, policy);
  const [invoice] = await f.run("invoices", "create", { accountId: id, policyId: policy.id, number: "INV-9", issueDate: "2026-01-01", dueDate: "2026-02-01", lines: [{ description: "Premium", type: "premium", amountCents: 100 }] });
  const [task] = await f.run("tasks", "create", { accountId: id, policyId: policy.id, title: "Call", ownerId: "member-1", dueDate: "2026-07-01" });
  for (const attempt of [
    () => f.run("policies", "policy.void", {}, policy),
    () => f.correct(policy, { accountId: other.id }),
  ])
    await assert.rejects(attempt(), (error) => {
      assert.equal(error.code, "policy_in_use");
      for (const text of ["the next term, USE-2", "1 claim", "1 open task"]) assert.ok(error.message.includes(text), error.message);
      return true;
    });
  await assert.rejects(f.correct(policy, { expirationDate: "2027-06-01" }), { code: "overlapping_terms" });
  await assert.rejects(f.correct(next, { effectiveDate: "2026-12-01" }), { code: "overlapping_terms" });
  await assert.rejects(f.correct(next, { accountId: other.id }), /follows another one/);
  await assert.rejects(f.correct(policy, { billing: "direct" }), /invoices/);
  await f.run("policies", "policy.void", {}, next);
  await f.run("claims", "archive", {}, claim);
  await f.run("tasks", "task.complete", {}, task);
  const moved = await f.correct(policy, { accountId: other.id });
  assert.equal(moved.data.accountId, other.id);
  assert.equal((await f.repository.get(tenant, "invoices", invoice.id)).data.accountId, other.id);
  await f.run("policies", "policy.void", {}, moved);
  assert.ok((await f.repository.get(tenant, "invoices", invoice.id)).archivedAt);
});

test("staff complete a policy's details; its identity and money need a manager", async (t) => {
  const f = await office(t);
  const { id } = await f.account("Fictional Workshop");
  const policy = await f.issue(id, "WHO-1");
  const coverages = [{ name: "Building", limit: "$500,000", deductible: "$1,000", notes: "" }];
  const done = await f.correct(policy, { taxCents: 100, coverages, notes: "From the policy copy", number: "WHO-1" }, "member-1");
  assert.deepEqual(done.data.coverages.map((c) => c.name), ["Building"]);
  for (const data of [{ number: "WHO-2" }, { premiumCents: 1 }, { commissionBps: 1 }, { accountId: "other" }, { producerId: "producer-1" }])
    await assert.rejects(f.correct(done, data, "member-1"), { code: "manager_required" });
  await assert.rejects(f.correct(done, { taxCents: 1 }, "books-1"), { code: "permission_denied" });
  for (const data of [{ status: "cancelled" }, { previousPolicyId: policy.id }, { cancellationDate: "2026-02-01" }, { nonsense: 1 }])
    await assert.rejects(f.correct(done, data), { code: "immutable_field" });
  await assert.rejects(f.correct(done, { number: "WHO-1" }), { code: "no_changes" });
  await assert.rejects(f.correct(done, { number: "WHO-2" }, "manager-1", ""), { code: "reason_required" });
  await assert.rejects(f.correct(policy, { number: "WHO-2" }), { code: "stale_record" });
  await assert.rejects(f.correct(done, { effectiveDate: "2027-05-01" }), { code: "invalid_request" });
  const [cancelled] = await f.run("policies", "policy.cancel", { effectiveDate: "2026-02-01", sourceReference: "C" }, done);
  await assert.rejects(f.correct(cancelled, { effectiveDate: "2026-02-15" }), { code: "date_outside_term" });
  const renamed = await f.correct(cancelled, { number: "WHO-2", sourceReference: "C-22" });
  assert.equal(renamed.data.status, "cancelled");
  // The number it was first entered under is free, and the new one is taken.
  await f.issue(id, "WHO-1");
  await assert.rejects(f.issue(id, "WHO-2"), { code: "duplicate_record" });
});

test("a correction or a void takes in what was saved while its records were read", async (t) => {
  const f = await office(t);
  const { id } = await f.account("Fictional Workshop");
  // Something else is saved on the account right after each reading, so many times.
  const linked = f.repository.linked.bind(f.repository);
  const meanwhile = (save, times = 1) => {
    let saving = false;
    t.mock.method(f.repository, "linked", async (...args) => {
      const found = await linked(...args);
      if (!saving && times-- > 0) {
        saving = true;
        await save();
        saving = false;
      }
      return found;
    });
  };
  const claim = (policy) => () =>
    f.run("claims", "create", { accountId: id, policyId: policy.id, dateOfLoss: "2026-02-01", reportedDate: "2026-02-02", description: "Fictional loss" });
  const now = (policy) => f.repository.get(tenant, "policies", policy.id);

  const policy = await f.issue(id, "RACE-1");
  meanwhile(claim(policy), 3);
  const corrected = await f.correct(policy, { notes: "Checked with the client" });
  assert.deepEqual([corrected.revision, (await f.list("claims")).length], [policy.revision + 1, 3]);
  // It refuses for what is there by then, in words, and leaves everything as it was.
  const other = await f.issue(id, "RACE-2");
  meanwhile(claim(other));
  await assert.rejects(f.run("policies", "policy.void", {}, other), { code: "policy_in_use", message: /1 claim\./ });
  assert.equal((await now(other)).archivedAt, null);

  // The scheduled run opened its renewal: the void takes that along.
  const due = await f.issue(id, "RACE-3", { effectiveDate: "2025-08-01", expirationDate: "2026-08-01" });
  meanwhile(() => f.service.processDueReminders(tenant));
  await f.run("policies", "policy.void", {}, due);
  const renewals = (await f.list("renewals", "true")).filter((r) => JSON.stringify(r.data).includes(due.id));
  assert.deepEqual([renewals.length, renewals.filter((r) => !r.archivedAt && r.data.stage === "review").length], [1, 0]);

  // A change to the policy itself is still for the person to look at first.
  meanwhile(() => f.correct(corrected, { notes: "A colleague's note" }));
  await assert.rejects(f.correct(corrected, { notes: "Mine" }), { code: "stale_record" });
  assert.equal((await now(policy)).data.notes, "A colleague's note");

  // While others never stop saving on the account, it gives up and asks to try again.
  const busy = await f.issue(id, "RACE-4");
  meanwhile(async () => {
    const account = await f.repository.get(tenant, "accounts", id);
    await f.run("accounts", "update", { notes: `After ${account.version}` }, account);
  }, Infinity);
  await assert.rejects(f.correct(busy, { notes: "Mine" }), { code: "account_changed" });
  t.mock.restoreAll();
  assert.equal((await now(busy)).version, busy.version);
});

test("a draft edited to another number gives the first one back", async (t) => {
  const f = await office(t);
  const { id } = await f.account("Fictional Workshop");
  const [draft] = await f.run("policies", "create", { accountId: id, number: "DR-1", line, carrier, effectiveDate: "2026-01-01", expirationDate: "2027-01-01", premiumCents: 1 });
  await f.run("policies", "update", { number: "DR-2" }, draft);
  await f.issue(id, "DR-1");
  await assert.rejects(f.issue(id, "DR-2"), { code: "duplicate_record" });
  // An earlier version left it both. The one it no longer has is free as well.
  await f.repository.transact(tenant, (tx) => tx.unique(`policy:${id}:${carrier.toLowerCase()}:dr-3:2026-01-01`, draft.id));
  await f.issue(id, "DR-3");
  await assert.rejects(f.issue(id, "DR-3"), { code: "duplicate_record" });
  await assert.rejects(f.issue(id, "DR-2"), { code: "duplicate_record" });
});
