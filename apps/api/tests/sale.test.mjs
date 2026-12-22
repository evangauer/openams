// One sale typed once: the issued policy, its commission, the client and its renewal.
// Runs on both storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { AmsService } from "../dist/service.js";
import { openRepository } from "./support/backend.mjs";

const tenant = "fictional-sales";
const people = [
  ["manager-1", "manager"], ["member-1", "member"], ["producer-1", "member"], ["books-1", "accountant"],
].map(([id, role]) => ({ id, role, name: `Fictional ${id}`, email: `${id}@example.test`, active: true }));
const as = (id) => ({ userId: id, tenantId: tenant, role: people.find((p) => p.id === id).role, name: `Fictional ${id}` });
const issued = {
  number: "HO-100", line: "Homeowners", carrier: "Evergreen Fixture", effectiveDate: "2026-07-01",
  expirationDate: "2027-07-01", premiumCents: 180_000, commissionBps: 1500, sourceReference: "Declarations page",
};

async function office(t, day = "2026-06-15") {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const clock = { day };
  const open = () => new AmsService({
    repository, members: async () => people, now: () => new Date(`${clock.day}T12:00:00Z`),
  });
  const service = open();
  const run = async (kind, action, data = {}, previous, by = "member-1", reason = "Fictional reason") =>
    (
      await service.execute(as(by), {
        id: randomUUID(), kind, action, data, reason,
        ...(previous && { recordId: previous.id, expectedVersion: previous.version }),
      })
    ).records;
  const pick = (records, kind) => records.find((r) => r.kind === kind);
  const account = async (data = {}) => (await run("accounts", "create", { name: "Fictional Household", ...data }))[0];
  const add = async (accountId, data = {}) => pick(await run("policies", "policy.add", { ...issued, accountId, ...data }), "policies");
  const deal = async (accountId, data = {}) =>
    (await run("opportunities", "create", {
      accountId, title: "Home 2026", line: "Homeowners", targetYear: 2026, producerId: "producer-1", stage: "quoted",
      markets: [{ id: "market-1", carrier: "Evergreen Fixture", status: "quoted", submittedOn: "2026-06-01", premiumCents: 180_000, reference: "Q-1", terms: "HO-3, $400,000 dwelling" }],
      ...data,
    }))[0];
  const list = async (kind, includeArchived = "false") =>
    (await repository.list(tenant, kind, { limit: 100, includeArchived })).items;
  const get = (record) => repository.get(tenant, record.kind, record.id);
  const lead = async (days) => {
    const setup = await repository.get(tenant, "workspace", "agency");
    return run("workspace", "workspace.configure", {
      name: "Fictional Agency", timeZone: "UTC", renewalLeadDays: days, calendarAcknowledged: true,
    }, setup ? { id: "agency", version: setup.version } : undefined, "manager-1");
  };
  return { repository, clock, open, service, run, pick, account, add, deal, list, get, lead };
}
const refused = (promise, code) => assert.rejects(promise, (error) => (assert.equal(error.code, code, error.message), true));

