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
  // A renewal the policy left keeps naming it, archived. The open one is the one meant.
  const renewal = async (id = policy.id) => {
    const listed = (await f.list("renewals", "true")).filter((r) => r.data.policyIds.includes(id));
    return listed.find((r) => !r.archivedAt) ?? listed[0];
  };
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
  assert.equal(plain.renewal.data.outcomeReason, "HO-1 renewed with Evergreen Fixture at $1,890.00, up 5%. Coverages were not compared.");
  assert.ok(plain.renewal.data.closedAt);
  const up = await renew("HO-2", 216_000);
  assert.deepEqual([up.renewal.data.stage, up.renewal.data.nextAction, up.renewal.data.followUpDate], ["review", "HO-2: premium up 20% to $2,160.00. Review it with the client.", "2026-06-15"]);
  const moved = await renew("HO-3", 180_000, { carrier: "Northwind Fixture" });
  assert.match(moved.renewal.data.nextAction, /carrier or line changed/);
});

test("a term the carrier already renewed settles its renewal in the same save", async (t) => {
  const f = await office(t);
  // What recording a carrier download does, and adding the issued next term by hand.
  const renewed = (policy, premiumCents) =>
    f.run("policies", "policy.renew", {
      effectiveDate: "2026-07-01", expirationDate: "2027-07-01", premiumCents, issued: { sourceReference: "Download R-1" },
    }, policy);
  const term = (client, number) => f.add(client.id, { number, effectiveDate: "2025-07-01", expirationDate: "2026-07-01" });
  const about = async (policy) => (await f.list("renewals")).find((r) => r.data.policyIds.includes(policy.id));

  const alone = await term(await f.account({ status: "active" }), "HO-1");
  await renewed(alone, 189_000);
  assert.deepEqual([(await about(alone)).data.stage, (await about(alone)).data.outcomeReason], ["renewed", "HO-1 renewed with Evergreen Fixture at $1,890.00, up 5%. Coverages were not compared."]);

  const pair = await f.account({ name: "Fictional Neighbor", status: "active" });
  const [first, second] = [await term(pair, "HO-7"), await term(pair, "HO-8")];
  await renewed(first, 180_000);
  assert.deepEqual([(await about(first)).data.stage, (await about(first)).data.findings.length], ["review", 1]);
  await renewed(second, 216_000);
  assert.deepEqual([(await about(second)).data.stage, (await about(second)).data.nextAction], ["review", "HO-8: premium up 20% to $2,160.00. Review it with the client."]);
});

test("policies of one client that expire the same day share one renewal, settled policy by policy", async (t) => {
  const f = await office(t);
  await f.lead(0);
  const [client, neighbor] = [await f.account({ status: "active", serviceOwnerId: "member-1" }), await f.account({ name: "Fictional Neighbor", status: "active" })];
  const term = (accountId, number, line = "Homeowners", expirationDate = "2026-07-10") =>
    f.add(accountId, { number, line, effectiveDate: "2025-07-10", expirationDate });
  const home = await term(client.id, "HO-1");
  const auto = await term(client.id, "PA-1", "Personal auto");
  const umbrella = await term(client.id, "UM-1", "Umbrella");
  const later = await term(client.id, "BO-1", "Boat", "2026-07-11");
  const [first, second] = [await term(neighbor.id, "HO-7"), await term(neighbor.id, "PA-7", "Personal auto")];
  await f.lead(90);
  const { records } = await f.service.processDueReminders(tenant);
  assert.equal(records.length, 3, "one save for each client and day");
  const about = async (policy, archived = "false") =>
    (await f.list("renewals", archived)).filter((r) => r.data.policyIds.includes(policy.id));
  let [shared] = await about(home);
  assert.deepEqual(shared.data.policyIds, [home.id, auto.id, umbrella.id]);
  assert.equal(shared.data.title, "Renewal review · 3 policies · Homeowners, Personal auto, Umbrella");
  assert.deepEqual([shared.revision, shared.data.ownerId, shared.data.expirationDate], [1, "member-1", "2026-07-10"]);
  assert.deepEqual((await about(later))[0].data.policyIds, [later.id]);

  const renew = async (policy, premiumCents) => {
    const [draft] = await f.run("policies", "policy.renew", { effectiveDate: "2026-07-10", expirationDate: "2027-07-10", premiumCents }, policy);
    return f.pick(await f.run("policies", "policy.issue", { sourceReference: "Renewal" }, draft), "policies");
  };
  // One plain renewal is noted and the rest wait.
  await renew(home, 183_600);
  [shared] = await about(auto);
  assert.deepEqual([shared.data.stage, shared.data.nextAction], ["review", "Review the expiring policy with the client."]);
  const nextAuto = await renew(auto, 225_000);
  const nextUmbrella = await renew(umbrella, 180_000);
  [shared] = await about(auto);
  assert.deepEqual(
    [shared.data.stage, shared.data.nextAction, shared.data.followUpDate],
    ["review", "PA-1: premium up 25% to $2,250.00. Review it with the client.", "2026-06-15"],
  );
  // A term entered by mistake takes back what it said, and the last plain one finishes it.
  await f.run("policies", "policy.void", {}, nextAuto, "manager-1");
  assert.equal((await about(auto))[0].data.nextAction, "Review the expiring policy with the client.");
  const again = await renew(auto, 180_000);
  [shared] = await about(auto);
  assert.equal(shared.data.stage, "renewed");
  assert.deepEqual(new Set(shared.data.replacementPolicyIds), new Set([(await f.list("policies")).find((p) => p.data.previousPolicyId === home.id).id, again.id, nextUmbrella.id]));
  assert.match(shared.data.outcomeReason, /^HO-1 renewed .*, up 2%\. PA-1 renewed .*, the same premium\. UM-1 renewed .* Coverages were not compared\.$/);

  // Two that need a person are both named.
  await renew(first, 240_000);
  const other = await renew(second, 252_000);
  const [pair] = await about(first);
  assert.equal(pair.data.nextAction, "HO-7: premium up 33.3% to $2,400.00. Review it with the client. PA-7: premium up 40% to $2,520.00. Review it with the client.");
  // Only some renewed: the person says so, with the terms that did.
  await refused(f.run("renewals", "renewal.close", { stage: "renewed", replacementPolicyIds: [other.id] }, pair), "replacement_required");
  await refused(f.run("renewals", "renewal.close", { stage: "partial", replacementPolicyIds: [other.id, again.id] }, pair), "account_mismatch");
  await refused(f.run("renewals", "renewal.close", { stage: "lost", replacementPolicyIds: [other.id] }, pair), "invalid_renewal");
  const [closed] = await f.run("renewals", "renewal.close", { stage: "partial", replacementPolicyIds: [other.id] }, pair);
  assert.equal(closed.data.stage, "partial");
});

