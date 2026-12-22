import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { AmsService } from "../dist/service.js";
import { fileOriginalEmail } from "../dist/correspondence.js";
import { portalBackend } from "./support/portal-backend.mjs";

const pick = (result, kind) => result.records.find((r) => r.kind === kind);
const command = (record, data, action = "renewal.review") => ({
  id: randomUUID(),
  action,
  kind: record.kind,
  recordId: record.id,
  expectedVersion: record.version,
  data,
  reason: "Review the submitted schedule",
});
const assignment = {
  ownerId: "producer",
  dueDate: "2027-01-05",
  nextAction: "Compare equipment schedules",
};
const rejected = (promise, status) =>
  assert.rejects(promise, (e) => e.status === status);

async function setup(t) {
  const backend = await portalBackend();
  t.after(backend.close);
  const { tenant, repository, files, store } = backend;
  const rep = {
    tenantId: tenant,
    userId: "rep",
    role: "member",
    name: "Fixture Rep",
  };
  const producer = { ...rep, userId: "producer", name: "Fixture Producer" };
  const lead = { ...rep, userId: "lead", role: "manager", name: "Fixture Lead" };
  const deps = {
    repository,
    members: async () =>
      [rep, producer, lead].map((a) => ({
        id: a.userId,
        active: true,
        name: a.name,
        role: a.role,
        email: a.userId + "@example.test",
      })),
    now: () => new Date("2026-12-21T12:00:00Z"),
  };
  const service = new AmsService({ ...deps, portalEnabled: () => true });
  const run = (input, actor = rep) => service.execute(actor, input);
  const create = async (kind, data) =>
    pick(await run({ id: randomUUID(), kind, action: "create", data }), kind);
  const account = await create("accounts", { name: "Fictional Workshop", status: "active" });
  const issue = async (account) => {
    const draft = await create("policies", {
      accountId: account.id,
      number: randomUUID(),
      carrier: "Example Mutual",
      line: "Equipment",
      effectiveDate: "2026-02-01",
      expirationDate: "2027-02-01",
      premiumCents: 160000,
    });
    return pick(
      await run(
        command(draft, { sourceReference: "Schedule 1" }, "policy.issue"),
      ),
      "policies",
    );
  };
  const policy = await issue(account);
  const intake = (source, p = policy) => ({
    type: "intake",
    ...assignment,
    source,
    policyId: p.id,
    policyVersion: p.version,
  });
  const person = {
    accountId: account.id,
    name: "Fixture Client",
    email: "client@example.test",
  };
  const token = await backend.session(person, {
    invite: (data) => store.invite(tenant, "rep", data),
    exchange: (token) => store.exchange(token),
  });
  const access = await store.authenticate(token);
  const at = new Date().toISOString(),
    id = randomUUID(),
    body = "Fictional private client message";
  const request = await store.create(tenant, access.id, {
    id,
    accountId: account.id,
    clientName: person.name,
    kind: "message",
    title: "Schedule request",
    body,
    policyId: policy.id,
    status: "open",
    ownerId: null,
    version: 1,
    createdAt: at,
    updatedAt: at,
    messages: [{ id, author: person.name, audience: "client", body, at }],
  });
  const portal = { kind: "portal", id, version: 1 };
  const mail = pick(
    await fileOriginalEmail({
      actor: rep,
      accountId: account.id,
      filing: {
        commandId: randomUUID(),
        expectedVersion: account.version,
        policyId: policy.id,
        direction: "inbound",
        shareWithAgency: true,
      },
      bytes: Buffer.from(
        "From: Sender <sender@example.test>\r\nTo: Desk <desk@example.test>\r\nSubject: Updated schedule\r\n\r\nFictional private email body",
      ),
      filename: "schedule.eml",
      repository,
      files,
      service,
    }),
    "correspondence",
  );
  return {
    account,
    policy,
    portal,
    request,
    rep,
    producer,
    lead,
    access,
    mail: { kind: "mail", id: mail.id, version: mail.version },
    run,
    intake,
    create,
    issue,
    tenant,
    store,
    repository,
    deps,
  };
}