test("a won quote becomes an issued policy, a client, expected commission and a renewal, in one save", async (t) => {
  const f = await office(t);
  const prospect = await f.account();
  assert.equal(prospect.data.status, "prospect");
  const deal = await f.deal(prospect.id);
  const records = await f.run("opportunities", "opportunity.sell", { marketId: "market-1", policy: issued, confirmed: true }, deal, "member-1", "");
  const policy = f.pick(records, "policies");
  assert.deepEqual(
    [policy.data.status, policy.data.number, policy.data.producerId, policy.data.sourceReference, policy.revision],
    ["active", "HO-100", "producer-1", "Declarations page", 1],
  );
  const commission = f.pick(records, "commissions");
  assert.deepEqual([commission.data.expectedCents, commission.data.producerId, commission.data.transaction], [27_000, "producer-1", "new_business"]);
  const client = f.pick(records, "accounts");
  assert.deepEqual([client.data.status, client.data.producerId], ["active", "producer-1"]);
  const won = f.pick(records, "opportunities");
  assert.deepEqual([won.data.stage, won.data.policyId], ["won", policy.id]);
  assert.equal(won.data.outcomeReason, "Issued by Evergreen Fixture as HO-100.");
  // The renewal waits for its day, then opens without anyone asking.
  assert.deepEqual(await f.list("renewals"), []);
  f.clock.day = "2027-04-01";
  await f.service.processDueReminders(tenant);
  assert.deepEqual(await f.list("renewals"), []);
  f.clock.day = "2027-04-02";
  const { records: opened } = await f.service.processDueReminders(tenant);
  assert.equal(opened.length, 1);
  const [renewal] = await f.list("renewals");
  assert.deepEqual(
    [renewal.data.policyIds, renewal.data.expirationDate, renewal.data.ownerId, renewal.data.followUpDate, renewal.data.stage],
    [[policy.id], "2027-07-01", "producer-1", "2027-05-02", "review"],
  );
  const [entry] = (await f.repository.history(tenant, prospect.id)).items;
  assert.deepEqual([entry.action, entry.actorName], ["renewal.open", "Automatic renewals"]);
});

test("a sale needs an open opportunity, a quote it can name and someone who records policies", async (t) => {
  const f = await office(t);
  const client = await f.account({ status: "active", producerId: "member-1" });
  const deal = await f.deal(client.id);
  const sell = (data, by) => f.run("opportunities", "opportunity.sell", { marketId: null, policy: issued, confirmed: true, ...data }, deal, by);
  await refused(sell({ marketId: "market-9" }), "quote_required");
  await refused(sell({ confirmed: false }), "invalid_request");
  await refused(sell({ policy: { ...issued, sourceReference: "" } }), "invalid_request");
  await refused(sell({}, "books-1"), "permission_denied");
  assert.deepEqual(await f.list("policies"), []);
  const records = await sell({ policy: { ...issued, producerId: "manager-1" } });
  assert.equal(f.pick(records, "policies").data.producerId, "manager-1");
  // An existing client keeps its producer and its revision.
  assert.equal(f.pick(records, "accounts"), undefined);
  const won = f.pick(records, "opportunities");
  await refused(f.run("opportunities", "opportunity.sell", { policy: { ...issued, number: "HO-101" }, confirmed: true }, won), "opportunity_closed");
  await refused(f.add(client.id), "duplicate_record");
});

test("Proposal to bind can enter the issued policy at its last step", async (t) => {
  const f = await office(t);
  const prospect = await f.account();
  let deal = await f.deal(prospect.id, { stage: "presented" });
  const bind = async (data) => (deal = f.pick(await f.run("opportunities", "opportunity.binding", data, deal), "opportunities"));
  await bind({
    type: "select", marketId: "market-1", chosenBy: "Fictional Owner", decisionOn: "2026-06-15", authorization: "Email, June 15",
    effectiveDate: "2026-07-01", expirationDate: "2027-07-01", confirmed: true,
    proposal: { source: "external", reference: "Proposal", terms: "HO-3" },
  });
  await refused(f.run("opportunities", "opportunity.sell", { policy: issued, confirmed: true }, deal), "binding_state");
  await bind({ type: "plan", reviewOn: null, recipient: "underwriting@example.test", instructions: "", conditions: [] });
  await bind({ type: "request", occurredOn: "2026-06-15", reference: "Sent email", followUpOn: "2026-06-20", confirmed: true });
  await bind({ type: "confirm", occurredOn: "2026-06-15", reference: "Binder", followUpOn: "2026-06-20", assessment: { status: "matches" }, confirmed: true });
  const final = { type: "reconcile", reviewed: true, review: "Checked the declarations", resolution: "" };
  await refused(f.run("opportunities", "opportunity.binding", { ...final }, deal), "invalid_request");
  // A difference still has to be explained, and then nothing is saved.
  await refused(f.run("opportunities", "opportunity.binding", { ...final, issued: { ...issued, premiumCents: 190_000 } }, deal), "binding_details");
  assert.deepEqual(await f.list("policies"), []);
  await bind({ ...final, issued });
  const [policy] = await f.list("policies");
  assert.deepEqual([deal.data.stage, deal.data.policyId, deal.data.binding.reconciliation.number], ["won", policy.id, "HO-100"]);
  assert.equal(policy.data.producerId, "producer-1");
  assert.equal((await f.get(prospect)).data.status, "active");
});

