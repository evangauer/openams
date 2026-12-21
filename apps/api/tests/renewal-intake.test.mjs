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
  const deps = {
    repository,
    members: async () =>
      [rep, producer].map((a) => ({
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
  const account = await create("accounts", { name: "Fictional Workshop" });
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
  assert.equal(
    (await repository.list(tenant, "renewals", { limit: 10 })).items.length,
    0,
  );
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