test("a policy joins and leaves its client's renewal until a person takes the renewal over", async (t) => {
  const f = await office(t);
  const client = await f.account({ status: "active" });
  const near = { effectiveDate: "2025-08-01", expirationDate: "2026-08-01" };
  const add = (number, extra) => f.add(client.id, { ...near, number, line: `Line ${number}`, ...extra });
  const about = async (policy, archived = "false") =>
    (await f.list("renewals", archived)).filter((r) => r.data.policyIds.includes(policy.id));
  const act = async (policy, action, data) => f.pick(await f.run("policies", action, data, await f.get(policy), "manager-1"), "policies");
  const ids = async (policy) => (await about(policy)).map((r) => r.data.policyIds.length);
  const [a, b] = [await add("A-1"), await add("B-1")];
  const [shared] = await about(a);
  assert.deepEqual(shared.data.policyIds, [a.id, b.id]);
  await act(b, "policy.nonrenew", { noticeDate: "2026-06-14", sourceReference: "Notice" });
  assert.equal((await about(a))[0].data.nextAction, "The carrier is not renewing B-1. Find a replacement.");

  await act(b, "policy.cancel", { effectiveDate: "2026-06-10", sourceReference: "Notice" });
  assert.deepEqual([await ids(a), await ids(b)], [[1], []]);
  assert.equal((await about(a))[0].data.nextAction, "Review the expiring policy with the client.");
  await act(b, "policy.reinstate", { effectiveDate: "2026-06-10", sourceReference: "Reinstated" });
  assert.deepEqual((await about(b)).map((r) => r.id), [shared.id]);
  // A corrected date finds its own renewal, and going back finds this one again.
  await act(b, "policy.correct", { expirationDate: "2026-08-05" });
  assert.deepEqual([await ids(a), await ids(b)], [[1], [1]]);
  await act(b, "policy.correct", { expirationDate: "2026-08-01" });
  assert.deepEqual([await ids(a), (await about(b, "true")).filter((r) => r.archivedAt).length], [[2], 1]);

  // Planned from one policy, it keeps the others. Later policies share the next renewal.
  const [planned] = await f.run("policies", "policy.service", { type: "renewal", ownerId: "member-1", dueDate: "2026-06-20", nextAction: "Ask about the roof", notes: "" }, await f.get(a));
  assert.deepEqual([planned.id, planned.data.policyIds], [shared.id, [a.id, b.id]]);
  const [c, d] = [await add("C-1"), await add("D-1")];
  const [next] = await about(c);
  assert.notEqual(next.id, shared.id);
  assert.deepEqual(next.data.policyIds, [c.id, d.id]);
  // Moving one onto the renewal a person works on takes it off the automatic one.
  await f.run("renewals", "update", { policyIds: [a.id, b.id, d.id] }, planned);
  assert.deepEqual([(await about(d)).map((r) => r.id), await ids(c)], [[shared.id], [1]]);
  // One renewal by hand for the rest leaves nothing behind.
  const [mine] = await f.run("renewals", "create", { accountId: client.id, title: "Mine", policyIds: [c.id], expirationDate: "2026-08-01" });
  assert.deepEqual((await about(c)).map((r) => r.id), [mine.id]);

  // Started before its day with the others that expire then, or without them.
  await f.lead(30);
  const later = { effectiveDate: "2025-12-01", expirationDate: "2026-12-01" };
  const [e, g, h] = [await add("E-1", later), await add("G-1", later), await add("H-1", { ...later, expirationDate: "2026-12-02" })];
  const plan = (also) => f.run("policies", "policy.service", { type: "renewal", ownerId: "member-1", dueDate: "2026-07-01", nextAction: "Start early", notes: "", alsoPolicyIds: also.map((p) => p.id) }, e);
  await refused(plan([h]), "invalid_servicing");
  await refused(plan([e]), "invalid_servicing");
  const [early] = await plan([g]);
  assert.deepEqual([early.data.policyIds, early.data.title], [[e.id, g.id], "Renewal review · 2 policies · Line E-1, Line G-1"]);
});
