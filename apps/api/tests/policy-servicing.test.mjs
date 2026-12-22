import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AmsService } from "../dist/service.js";
import { openRepository } from "./support/backend.mjs";

const actor = {
  userId: "producer",
  tenantId: "example",
  role: "member",
  name: "Fixture producer",
};
const day = "2027-04-10",
  later = "2027-04-15";
const assign = { ownerId: "service", dueDate: day };
const delivery = { type: "delivery", ...assign };
const event = { occurredOn: day, reference: "Receipt 34", confirmed: true };
const destination = { recipient: "Example studio", method: "portal" };
const deliver = {
  ...event,
  ...destination,
  type: "deliver",
  copy: { source: "external", reference: "Policy copy P1" },
};
const request = {
  ...assign,
  type: "endorsement",
  requestedBy: "Fixture owner",
  receivedOn: day,
  reference: "Instructions 24",
  change: "Add a scheduled lathe",
  effectiveDate: day,
};
const submit = {
  type: "submit",
  ...event,
  ...destination,
  recipient: "Example desk",
  followUpOn: later,
};
const change = {
  sourceReference: "Change E-24",
  premiumDeltaCents: 8000,
  effectiveDate: day,
};
const resolve = (outcome) => ({
  type: "resolve",
  outcome,
  explanation: "Verified with the issuing desk",
  ...event,
});
const link = (r) => ({ id: r.id, version: r.version });
const check = (p, code) => assert.rejects(p, (e) => e.code === code);
const find = (res, kind) => res.records.find((r) => r.kind === kind);
const command = (r, action, data) => ({
  id: randomUUID(),
  action,
  kind: r.kind,
  recordId: r.id,
  expectedVersion: r.version,
  data,
  reason: "Fictional service test",
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ams-servicing-"));
  const db = openRepository(join(dir, "test.sqlite"));
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  let now = day;
  const api = new AmsService({
    repository: db,
    now: () => new Date(now + "T15:00:00Z"),
    members: async () =>
      ["producer", "service", "viewer", "former"].map((id) => ({
        id,
        name: id,
        email: id + "@example.test",
        role: id === "viewer" ? "viewer" : "member",
        active: id !== "former",
      })),
  });
  const send = (input, user = actor) => api.execute(user, input);
  const create = async (kind, data) =>
    (await send({ kind, id: randomUUID(), action: "create", data })).records[0];
  const account = await create("accounts", { name: "Example Studio" });
  const policy = async (accountId = account.id) => {
    const draft = await create("policies", {
      accountId,
      number: randomUUID(),
      carrier: "Fictional seller",
      line: "Equipment",
      effectiveDate: "2027-01-01",
      expirationDate: "2028-01-01",
      premiumCents: 100000,
      commissionBps: 1000,
    });
    return (
      await send(
        command(draft, "policy.issue", { sourceReference: "Declarations 24" }),
      )
    ).records[0];
  };
  const p = await policy();
  const start = async (data, term = p) =>
    (await send(command(term, "policy.service", data))).records[0];
  const progress = async (r, event, term = p) =>
    (
      await send(
        command(r, "service.progress", { policyVersion: term.version, event }),
      )
    ).records[0];
  const endorse = (s, patch = {}, term = p) =>
    send(
      command(term, "policy.endorse", {
        ...change,
        serviceRequest: { ...link(s), reviewed: true },
        ...patch,
      }),
    );
  const get = (r) => db.get(actor.tenantId, r.kind, r.id);
  const file = async (category, term = p) =>
    (
      await api.createDocument(actor, {
        kind: "documents",
        action: "create",
        id: randomUUID(),
        data: {
          accountId: term.data.accountId,
          policyId: term.id,
          name: "Issued copy.pdf",
          mediaType: "application/pdf",
          bytes: 64,
          sha256: "a".repeat(64),
          storageKey: randomUUID(),
          category,
        },
      })
    ).records[0];
  return {
    p,
    db,
    get,
    policy,
    send,
    start,
    progress,
    create,
    endorse,
    file,
    advance: () => {
      now = later;
    },
  };
}
test("policy delivery is a single handoff, gated by linked requirements, with versioned evidence and safe replay", async (t) => {
  const f = await fixture(t);
  const input = command(f.p, "policy.service", delivery);
  const first = (await f.send(input)).records[0];
  assert.equal(first.data.status, "open");
  assert.equal((await f.send(input)).replayed, true);
  await check(f.start(delivery), "servicing_state");
  await check(
    f.start({ ...delivery, previous: link(first) }),
    "invalid_servicing",
  );
  const hold = {
    type: "requirement",
    ...assign,
    title: "Signed schedule",
    blocks: link(first),
  };
  const item = await f.start(hold);
  const current = await f.get(first);
  assert.deepEqual(current.data.postBind.blockingIds, [item.id]);
  await check(f.start(hold), "stale_record");
  await check(f.progress(first, deliver), "stale_record");
  await check(f.progress(current, deliver), "servicing_state");
  await check(f.progress(current, resolve("not_required")), "servicing_state");
  await check(f.progress(item, resolve("withdrawn")), "servicing_state");
  await check(
    f.progress(item, { ...resolve("waived"), explanation: " " }),
    "invalid_request",
  );
  const waived = await f.progress(item, resolve("waived"));
  assert.equal(waived.data.postBind.closure.outcome, "waived");
  await check(
    f.progress(current, { ...deliver, occurredOn: "2027-04-09" }),
    "invalid_servicing",
  );
  await check(
    f.progress(current, { ...deliver, confirmed: false }),
    "invalid_request",
  );
  const done = await f.progress(current, deliver);
  assert.equal(done.data.status, "completed");
  assert.equal(done.data.postBind.closure.by, actor.userId);
  assert.equal(done.data.postBind.closure.policyVersion, f.p.version);
  assert.equal(done.data.postBind.closure.copy.reference, "Policy copy P1");
  await check(f.progress(done, deliver), "servicing_state");
  const more = { ...delivery, previous: link(done) };
  assert.equal((await f.start(more)).data.postBind.previousId, first.id);
  await check(f.start(more), "servicing_state");
  assert.deepEqual(await f.get(f.p), f.p);
});
test("a delivery can pick up earlier requirements atomically and rejects duplicates and stale or unrelated items", async (t) => {
  const f = await fixture(t);
  const requirement = {
    type: "requirement",
    ...assign,
    title: "Revised schedule",
  };
  const first = await f.start(requirement);
  const second = await f.start({ ...requirement, title: "Signed form" });
  const plan = (item) =>
    f.start({ ...delivery, prerequisites: [link(first), link(item)] });
  await check(plan(first), "invalid_servicing");
  await check(
    plan(await f.start(requirement, await f.policy())),
    "invalid_servicing",
  );
  await check(plan(await f.start(request)), "invalid_servicing");
  const updated = await f.progress(second, {
    type: "followUp",
    ...assign,
    nextAction: "Check wording",
    status: "waiting",
  });
  await check(plan(second), "stale_record");
  assert.deepEqual(await f.get(first), first);
  const current = await plan(updated);
  assert.deepEqual(current.data.postBind.blockingIds, [first.id, second.id]);
  for (const item of [first, second]) {
    const linked = await f.get(item);
    assert.equal(linked.data.postBind.blocksId, current.id);
    await check(f.progress(current, deliver), "servicing_state");
    await f.progress(linked, resolve("satisfied"));
  }
  assert.equal((await f.progress(current, deliver)).data.status, "completed");
});
test("servicing checks roles, tenant, ownership, drafts and linked document identity before accepting delivery", async (t) => {
  const f = await fixture(t);
  const input = command(f.p, "policy.service", delivery);
  for (const role of ["viewer", "accountant"])
    await check(f.send(input, { ...actor, role }), "permission_denied");
  await check(f.send(input, { ...actor, tenantId: "other" }), "not_found");
  for (const ownerId of ["viewer", "former", "unknown"])
    await check(f.start({ ...delivery, ownerId }), "invalid_servicing");
  const draft = await f.db.revision(actor.tenantId, "policies", f.p.id, 1);
  const newDraft = await f.create("policies", {
    ...draft.data,
    number: "Other draft",
  });
  await check(f.start(delivery, newDraft), "servicing_state");
  const first = await f.start(delivery);
  const other = await f.policy();
  await check(
    f.start({ ...delivery, previous: link(first) }, other),
    "invalid_servicing",
  );
  const file = await f.file("policy");
  const otherAccount = await f.create("accounts", { name: "Unrelated studio" });
  const wrong = await f.policy(otherAccount.id);
  const copyOf = (doc) => ({
    ...deliver,
    copy: { source: "document", documentId: doc.id, sha256: doc.data.sha256 },
  });
  for (const doc of [
    await f.file("policy", other),
    await f.file("policy", wrong),
    await f.file("billing"),
    { ...file, data: { sha256: "b".repeat(64) } },
  ]) {
    await check(f.progress(first, copyOf(doc)), "invalid_servicing");
  }
  const done = await f.progress(first, copyOf(file));
  assert.deepEqual(done.data.documentIds, [file.id]);
  assert.equal(done.data.postBind.closure.copy.sha256, file.data.sha256);
});
test("ordinary commands cannot fabricate, overwrite, archive or shortcut a servicing outcome", async (t) => {
  const f = await fixture(t);
  const s = await f.start(delivery);
  await check(f.create("services", s.data), "servicing_required");
  await check(
    f.send(command(s, "update", { ownerId: actor.userId })),
    "servicing_required",
  );
  await check(
    f.send(command(s, "archive", {}), { ...actor, role: "admin" }),
    "servicing_required",
  );
  await check(
    f.send(command(s, "service.complete", { resolution: "Done" })),
    "servicing_required",
  );
  const untracked = await f.create("services", {
    accountId: f.p.data.accountId,
    title: "Ordinary request",
    type: "general",
    ...assign,
  });
  await check(
    f.send(command(untracked, "update", { postBind: s.data.postBind })),
    "servicing_required",
  );
  await check(f.progress(untracked, deliver), "servicing_required");
  assert.equal(
    (
      await f.send(
        command(untracked, "service.complete", { resolution: "Handled" }),
      )
    ).records[0].data.status,
    "completed",
  );
  const next = await f.progress(s, {
    type: "followUp",
    dueDate: later,
    ownerId: actor.userId,
    status: "waiting",
    nextAction: "Wait for updated copy",
  });
  assert.equal(next.data.ownerId, actor.userId);
  assert.equal(next.data.status, "waiting");
  assert.equal(next.data.postBind.nextAction, "Wait for updated copy");
  assert.equal(
    (await f.progress(next, resolve("not_required"))).data.postBind.closure
      .outcome,
    "not_required",
  );
});
test("an endorsement request needs a submitted reference and reviewed carrier evidence before issuance and delivery", async (t) => {
  const f = await fixture(t);
  await check(
    f.start({ ...request, effectiveDate: "2028-01-01" }),
    "invalid_servicing",
  );
  const initial = await f.start(request);
  await check(f.endorse(initial), "servicing_state");
  await check(f.progress(initial, resolve("declined")), "servicing_state");
  await check(
    f.progress(initial, { ...submit, occurredOn: later }),
    "invalid_servicing",
  );
  const sent = await f.progress(initial, submit);
  assert.equal(sent.data.postBind.submitted.reference, event.reference);
  await check(f.progress(sent, submit), "servicing_state");
  await check(f.progress(sent, deliver), "servicing_state");
  await check(
    f.endorse(sent, { serviceRequest: { ...link(sent), reviewed: false } }),
    "invalid_request",
  );
  await check(
    f.endorse(sent, { effectiveDate: "2027-04-09" }),
    "invalid_servicing",
  );
  await check(f.endorse(initial), "stale_record");
  await check(f.endorse(sent, {}, await f.policy()), "invalid_servicing");
  assert.deepEqual(await f.get(f.p), f.p);
  const result = await f.endorse(sent);
  const term = find(result, "policies");
  const pending = find(result, "services");
  assert.equal(term.data.premiumCents, 108000);
  assert.equal(find(result, "commissions").data.expectedCents, 800);
  assert.equal(pending.data.postBind.issuance.appliedRevision, term.revision);
  assert.equal(pending.data.status, "in_progress");
  await check(f.progress(pending, deliver), "stale_record");
  await check(
    f.progress(pending, resolve("declined"), term),
    "servicing_state",
  );
  await check(f.endorse(pending, {}, term), "servicing_state");
  const done = await f.progress(pending, deliver, term);
  assert.equal(done.data.status, "completed");
  assert.equal(done.data.postBind.closure.policyRevision, term.revision);
  const rejected = await f.progress(await f.start(request, term), submit, term);
  assert.equal(
    (await f.progress(rejected, resolve("declined"), term)).data.status,
    "completed",
  );
  assert.deepEqual(await f.get(term), term);
});
test("future endorsements retain the request across withdrawal, review and application without early completion", async (t) => {
  const f = await fixture(t);
  const s = await f.progress(
    await f.start({ ...request, effectiveDate: later }),
    submit,
  );
  const result = await f.endorse(s, { effectiveDate: later });
  const plan = find(result, "policychanges");
  const service = find(result, "services");
  assert.equal(plan.data.serviceId, s.id);
  assert.equal(service.data.postBind.issuance.scheduledId, plan.id);
  assert.deepEqual(await f.get(f.p), f.p);
  await check(f.progress(service, deliver), "servicing_state");
  await check(f.progress(service, resolve("not_required")), "servicing_state");
  const withdrawn = await f.send(command(plan, "policyChange.withdraw", {}));
  const again = find(withdrawn, "services");
  assert.equal(again.data.status, "waiting");
  assert.equal(again.data.postBind.issuance, undefined);
  const second = await f.endorse(again, { effectiveDate: later });
  const scheduled = find(second, "policychanges");
  const review = await f.send(
    command(scheduled, "policyChange.review", {
      reviewed: true,
      policyVersion: f.p.version,
    }),
  );
  f.advance();
  const applied = await f.send(
    command(find(review, "policychanges"), "policyChange.apply", {}),
  );
  const ready = find(applied, "services");
  assert.equal(
    ready.data.postBind.issuance.appliedRevision,
    find(applied, "policies").revision,
  );
  assert.equal(ready.data.status, "in_progress");
  assert.equal(ready.data.dueDate, later);
});
test("renewal prep takes the expiration from the current term and creates one review without a replacement", async (t) => {
  const f = await fixture(t);
  const review = {
    type: "renewal",
    ...assign,
    dueDate: "2027-10-03",
    nextAction: "Review changes and loss history",
    notes: "Check exposures",
  };
  await check(
    f.start({ ...review, dueDate: "2028-01-01" }),
    "invalid_servicing",
  );
  const r = await f.start(review);
  assert.equal(r.kind, "renewals");
  assert.deepEqual(r.data.policyIds, [f.p.id]);
  assert.deepEqual(r.data.replacementPolicyIds, []);
  assert.equal(r.data.expirationDate, f.p.data.expirationDate);
  assert.equal(r.data.followUpDate, review.dueDate);
  assert.equal(r.data.stage, "review");
  await check(f.start(review), "servicing_state");
  const other = await f.policy();
  await check(
    f.start({ ...review, alsoPolicyIds: [other.id] }),
    "servicing_state",
  );
  const expanded = await f.send(
    command(r, "update", { policyIds: [f.p.id, other.id] }),
  );
  assert.equal(expanded.records[0].data.policyIds.length, 2);
  await check(
    f.send(command(expanded.records[0], "update", { findings: [{ policyId: f.p.id, nextPolicyId: null, review: true, text: "Mine" }] })),
    "server_owned_field",
  );
  // A policy taken off a renewal can be planned on its own.
  await f.send(command(expanded.records[0], "update", { policyIds: [other.id] }));
  assert.notEqual((await f.start(review)).id, r.id);
  assert.deepEqual(await f.get(f.p), f.p);
});