test("Intake creates one review, keeps mail and portal evidence separate, and reopens on a client reply", async (t) => {
  const {
    policy,
    mail,
    portal,
    run,
    intake,
    producer,
    store,
    tenant,
    repository,
    access,
    account,
  } = await setup(t);
  const first = command(policy, intake(mail));
  const result = await run(first);
  const task = pick(result, "tasks");
  let r = pick(result, "renewals");
  assert.equal(task.data.renewalId, r.id);
  assert.equal(task.data.policyId, policy.id);
  assert.equal((await run(first)).replayed, true);
  await rejected(run({ ...first, id: randomUUID() }), 409);
  const step = async (data, actor) => {
    const next = await run(command(r, data), actor);
    r = pick(next, "renewals");
    assert.doesNotMatch(JSON.stringify(next), /Fictional private|Private note/);
    return pick(next, "tasks");
  };
  assert.equal((await step(intake(portal))).id, task.id);
  assert.equal(r.data.premiumReview.intake.length, 2);
  assert.equal(r.data.premiumReview.offers.length, 0);
  const resolve = {
    type: "resolve",
    nextAction: "Check options",
    dueDate: "2027-01-06",
  };
  assert.equal((await step(resolve, producer)).data.status, "done");
  await store.update(
    tenant,
    "rep",
    null,
    portal.id,
    { id: randomUUID(), version: 1, body: "Private note", internal: true },
    "Rep",
  );
  await rejected(run(command(r, intake(portal))), 409);
  assert.equal(await step(intake({ ...portal, version: 2 })), undefined);
  assert.equal(await step(intake(mail)), undefined);
  assert.equal(r.data.premiumReview.status, "reviewed");
  assert.deepEqual(r.data.premiumReview.history.at(-1).source, mail);
  assert.equal(r.data.premiumReview.history.at(-1).type, "duplicate");
  const reply = async (version) =>
    store.update(
      tenant,
      access.id,
      account.id,
      portal.id,
      { version, id: randomUUID(), body: "Fictional private reply" },
      "Client",
    );
  await reply(2);
  await rejected(
    run(command(r, { stage: "lost" }, "renewal.close"), producer),
    409,
  );
  const reopened = await step(intake({ ...portal, version: 3 }));
  assert.equal(reopened.id, task.id);
  assert.equal(reopened.data.status, "open");
  const file = {
    id: randomUUID(),
    messageId: randomUUID(),
    accountId: account.id,
    name: "Revised schedule.pdf",
    bytes: 112,
  };
  const attach = () =>
    store.sendFile(tenant, access.id, account.id, portal.id, file, "Client");
  assert.equal((await attach()).version, 4);
  assert.equal((await attach()).version, 4);
  await rejected(run(command(r, resolve), producer), 409);
  assert.equal(
    (await repository.get(tenant, "tasks", task.id)).version,
    reopened.version,
  );
  assert.equal((await step(intake({ ...portal, version: 4 }))).id, task.id);
  assert.equal(r.data.premiumReview.intake[1].clientMessageId, file.messageId);
  assert.equal((await step(resolve, producer)).data.status, "done");
  assert.equal(
    (await repository.list(tenant, "tasks", { limit: 10 })).items.length,
    1,
  );
  assert.equal(
    (await repository.list(tenant, "renewals", { limit: 10 })).items.length,
    1,
  );
  const original = await store.conversation(tenant, portal.id);
  assert.equal(original.version, 4);
  assert.equal(original.ownerId, null);
  assert.equal(original.status, "open");
  assert.equal(
    pick(
      await run(command(r, { stage: "lost" }, "renewal.close"), producer),
      "renewals",
    ).data.stage,
    "lost",
  );
});

test("Intake rejects stale, unrelated, duplicate-case and unauthorized links without creating partial work", async (t) => {
  const {
    policy,
    rep,
    mail,
    portal,
    account,
    run,
    intake,
    create,
    issue,
    tenant,
    repository,
    deps,
  } = await setup(t);
  const other = await issue(await create("accounts", { name: "Example Mill" }));
  const sibling = await issue(account);
  for (const source of [mail, portal]) {
    await rejected(run(command(other, intake(source, other))), 404);
    await rejected(run(command(sibling, intake(source, sibling))), 404);
    await rejected(
      run(command(policy, intake({ ...source, id: randomUUID() }))),
      404,
    );
    await rejected(
      run(command(policy, intake(source)), { ...rep, tenantId: "unrelated" }),
      404,
    );
    await rejected(
      run(command(policy, intake(source)), { ...rep, role: "viewer" }),
      403,
    );
    await rejected(
      run(command(policy, intake(source)), { ...rep, role: "accountant" }),
      403,
    );
  }
  await rejected(
    new AmsService(deps).execute(rep, command(policy, intake(portal))),
    403,
  );
  await rejected(
    run(command(policy, intake({ ...mail, version: "old" }))),
    409,
  );
  await rejected(
    run(command(policy, { ...intake(mail), ownerId: "inactive" })),
    422,
  );
  // Each client's policies opened one renewal. None of them took this evidence.
  const opened = (await repository.list(tenant, "renewals", { limit: 10 })).items;
  assert.deepEqual(opened.map((r) => r.data.policyIds.length).sort(), [1, 2]);
  assert.ok(opened.every((r) => !r.data.premiumReview));
  assert.equal(
    (await repository.list(tenant, "tasks", { limit: 10 })).items.length,
    0,
  );
  const result = await run(command(policy, intake(mail)));
  const r = pick(result, "renewals");
  const another = await create("renewals", {
    accountId: account.id,
    policyIds: [policy.id],
    title: "Other case",
    expirationDate: policy.data.expirationDate,
  });
  await rejected(run(command(another, intake(mail))), 409);
  await rejected(
    run(
      command(
        r,
        { premiumReview: { ...r.data.premiumReview, intake: [] } },
        "update",
      ),
    ),
    409,
  );
  assert.equal(
    (await repository.list(tenant, "tasks", { limit: 10 })).items.length,
    1,
  );
});