test("each expiration opens one renewal, and one a person or a next term already covers is left alone", async (t) => {
  const f = await office(t);
  const client = await f.account({ status: "active", serviceOwnerId: "member-1" });
  const term = (number, expirationDate, extra) =>
    f.add(client.id, { number, effectiveDate: `${Number(expirationDate.slice(0, 4)) - 1}${expirationDate.slice(4)}`, expirationDate, ...extra });
  await f.lead(0);
  const due = await term("DUE-1", "2026-08-01");
  const later = await term("LTR-1", "2026-11-01");
  const planned = await term("PLN-1", "2026-08-02");
  await f.run("renewals", "create", { accountId: client.id, title: "Planned by hand", policyIds: [planned.id], expirationDate: "2026-08-02" });
  const renewed = await term("RNW-1", "2026-07-02");
  const [draft] = await f.run("policies", "policy.renew", { effectiveDate: "2026-07-02", expirationDate: "2027-07-02" }, renewed);
  await f.run("policies", "policy.issue", { sourceReference: "Renewal" }, draft);
  const cancelled = await term("CXL-1", "2026-08-03");
  await f.run("policies", "policy.cancel", { effectiveDate: "2026-06-01", sourceReference: "Notice" }, cancelled);
  await term("OLD-1", "2026-06-01");
  await f.service.processDueReminders(tenant);
  assert.equal((await f.list("renewals")).length, 1, "0 days leaves renewals to the agency");

  await f.lead(90);
  await f.service.processDueReminders(tenant);
  const about = async (policy) => (await f.list("renewals", "true")).filter((r) => r.data.policyIds.includes(policy.id));
  const [renewal] = await about(due);
  // Opened too late to be due 60 days before, so it is due 30 days before.
  assert.deepEqual([renewal.data.ownerId, renewal.data.followUpDate], ["member-1", "2026-07-02"]);
  assert.equal((await f.list("renewals")).length, 2);
  // One that was put away stays away, in this process and in a new one.
  await f.run("renewals", "archive", {}, renewal, "manager-1");
  for (const service of [f.service, f.open()]) await service.processDueReminders(tenant);
  assert.deepEqual((await about(due)).map((r) => Boolean(r.archivedAt)), [true]);
  assert.deepEqual(await about(later), []);
  // A longer lead time reaches the rest without repeating what is done.
  await f.lead(150);
  await f.service.processDueReminders(tenant);
  assert.equal((await about(later)).length, 1);
  assert.equal((await f.list("renewals", "true")).length, 3);
  // A policy added inside the window does not wait for the next day.
  const now = await term("NOW-1", "2026-07-10");
  assert.deepEqual((await about(now)).map((r) => r.data.followUpDate), ["2026-06-15"]);
  await refused(f.run("policies", "renewal.open", {}, now, "manager-1"), "worker_required");
});

