// A fictional agency with its people, a clock and short ways to record clients, policies and
// their renewals. Runs on both storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AmsService } from "../../dist/service.js";
import { openRepository } from "./backend.mjs";

export const tenant = "fictional-sales";
export const people = [
  ["manager-1", "manager"], ["member-1", "member"], ["producer-1", "member"], ["books-1", "accountant"],
].map(([id, role]) => ({ id, role, name: `Fictional ${id}`, email: `${id}@example.test`, active: true }));
export const as = (id) => ({ userId: id, tenantId: tenant, role: people.find((p) => p.id === id).role, name: `Fictional ${id}` });
export const issued = {
  number: "HO-100", line: "Homeowners", carrier: "Evergreen Fixture", effectiveDate: "2026-07-01",
  expirationDate: "2027-07-01", premiumCents: 180_000, commissionBps: 1500, sourceReference: "Declarations page",
};

/** The dates of the term after that one. */
export const following = { effectiveDate: "2027-07-01", expirationDate: "2028-07-01" };

export async function office(t, day = "2026-06-15") {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const clock = { day };
  const open = () => new AmsService({
    repository, members: async () => people, now: () => new Date(`${clock.day}T12:00:00Z`),
  });
  const service = open();
  /** A change answers with each record once, and its history leads from one version to the next. */
  const complete = async ({ records, audit }) => {
    const left = new Map();
    await Promise.all(
      audit.records.map(async ({ kind, id, revision, beforeVersion, afterVersion }) => {
        left.set(`${kind}/${id}`, afterVersion);
        const [before, after] = await Promise.all([revision - 1, revision].map((n) => n && repository.revision(tenant, kind, id, n)));
        assert.deepEqual([beforeVersion, afterVersion], [before ? before.version : null, after.version], `${audit.action}: ${kind} ${revision}`);
      }),
    );
    assert.deepEqual(new Map(records.map(({ kind, id, version }) => [`${kind}/${id}`, version])), left, audit.action);
    assert.equal(records.length, left.size, audit.action);
    return records;
  };
  const run = async (kind, action, data = {}, previous, by = "member-1", reason = "Fictional reason") =>
    complete(
      await service.execute(as(by), {
        id: randomUUID(), kind, action, data, reason,
        ...(previous && { recordId: previous.id, expectedVersion: previous.version }),
      }),
    );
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
  /** A manager's change to a record as it is now. */
  const act = async (record, action, data = {}, reason) =>
    run(record.kind, action, data, await get(record), "manager-1", reason);
  /** Records the next term of a policy, linked to it. */
  const renew = async (policy, data = {}) =>
    pick(await act(policy, "policy.renew", { ...following, issued: { sourceReference: "Renewal" }, ...data }), "policies");
  /** What the renewals listing a policy say, those that were put away last. */
  const seen = async (policy) =>
    (await list("renewals", "true"))
      .filter((r) => r.data.policyIds.includes(policy.id))
      .map(({ archivedAt, data }) => [archivedAt ? "archived" : data.stage, data.nextAction])
      .sort(([a], [b]) => (a === "archived") - (b === "archived"));
  return { repository, clock, open, service, run, pick, account, add, deal, list, get, lead, act, renew, seen };
}
export const refused = (promise, code) => assert.rejects(promise, (error) => (assert.equal(error.code, code, error.message), true));
/**
 * Runs `first`, and all of `second` just before its nth transaction, or after it when there
 * are fewer. Says whether there was an nth, so a test can go through all of them.
 */
export async function between(repository, n, first, second) {
  const transact = repository.transact.bind(repository);
  let at = 0;
  let inside = false;
  repository.transact = async (...args) => {
    if (!inside && ++at === n) {
      inside = true;
      await second();
      inside = false;
    }
    return transact(...args);
  };
  try {
    await first();
  } finally {
    delete repository.transact;
  }
  if (at < n) await second();
  return at >= n;
}
/** The day renewals of policies ending on this day of July 2027 open, 90 days before. */
export const opens = (day) => new Date(Date.UTC(2027, 6, day - 90)).toISOString().slice(0, 10);
export const july = (day) => `2027-07-${String(day).padStart(2, "0")}`;