const resolve = {
  type: "resolve",
  nextAction: "Check options",
  dueDate: "2027-01-06",
};
const lose = (r) => command(r, { stage: "lost" }, "renewal.close");
const blocked = (promise, code, text) =>
  assert.rejects(promise, (e) => {
    assert.equal(e.status, 409);
    assert.equal(e.code, code);
    if (text) assert.match(e.message, text);
    assert.doesNotMatch(e.message, /Fictional private/);
    return true;
  });

/** A reviewed renewal with one linked portal conversation and its follow-up done. */
async function reviewed(t) {
  const f = await setup(t);
  const created = await f.run(command(f.policy, f.intake(f.portal)));
  const task = pick(created, "tasks");
  const done = await f.run(command(pick(created, "renewals"), resolve), f.producer);
  assert.equal(pick(done, "tasks").data.status, "done");
  const fresh = () => f.repository.get(f.tenant, "renewals", pick(created, "renewals").id);
  const reply = (version) =>
    f.store.update(
      f.tenant,
      f.access.id,
      f.account.id,
      f.portal.id,
      { version, id: randomUUID(), body: "Fictional private reply" },
      "Client",
    );
  const offline = new AmsService({ ...f.deps, portalEnabled: () => false });
  // Accounts consolidated before the safeguard existed: the open-renewal check finds nothing.
  const unguarded = new AmsService({
    ...f.deps,
    portalEnabled: () => true,
    repository: new Proxy(f.repository, {
      get(target, name) {
        if (name === "list")
          return (tenant, kind, options) =>
            kind === "renewals"
              ? { items: [], nextCursor: null }
              : target.list(tenant, kind, options);
        const value = target[name];
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  });
  const consolidate = async (service) => {
    const target = await f.create("accounts", { name: "Fictional successor" });
    const source = await f.repository.get(f.tenant, "accounts", f.account.id);
    const input = command(
      source,
      { targetId: target.id, targetVersion: target.version },
      "account.consolidate",
    );
    return service ? service.execute(f.lead, input) : f.run(input, f.lead);
  };
  return { ...f, task, fresh, reply, offline, unguarded, consolidate };
}

test("A reviewed renewal still closes after the portal is turned off or its account was consolidated", async (t) => {
  for (const change of ["portal off", "consolidated"]) {
    const f = await reviewed(t);
    if (change === "consolidated") await f.consolidate(f.unguarded);
    const service = change === "portal off" ? f.offline : undefined;
    const input = lose(await f.fresh());
    const closed = service
      ? await service.execute(f.producer, input)
      : await f.run(input, f.producer);
    assert.equal(pick(closed, "renewals").data.stage, "lost", change);
    assert.equal((await f.fresh()).data.premiumReview.status, "reviewed");
  }
});

test("Consolidation stops while an open renewal relies on the duplicate's portal conversation", async (t) => {
  const f = await reviewed(t);
  await blocked(
    f.consolidate(),
    "open_portal_renewal",
    /Fictional Workshop has an open renewal .*owned by Fixture Producer.*Record the renewal outcome first/,
  );
  const account = await f.repository.get(f.tenant, "accounts", f.account.id);
  assert.equal(account.data.consolidation, null);
  await f.run(lose(await f.fresh()), f.producer);
  await f.consolidate();
  assert.ok(
    (await f.repository.get(f.tenant, "accounts", f.account.id)).data
      .consolidation,
  );
});

test("An unreviewed reply on a conversation staff cannot open holds the renewal until a manager records how it was handled", async (t) => {
  const f = await reviewed(t);
  await f.reply(1);
  await f.consolidate(f.unguarded);
  let r = await f.fresh();
  await blocked(
    f.run(lose(r), f.producer),
    "renewal_source_unavailable",
    /before this account was consolidated.*Fixture Lead.*record how it was handled/,
  );
  // The case is still open for the renewal report, and the reply is not offered to the successor.
  assert.equal((await f.fresh()).data.stage, "review");
  await rejected(f.run(command(r, f.intake({ ...f.portal, version: 2 }))), 404);
  await rejected(f.run(command(r, { type: "reconcile" }), f.producer), 403);
  await rejected(
    f.run({ ...command(r, { type: "reconcile" }), reason: " " }, f.lead),
    422,
  );
  const noted = await f.run(
    { ...command(r, { type: "reconcile" }), reason: "Client confirmed the schedule by phone" },
    f.lead,
  );
  r = pick(noted, "renewals");
  assert.equal(noted.records.length, 1);
  assert.doesNotMatch(JSON.stringify(noted), /Fictional private/);
  const review = r.data.premiumReview;
  assert.equal(review.status, "reviewed");
  assert.equal(review.taskId, f.task.id);
  assert.equal(review.intake[0].reconciled.by, "lead");
  assert.deepEqual(
    review.history.map((e) => e.type),
    ["intake", "resolve", "reconcile"],
  );
  assert.equal(review.history.at(-1).reason, "Client confirmed the schedule by phone");
  await blocked(f.run(command(r, { type: "reconcile" }), f.lead), "renewal_review");
  assert.equal(
    pick(await f.run(lose(r), f.producer), "renewals").data.stage,
    "lost",
  );
  assert.equal(
    (await f.repository.get(f.tenant, "tasks", f.task.id)).data.status,
    "done",
  );
  assert.equal(
    (await f.repository.list(f.tenant, "tasks", { limit: 10 })).items.length,
    1,
  );
});

test("With the portal off a waiting reply blocks closure; restored access reuses the same follow-up", async (t) => {
  const f = await reviewed(t);
  await f.reply(1);
  let r = await f.fresh();
  await blocked(
    f.offline.execute(f.producer, lose(r)),
    "renewal_source_unavailable",
    /client portal is not available to you.*Fixture Lead.*restore portal access/,
  );
  // While staff can open the conversation, a manager's note is not a substitute for reviewing it.
  await blocked(f.run(command(r, { type: "reconcile" }), f.lead), "renewal_review", /link the new portal message/);
  await blocked(f.run(lose(r), f.producer), "renewal_review", /A client replied/);
  const linked = await f.run(command(r, f.intake({ ...f.portal, version: 2 })));
  assert.equal(pick(linked, "tasks").id, f.task.id);
  assert.equal(pick(linked, "tasks").data.status, "open");
  r = pick(await f.run(command(pick(linked, "renewals"), resolve), f.producer), "renewals");
  assert.equal(
    pick(await f.offline.execute(f.producer, lose(r)), "renewals").data.stage,
    "lost",
  );
});

test("The final marketing step applies the same reply check when the conversation cannot be opened", async (t) => {
  const f = await reviewed(t);
  let r = await f.fresh();
  const market = (data, service) => {
    const input = command(r, data, "renewal.market");
    return service ? service.execute(f.producer, input) : f.run(input, f.producer);
  };
  const started = await market({
    type: "start",
    policyId: f.policy.id,
    policyVersion: f.policy.version,
    producerId: "producer",
    dueDate: "2027-01-06",
    markets: ["Example Mutual"],
  });
  r = pick(started, "renewals");
  const loss = pick(
    await f.run(
      command(
        pick(started, "opportunities"),
        { stage: "lost", followUp: { mode: "do_not_contact" } },
        "opportunity.close",
      ),
      f.producer,
    ),
    "opportunities",
  );
  r = await f.fresh();
  const finish = {
    type: "finish",
    reviewed: true,
    terms: [
      { policyId: f.policy.id, opportunityVersion: loss.version, replacementVersion: null },
    ],
  };
  await f.reply(1);
  await blocked(market(finish, f.offline), "renewal_source_unavailable");
  assert.equal((await f.fresh()).data.stage, r.data.stage);
  r = pick(
    await f.offline.execute(f.lead, {
      ...command(r, { type: "reconcile" }),
      reason: "Reply printed and filed before the portal was retired",
    }),
    "renewals",
  );
  const closed = pick(await market(finish, f.offline), "renewals");
  assert.equal(closed.data.stage, "lost");
  assert.equal(closed.data.premiumReview.history.at(-1).type, "reconcile");
});