test("an unstarted renewal follows its policy, and one a person started is left to them", async (t) => {
  const f = await office(t);
  const [client, other] = [await f.account({ status: "active" }), await f.account({ name: "Fictional Annex", status: "active" })];
  const near = { effectiveDate: "2025-08-01", expirationDate: "2026-08-01" };
  let policy = await f.add(client.id, near);
  const renewal = async (id = policy.id) => (await f.list("renewals", "true")).find((r) => r.data.policyIds.includes(id));
  const act = async (action, data, by = "manager-1") => (policy = f.pick(await f.run("policies", action, data, policy, by), "policies"));
  assert.equal((await renewal()).data.ownerId, null);

  await act("policy.correct", { accountId: other.id, expirationDate: "2026-08-15", producerId: "producer-1" });
  let current = await renewal();
  assert.deepEqual([current.data.accountId, current.data.expirationDate, current.data.ownerId], [other.id, "2026-08-15", "producer-1"]);
  await act("policy.cancel", { effectiveDate: "2026-06-10", sourceReference: "Notice" });
  assert.ok((await renewal()).archivedAt);
  await act("policy.reinstate", { effectiveDate: "2026-06-10", sourceReference: "Reinstated" });
  assert.equal((await renewal()).archivedAt, null);
  await act("policy.nonrenew", { noticeDate: "2026-06-14", sourceReference: "Notice" });
  assert.match((await renewal()).data.nextAction, /not renewing/);
  await act("policy.withdrawNonrenewal", { sourceReference: "Withdrawn" });
  assert.match((await renewal()).data.nextAction, /Review the expiring policy/);

  // Planning it by hand takes it over instead of being refused.
  const [taken] = await f.run("policies", "policy.service", {
    type: "renewal", ownerId: "member-1", dueDate: "2026-06-20", nextAction: "Ask about the new roof", notes: "",
  }, policy);
  assert.deepEqual([taken.id, taken.data.nextAction], [(await renewal()).id, "Ask about the new roof"]);
  await act("policy.cancel", { effectiveDate: "2026-06-15", sourceReference: "Notice" });
  current = await renewal();
  assert.deepEqual([current.archivedAt, current.data.nextAction], [null, "Ask about the new roof"]);
  await refused(f.run("policies", "policy.void", {}, policy, "manager-1"), "policy_in_use");

  // A renewal nobody started does not keep a mistake in the book.
  policy = await f.add(client.id, { ...near, number: "HO-200" });
  assert.ok(await renewal());
  await f.run("policies", "policy.void", {}, policy, "manager-1");
  assert.ok((await renewal()).archivedAt);
});

test("a plain renewal finishes itself and a premium increase waits for a person", async (t) => {
  const f = await office(t);
  const client = await f.account({ status: "active" });
  const renew = async (number, premiumCents, extra = {}) => {
    const policy = await f.add(client.id, { number, effectiveDate: "2025-07-01", expirationDate: "2026-07-01" });
    const [draft] = await f.run("policies", "policy.renew", { effectiveDate: "2026-07-01", expirationDate: "2027-07-01", premiumCents, ...extra }, policy);
    const next = f.pick(await f.run("policies", "policy.issue", { sourceReference: "Renewal" }, draft), "policies");
    return { next, renewal: (await f.list("renewals")).find((r) => r.data.policyIds.includes(policy.id)) };
  };
  const plain = await renew("HO-1", 189_000);
  assert.deepEqual([plain.renewal.data.stage, plain.renewal.data.replacementPolicyIds], ["renewed", [plain.next.id]]);
  assert.equal(plain.renewal.data.outcomeReason, "Renewed with Evergreen Fixture as HO-1 at $1,890.00, up 5%. Coverages were not compared.");
  assert.ok(plain.renewal.data.closedAt);
  const up = await renew("HO-2", 216_000);
  assert.deepEqual([up.renewal.data.stage, up.renewal.data.nextAction, up.renewal.data.followUpDate], ["review", "Premium up 20% to $2,160.00. Review it with the client.", "2026-06-15"]);
  const moved = await renew("HO-3", 180_000, { carrier: "Northwind Fixture" });
  assert.match(moved.renewal.data.nextAction, /carrier or line changed/);
});
