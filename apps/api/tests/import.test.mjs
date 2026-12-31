import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { openRepository } from "./support/backend.mjs";
import { AmsService } from "../dist/service.js";
import { planImport, applyImport } from "../dist/import.js";
import { AmsError } from "../dist/repository.js";
import { AmsListSchema } from "@openams/contracts";
const actor = {
  tenantId: "fixture-agency",
  userId: "admin",
  role: "admin",
  name: "Fixture admin",
};
test("migration review is read-only, rejects invalid batches and retries without overwriting existing records", async (t) => {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const service = new AmsService({ repository, members: async () => [] });
  const input = {
    source: "Legacy fixture",
    kind: "accounts",
    rows: [
      { externalId: "ACC-1", name: "First fixture" },
      { externalId: "ACC-2", name: "Second fixture" },
    ],
  };
  const plan = await planImport(actor, input, repository);
  assert.equal(plan.ready, 2);
  assert.equal((await repository.history(actor.tenantId)).items.length, 0);
  const invalid = {
    ...input,
    rows: [...input.rows, { externalId: "ACC-2", name: "Duplicate" }],
  };
  const invalidPlan = await planImport(actor, invalid, repository);
  assert.equal(invalidPlan.errors, 1);
  await assert.rejects(
    applyImport(actor, invalid, repository, service, invalidPlan.fingerprint),
    (e) => e.code === "import_invalid",
  );
  assert.equal((await repository.history(actor.tenantId)).items.length, 0);
  await assert.rejects(
    applyImport(actor, input, repository, service, "wrong"),
    (e) => e.code === "import_changed",
  );
  const applied = await applyImport(
    actor,
    input,
    repository,
    service,
    plan.fingerprint,
  );
  assert.equal(applied.created, 2);
  assert.equal(applied.complete, true);
  const again = await applyImport(
    actor,
    input,
    repository,
    service,
    plan.fingerprint,
  );
  assert.equal(again.created, 0);
  assert.equal(again.existing, 2);
  const changed = {
    ...input,
    rows: [{ ...input.rows[0], name: "Should not overwrite" }],
  };
  const changedPlan = await planImport(actor, changed, repository);
  assert.equal(changedPlan.existing, 1);
  await applyImport(
    actor,
    changed,
    repository,
    service,
    changedPlan.fingerprint,
  );
  assert.equal(
    (
      await repository.get(
        actor.tenantId,
        "accounts",
        applied.outcomes[0].recordId,
      )
    ).data.name,
    "First fixture",
  );
  const policyInput = {
    source: "Legacy fixture",
    kind: "policies",
    rows: [
      {
        accountExternalId: "ACC-1",
        number: "GL-001",
        line: "General liability",
        carrier: "Example Carrier",
        effectiveDate: "2026-01-01",
        expirationDate: "2027-01-01",
        premiumCents: 123456,
      },
    ],
  };
  const policyPlan = await planImport(actor, policyInput, repository);
  assert.equal(policyPlan.premiumCents, 123456);
  assert.equal(policyPlan.ready, 1);
  const imported = await applyImport(
    actor,
    policyInput,
    repository,
    service,
    policyPlan.fingerprint,
  );
  assert.equal(imported.created, 1);
  const policy = await repository.get(
    actor.tenantId,
    "policies",
    imported.outcomes[0].recordId,
  );
  assert.equal(policy.data.status, "draft");
  const matching = await planImport(actor, policyInput, repository);
  assert.equal(matching.existing, 1);
  const different = { ...policyInput, rows: [{ ...policyInput.rows[0], premiumCents: 123455 }] };
  const conflict = await planImport(actor, different, repository);
  assert.equal(conflict.errors, 1);
  assert.match(conflict.rows[0].message, /different premium/);
  await assert.rejects(
    applyImport(actor, different, repository, service, conflict.fingerprint),
    (error) => error.code === "import_invalid",
  );
  assert.equal(policy.data.accountId, applied.outcomes[0].recordId);
  await assert.rejects(
    planImport({ ...actor, role: "member" }, input, repository),
    (e) => e.code === "manager_required",
  );
  const crossTenant = await planImport(
    { ...actor, tenantId: "other" },
    policyInput,
    repository,
  );
  assert.equal(crossTenant.errors, 1);
});

for (const adapter of ["sqlite"])
  test(`${adapter}: attributed history migration resolves links, resumes partial batches and protects source identities`, async (t) => {
    const repository =
      openRepository(":memory:");
    if (adapter === "sqlite") t.after(() => repository.close());
    const service = new AmsService({
      repository,
      members: async () => [],
      now: () => new Date("2026-11-06T12:00:00Z"),
    });
    const source = "NowCerts fictional extract";
    const apply = async (kind, rows, target = service) => {
      const input = { source, kind, rows };
      const plan = await planImport(actor, input, repository);
      assert.equal(plan.errors, 0, JSON.stringify(plan.rows));
      return applyImport(actor, input, repository, target, plan.fingerprint);
    };
    const accounts = await apply("accounts", [
      { externalId: "A", name: "Account A" },
      { externalId: "B", name: "Account B" },
    ]);
    const accountId = accounts.outcomes[0].recordId;
    const terms = await apply("policies", [
      {
        accountExternalId: "A",
        number: "P",
        line: "GL",
        carrier: "Fixture",
        effectiveDate: "2026-01-01",
        expirationDate: "2027-01-01",
        premiumCents: 100000,
      },
    ]);
    const policyId = terms.outcomes[0].recordId;
    const origin = {
      externalId: "external-1",
      accountExternalId: "A",
      sourceCreatedAt: "2024-01-10T10:00:00-06:00",
      sourceAuthor: "Historical author",
    };
    const policy = {
      policyNumber: "P",
      policyCarrier: "Fixture",
      policyEffectiveDate: "2026-01-01",
    };
    const fixtures = {
      contacts: { name: "Jordan", email: "jordan@example.test", primary: true },
      exposures: {
        name: "Workshop",
        kind: "location",
        values: { squareFeet: 5000, sprinklered: true },
      },
      notes: {
        body: "Original call, including historical facts.",
        occurredAt: "2024-01-10T16:00:00Z",
        category: "call",
        ...policy,
      },
      tasks: {
        title: "Collect updated payroll",
        dueDate: "2026-12-01",
        ...policy,
      },
    };
    for (const [kind, fields] of Object.entries(fixtures)) {
      const rows = [
        { ...origin, ...fields },
        { ...origin, ...fields, externalId: "external-2" },
      ];
      let calls = 0;
      const interrupted = {
        // The first row is saved. Nobody hears back about the second.
        saveImport: async (as, set) => {
          if (++calls === 1)
            throw new AmsError(409, "fixture_refusal", "Refused together");
          if (calls === 3) throw new Error("Simulated process interruption");
          return service.saveImport(as, set);
        },
      };
      const first = await apply(kind, rows, interrupted);
      assert.equal(first.complete, false);
      assert.equal(first.stopped, true);
      assert.equal(first.created, 1);
      assert.equal(first.errors, 1);
      const resumed = await apply(kind, rows);
      assert.equal(resumed.complete, true);
      assert.equal(resumed.existing, 1);
      assert.equal(resumed.created, 1);
      const record = await repository.get(
        actor.tenantId,
        kind,
        first.outcomes[0].recordId,
      );
      assert.equal(record.data.importOrigin.externalId, origin.externalId);
      assert.equal(
        record.data.importOrigin.sourceCreatedAt,
        origin.sourceCreatedAt,
      );
      assert.equal(record.data.importOrigin.sourceAuthor, origin.sourceAuthor);
      assert.equal(record.createdBy, actor.userId);
      assert.equal(record.createdAt, "2026-11-06T12:00:00.000Z");
      assert.equal(record.data.accountId, accountId);
      if (["notes", "tasks"].includes(kind))
        assert.equal(record.data.policyId, policyId);
      const changed = rows
        .map((row) => ({ ...row, sourceAuthor: "Changed source" }))
        .reverse();
      const repeated = await apply(kind, changed);
      assert.equal(repeated.created, 0);
      assert.equal(repeated.existing, 2);
      if (kind === "exposures") {
        const replay = await apply(kind, [
          { ...rows[0], values: { sprinklered: true, squareFeet: 5000 } },
          { ...rows[1], values: undefined },
        ]);
        assert.equal(replay.existing, 2);
        const conflict = await planImport(
          actor,
          {
            source,
            kind,
            rows: [{ ...rows[0], values: { ...fields.values, squareFeet: 7000 } }],
          },
          repository,
        );
        assert.equal(conflict.errors, 1);
        assert.equal(conflict.existing, 0);
        assert.match(conflict.rows[0].message, /different values/);
      }
      assert.equal(
        (await repository.get(actor.tenantId, kind, record.id)).version,
        record.version,
      );
      const badMapping = await planImport(
        actor,
        {
          source,
          kind,
          rows: [
            {
              ...rows[0],
              ...(["notes", "tasks"].includes(kind)
                ? {
                    policyNumber: "",
                    policyCarrier: "",
                    policyEffectiveDate: "",
                  }
                : {}),
              accountExternalId: "B",
            },
          ],
        },
        repository,
      );
      assert.equal(badMapping.errors, 1);
      assert.match(badMapping.rows[0].message, /another account/);
      const injected = {
        id: randomUUID(),
        kind,
        action: "create",
        data: record.data,
        reason: "Bypass review",
      };
      await assert.rejects(
        service.execute(actor, injected),
        (e) => e.code === "reviewed_import_required",
      );
      await assert.rejects(
        service.saveImport({ ...actor, role: "member" }, [injected]),
        (e) => e.code === "manager_required",
      );
      await assert.rejects(
        service.saveImport(actor, [injected]),
        (e) => e.code === "duplicate_record",
      );
      for (const rows of [
        [],
        [{ ...injected, action: "update" }],
        [{ ...injected, data: { ...record.data, importOrigin: null } }],
        [{ ...injected, kind: "invoices" }],
        Array.from({ length: 51 }, () => ({ ...injected, id: randomUUID() })),
      ])
        await assert.rejects(
          service.saveImport(actor, rows),
          (e) => e.code === "invalid_import",
        );
      if (kind === "contacts") {
        await assert.rejects(
          service.execute(actor, {
            ...injected,
            id: randomUUID(),
            action: "update",
            recordId: record.id,
            expectedVersion: record.version,
            data: { importOrigin: null },
          }),
          (e) => e.code === "immutable_field",
        );
        const updated = await service.execute(actor, {
          ...injected,
          id: randomUUID(),
          action: "update",
          recordId: record.id,
          expectedVersion: record.version,
          data: { phone: "555-0101" },
        });
        assert.deepEqual(
          updated.records[0].data.importOrigin,
          record.data.importOrigin,
        );
      }
      assert.equal(
        (await repository.list(actor.tenantId, kind, AmsListSchema.parse({})))
          .items.length,
        2,
      );
    }
    const invalid = await planImport(
      actor,
      {
        source,
        kind: "notes",
        rows: [{ ...origin, ...fixtures.notes, policyCarrier: "Wrong" }],
      },
      repository,
    );
    assert.equal(invalid.errors, 1);
    assert.match(invalid.rows[0].message, /matching policy/);
    const closed = await planImport(
      actor,
      {
        source,
        kind: "tasks",
        rows: [{ ...origin, ...fixtures.tasks, status: "done" }],
      },
      repository,
    );
    assert.equal(closed.errors, 1);
    const crossTenant = await planImport(
      { ...actor, tenantId: "another" },
      { source, kind: "contacts", rows: [{ ...origin, ...fixtures.contacts }] },
      repository,
    );
    assert.equal(crossTenant.errors, 1);
    const history = (await repository.history(actor.tenantId, accountId)).items;
    assert.ok(history.length > 0);
    assert.ok(
      history.every(
        (event) =>
          event.actorId === actor.userId ||
          event.actor?.userId === actor.userId,
      ),
    );
  });

test("an imported book is owned from its file and accepted in reviewed sets of up to 50 drafts, all or none", async (t) => {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const member = (id, role, active = true) => ({
    id,
    role,
    active,
    name: id,
    email: id + "@example.test",
  });
  const team = async () => [
    member("pat", "member"),
    member("sam", "manager"),
    member("former", "member", false),
  ];
  const service = new AmsService({ repository, members: team });
  const source = "Legacy fixture";
  const run = async (input, withTeam = team) => {
    const plan = await planImport(actor, input, repository, withTeam);
    assert.equal(plan.errors, 0, JSON.stringify(plan.rows.find((r) => r.status === "error")));
    return applyImport(actor, input, repository, service, plan.fingerprint, withTeam);
  };
  const accounts = {
    source,
    kind: "accounts",
    rows: Array.from({ length: 6 }, (_, i) => ({
      externalId: "ACC-" + i,
      name: "Fictional client " + i,
      status: "active",
      serviceOwnerEmail: "Sam@Example.test",
      ...(i % 2 && { producerEmail: "pat@example.test" }),
    })),
  };
  // Owner emails resolve to active team members and nothing else is accepted.
  for (const [patch, reason] of [
    [{ producerEmail: "former@example.test" }, /matches no active team member/],
    [{ serviceOwnerEmail: "nobody@example.test" }, /matches no active team member/],
    [{ producerId: "pat" }, /external user IDs are not agency identities/],
  ]) {
    const bad = await planImport(
      actor,
      { ...accounts, rows: [{ ...accounts.rows[0], ...patch }] },
      repository,
      team,
    );
    assert.match(bad.rows[0].message, reason);
    assert.doesNotMatch(bad.rows[0].message, /example\.test/);
  }
  const offline = await planImport(actor, accounts, repository);
  assert.match(offline.rows[0].message, /running workspace/);
  const saved = await run(accounts);
  const first = await repository.get(actor.tenantId, "accounts", saved.outcomes[1].recordId);
  assert.deepEqual([first.data.serviceOwnerId, first.data.producerId], ["sam", "pat"]);
  assert.equal(
    (await repository.get(actor.tenantId, "accounts", saved.outcomes[0].recordId)).data.producerId,
    null,
  );

  const total = 120;
  const terms = {
    source,
    kind: "policies",
    rows: Array.from({ length: total }, (_, i) => ({
      accountExternalId: "ACC-" + (i % 6),
      number: "FX-" + String(i).padStart(4, "0"),
      line: "General liability",
      carrier: "Evergreen Fixture",
      effectiveDate: "2026-03-01",
      expirationDate: "2027-03-01",
      premiumCents: 100000 + i,
      commissionBps: 1200,
      producerEmail: "pat@example.test",
    })),
  };
  const imported = await run(terms);
  assert.equal(imported.created, total);
  const list = async (kind) => {
    const items = [];
    let cursor;
    do {
      const page = await repository.list(
        actor.tenantId,
        kind,
        AmsListSchema.parse({ limit: 100, ...(cursor && { cursor }) }),
      );
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  };
  const drafts = (await list("policies")).sort((a, b) =>
    a.data.number.localeCompare(b.data.number),
  );
  assert.equal(drafts.length, total);
  assert.ok(drafts.every((p) => p.data.status === "draft" && p.data.producerId === "pat"));
  const accept = (set, as = actor, reason = "Compared with the source totals") =>
    service.execute(as, {
      id: randomUUID(),
      kind: "policies",
      action: "policy.issueMany",
      recordId: set[0].id,
      expectedVersion: set[0].version,
      data: { policies: set.map((p) => ({ id: p.id, version: p.version })) },
      reason,
    });
  const refs = (p) => ({ id: p.id, version: p.version });
  // Only a manager, with a reason, for a distinct set of at most 50.
  await assert.rejects(
    accept(drafts.slice(0, 2), { ...actor, userId: "pat", role: "member" }),
    (e) => e.code === "manager_required",
  );
  await assert.rejects(accept(drafts.slice(0, 2), actor, ""), (e) => e.code === "reason_required");
  await assert.rejects(accept(drafts.slice(0, 51)), (e) => e.status === 400);
  await assert.rejects(
    service.execute(actor, {
      id: randomUUID(),
      kind: "policies",
      action: "policy.issueMany",
      recordId: drafts[0].id,
      expectedVersion: drafts[0].version,
      data: { policies: [refs(drafts[1]), refs(drafts[1])] },
      reason: "Fictional",
    }),
    (e) => e.code === "invalid_selection",
  );
  // One stale term stops the whole set, and nothing in it is recorded.
  await assert.rejects(
    service.execute(actor, {
      id: randomUUID(),
      kind: "policies",
      action: "policy.issueMany",
      recordId: drafts[0].id,
      expectedVersion: drafts[0].version,
      data: {
        policies: [refs(drafts[0]), { id: drafts[1].id, version: "0".repeat(64) }],
      },
      reason: "Fictional",
    }),
    (e) => e.code === "stale_record",
  );
  assert.equal(
    (await repository.get(actor.tenantId, "policies", drafts[0].id)).data.status,
    "draft",
  );
  assert.equal((await list("commissions")).length, 0);

  for (let at = 0; at < total; at += 50) {
    const result = await accept(drafts.slice(at, at + 50));
    assert.equal(
      result.records.filter((r) => r.kind === "policies").length,
      Math.min(50, total - at),
    );
  }
  const issued = await list("policies");
  assert.ok(issued.every((p) => p.data.status === "active"));
  // The import stays the evidence on each term.
  assert.ok(
    issued.every((p) => /^Imported from Legacy fixture; account ACC-\d$/.test(p.data.sourceReference)),
  );
  const expected = await list("commissions");
  assert.equal(expected.length, total);
  assert.equal(
    expected.reduce((sum, c) => sum + c.data.expectedCents, 0),
    issued.reduce((sum, p) => sum + Math.round(p.data.premiumCents * 0.12), 0),
  );
  assert.ok(expected.every((c) => c.data.producerId === "pat" && c.data.transaction === "new_business"));
  // An accepted term cannot be accepted again, and a draft with no source
  // reference needs its own evidence on the policy.
  await assert.rejects(accept(issued.slice(0, 1)), (e) => e.code === "invalid_policy_state");
  const bare = (
    await service.execute(actor, {
      id: randomUUID(),
      kind: "policies",
      action: "create",
      reason: "",
      data: { ...issued[0].data, number: "HAND-1", status: "draft", sourceReference: "" },
    })
  ).records[0];
  await assert.rejects(accept([bare]), (e) => e.code === "evidence_required");
});

test("a large file is saved in sets, keeps its own row numbers and loses only the rows at fault", async (t) => {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const service = new AmsService({ repository, members: async () => [] });
  const source = "Legacy fixture";
  const accounts = {
    source,
    kind: "accounts",
    rows: Array.from({ length: 120 }, (_, i) => ({
      externalId: "ACC-" + i,
      name: "Fictional client " + i,
    })),
    lines: Array.from({ length: 120 }, (_, i) => 1002 + i * 2),
  };
  for (const lines of [
    accounts.lines.slice(1),
    [...accounts.lines].reverse(),
    accounts.lines.map(() => 5),
    accounts.lines.map((_, i) => i),
  ])
    await assert.rejects(
      planImport(actor, { ...accounts, lines }, repository),
      (e) => e.code === "invalid_request",
    );
  const plan = await planImport(actor, accounts, repository);
  assert.equal(plan.ready, 120);
  assert.deepEqual([plan.rows[0].line, plan.rows[119].line], [1002, 1240]);

  // Someone records one of the clients between the review and the import.
  const sets = [];
  const contested = {
    saveImport: async (as, rows) => {
      if (!sets.length)
        await service.execute(actor, {
          id: randomUUID(),
          kind: "accounts",
          action: "create",
          data: { source, externalId: "ACC-7", name: "Recorded by hand" },
          reason: "",
        });
      sets.push(rows.length);
      return service.saveImport(as, rows);
    },
  };
  const saved = await applyImport(
    actor,
    accounts,
    repository,
    contested,
    plan.fingerprint,
  );
  assert.deepEqual(sets, [50, ...Array(50).fill(1), 50, 20]);
  assert.deepEqual(
    [saved.created, saved.errors, saved.processedRows, saved.stopped, saved.complete],
    [119, 1, 120, false, false],
  );
  const failed = saved.outcomes.find((row) => row.status === "error");
  assert.equal(failed.line, 1002 + 7 * 2);
  assert.match(failed.message, /already exists/);
  // Every record has its own entry, naming its row in the file.
  const client = saved.outcomes[3];
  const [entry] = (
    await repository.history(actor.tenantId, client.recordId)
  ).items;
  assert.equal(entry.records.length, 1);
  assert.match(entry.reason, /CSV row 1008;/);

  // Sending it again only reports what is there.
  const again = await planImport(actor, accounts, repository);
  assert.deepEqual([again.ready, again.existing, again.errors], [0, 120, 0]);

  // An account answers to the id it has now, and only within its source.
  const first = await repository.get(actor.tenantId, "accounts", saved.outcomes[0].recordId);
  const change = (record, data) =>
    service.execute(actor, {
      id: randomUUID(),
      kind: record.kind,
      action: "update",
      recordId: record.id,
      expectedVersion: record.version,
      data,
      reason: "Corrected",
    });
  await change(first, { externalId: "ACC-MOVED" });
  const term = (accountExternalId, number, patch) => ({
    accountExternalId,
    number,
    line: "General liability",
    carrier: "Evergreen Fixture",
    effectiveDate: "2026-03-01",
    expirationDate: "2027-03-01",
    premiumCents: 100,
    ...patch,
  });
  const terms = {
    source: source.toUpperCase(),
    kind: "policies",
    rows: [
      term("ACC-0", "FX-1"),
      term("ACC-MOVED", "FX-1"),
      term("ACC-1", "FX-1"),
      term("ACC-1", "FX-2"),
    ],
  };
  const reviewed = await planImport(actor, terms, repository);
  assert.deepEqual(
    reviewed.rows.map((row) => row.status),
    ["error", "ready", "ready", "ready"],
  );
  terms.rows.shift();
  const { fingerprint } = await planImport(actor, terms, repository);
  const imported = await applyImport(actor, terms, repository, service, fingerprint);
  assert.equal(imported.complete, true);
  // A voided term is still the term this row was about.
  const voided = await repository.get(
    actor.tenantId,
    "policies",
    imported.outcomes[1].recordId,
  );
  await service.execute(actor, {
    id: randomUUID(),
    kind: "policies",
    action: "policy.void",
    recordId: voided.id,
    expectedVersion: voided.version,
    data: {},
    reason: "Entered by mistake",
  });
  const cased = await planImport(
    actor,
    {
      ...terms,
      rows: terms.rows.map((row) => ({
        ...row,
        number: row.number.toLowerCase(),
        carrier: row.carrier.toUpperCase(),
      })),
    },
    repository,
  );
  assert.deepEqual(
    cased.rows.map((row) => [row.status, row.recordId]),
    imported.outcomes.map((row) => ["existing", row.recordId]),
  );
  // A note can't be linked to it.
  const linked = await planImport(
    actor,
    {
      source,
      kind: "notes",
      rows: ["FX-1", "FX-2"].map((policyNumber) => ({
        externalId: policyNumber,
        accountExternalId: "ACC-1",
        body: "Fictional call",
        occurredAt: "2026-03-02T10:00:00Z",
        policyNumber,
        policyCarrier: "Evergreen Fixture",
        policyEffectiveDate: "2026-03-01",
      })),
    },
    repository,
  );
  assert.deepEqual(
    linked.rows.map((row) => row.status),
    ["error", "ready"],
  );
});

test("an import that runs out of time stops between sets and carries on when it is sent again", async (t) => {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T12:00:00Z") });
  const service = new AmsService({ repository, members: async () => [] });
  const slow = {
    saveImport: async (...args) => {
      t.mock.timers.tick(25_000);
      return service.saveImport(...args);
    },
  };
  const input = {
    source: "Legacy fixture",
    kind: "accounts",
    rows: Array.from({ length: 200 }, (_, i) => ({
      externalId: "ACC-" + i,
      name: "Fictional client " + i,
    })),
  };
  const { fingerprint } = await planImport(actor, input, repository);
  const apply = () => applyImport(actor, input, repository, slow, fingerprint);
  const first = await apply();
  assert.deepEqual(
    [first.created, first.processedRows, first.stopped, first.complete],
    [100, 100, true, false],
  );
  const second = await apply();
  assert.deepEqual(
    [second.created, second.existing, second.stopped, second.complete],
    [100, 100, false, true],
  );
});

test("a name-derived client link must still be unique when the set is written", async (t) => {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const service = new AmsService({ repository, members: async () => [] });
  const source = "Fixture ledger";
  const create = async (externalId, name, extra = {}) => {
    const input = { kind: "accounts", source, rows: [{ name, externalId, ...extra }] };
    const plan = await planImport(actor, input, repository);
    const result = await applyImport(actor, input, repository, service, plan.fingerprint);
    assert.equal(result.created, 1);
    return repository.get(actor.tenantId, "accounts", result.outcomes[0].recordId);
  };
  const garden = await create("fixture garden", "Fixture Garden", { generatedFromName: "Fixture Garden" });
  const mill = await create("fixture mill", "Fixture Mill", { generatedFromName: "Fixture Mill" });
  const contact = (account) => ({
    externalId: "person-" + account.id,
    accountExternalId: account.data.externalId,
    matchedAccountName: account.data.name,
    name: "Fixture Contact",
  });
  const contacts = (...rows) => ({ kind: "contacts", source, rows });
  const first = contact(garden);
  const other = contact(mill);
  // Even on a request by itself, a supplied ID may not be replaced by a name match.
  for (const row of [first, other]) {
    const conflict = await planImport(actor, contacts({ ...row, suppliedAccountId: "900" }), repository);
    assert.equal(conflict.errors, 1);
  }
  const input = contacts(first);
  const plan = await planImport(actor, input, repository);
  assert.equal(plan.ready, 1);
  assert.equal("matchedAccountName" in plan.rows[0].data, false);
  const concurrent = {
    saveImport: async (...args) => {
      // Between the API's second lookup and the transaction, someone else
      // enters a client with this DBA. A stale snapshot must never file a row.
      await create("1002", "Fixture Greenhouse", { dba: "Gárden, Fixture" });
      return service.saveImport(...args);
    },
  };
  const result = await applyImport(actor, input, repository, concurrent, plan.fingerprint);
  assert.deepEqual([result.created, result.errors], [0, 1]);
  assert.match(result.outcomes[0].message, /client list changed/);
  assert.equal((await planImport(actor, input, repository)).errors, 1);
  await assert.rejects(
    applyImport(actor, input, repository, service, plan.fingerprint),
    (error) => error.code === "import_invalid",
  );
  assert.equal((await repository.list(actor.tenantId, "contacts", AmsListSchema.parse({}))).items.length, 0);
  // Giving the actual source ID can resolve the ambiguity.
  const exact = contacts({ ...first, suppliedAccountId: first.accountExternalId });
  const checked = await planImport(actor, exact, repository);
  assert.equal(checked.ready, 1);
  assert.equal("suppliedAccountId" in checked.rows[0].data, false);
  assert.equal((await applyImport(actor, exact, repository, service, checked.fingerprint)).created, 1);
  await create("900", "Fixture Orchard");
  assert.equal((await planImport(actor, contacts({ ...other, suppliedAccountId: "900" }), repository)).errors, 1);
});

test("bulk acceptance rechecks a name even when the draft itself has not changed", async (t) => {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const service = new AmsService({ repository, members: async () => [] });
  const client = { source: "Fixture ledger", externalId: "10", name: "Fixture Elm" };
  const create = async (externalId) => (await service.execute(actor, {
    id: randomUUID(), kind: "accounts", action: "create", data: { ...client, externalId },
  })).records[0];
  const original = await create("10");
  const input = {
    kind: "policies", source: client.source,
    rows: [{
      accountExternalId: "10", matchedAccountName: client.name, number: "FX-1",
      line: "Property", carrier: "Fixture Mutual", effectiveDate: "2026-01-01",
      expirationDate: "2027-01-01", premiumCents: 40000, commissionBps: 1000,
    }],
  };
  const plan = await planImport(actor, input, repository);
  const saved = await applyImport(actor, input, repository, service, plan.fingerprint);
  const { id, version } = await repository.get(actor.tenantId, "policies", saved.outcomes[0].recordId);
  const accept = (byName) => service.execute(actor, {
    id: randomUUID(), kind: "policies", action: "policy.issueMany",
    recordId: id, expectedVersion: version, reason: "Reviewed fictional file",
    data: { policies: [{ id, version, client: {
      version: original.version, ...(byName && { uniqueName: client.name }),
    } }] },
  });
  // The first review races a change after the name lookup. The second sees it.
  const linked = repository.linked.bind(repository);
  repository.linked = async (...args) => {
    const rows = await linked(...args);
    if (args[1] === "accounts") {
      repository.linked = linked;
      await create("20");
    }
    return rows;
  };
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(accept(true), (error) => error.code === "import_changed");
  assert.equal((await repository.get(actor.tenantId, "policies", id)).data.status, "draft");
  assert.equal((await repository.list(actor.tenantId, "commissions", AmsListSchema.parse({}))).items.length, 0);
  // An explicit source ID still singles out the original client.
  const issued = (await accept(false)).records.find((row) => row.kind === "policies");
  assert.equal(issued.data.accountId, original.id);
  assert.equal(issued.data.status, "active");
});

test("a policy replay cannot create a second term after clients are joined", async (t) => {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const service = new AmsService({ repository, members: async () => [] });
  const source = "Fixture ledger";
  const name = "Fixture Park";
  const create = async (externalId) => (await service.execute(actor, {
    id: randomUUID(), kind: "accounts", action: "create", data: { source, name, externalId },
  })).records[0];
  const first = await create("1001");
  const policy = (accountExternalId, number = "FX-1") => ({
    accountExternalId, matchedAccountName: name, number, carrier: "Fixture Mutual",
    line: "Property", effectiveDate: "2026-01-01", expirationDate: "2027-01-01",
    premiumCents: 10000,
  });
  const input = (...rows) => ({ kind: "policies", source, rows });
  const original = input(policy("1001"));
  const plan = await planImport(actor, original, repository);
  assert.equal((await applyImport(actor, original, repository, service, plan.fingerprint)).created, 1);
  const kept = await create("1002");
  const createDraft = async (accountId, number) => (await service.execute(actor, {
    id: randomUUID(), kind: "policies", action: "create",
    data: { accountId, number, line: "Property", carrier: "Fixture Mutual", premiumCents: 10000,
      effectiveDate: "2026-01-01", expirationDate: "2027-01-01", sourceReference: "Fixture list" },
  })).records[0];
  const beforeJoin = [await createDraft(first.id, "FX-3"), await createDraft(kept.id, "FX-3")];
  await service.execute(actor, {
    id: randomUUID(), kind: "accounts", action: "account.consolidate",
    recordId: first.id, expectedVersion: first.version, reason: "Duplicate fictional client",
    data: { targetId: kept.id, targetVersion: kept.version },
  });
  assert.equal((await planImport(actor, original, repository)).existing, 1);
  const replay = input(policy("1002"));
  const checked = await planImport(actor, replay, repository);
  assert.equal(checked.ready, 0);
  assert.match(checked.rows[0].message, /joined/);
  await assert.rejects(applyImport(actor, replay, repository, service, checked.fingerprint),
    (error) => error.code === "import_invalid");
  const both = input(policy("1002", "FX-2"), policy("1001", "FX-2"));
  assert.equal((await planImport(actor, both, repository)).errors, 1);
  // Two drafts prepared before the join require review, even in separate batches.
  await assert.rejects(service.execute(actor, {
    id: randomUUID(), kind: "policies", action: "policy.issueMany",
    recordId: beforeJoin[0].id, expectedVersion: beforeJoin[0].version, reason: "Fixture review",
    data: { policies: beforeJoin.map(({ id, version }) => ({ id, version })) },
  }), (error) => error.code === "joined_policy_term");
  // Another writer can create a draft after lookup but before the import commits.
  const racing = input(policy("1001", "FX-4"));
  const concurrent = { saveImport: async (...args) => {
    await createDraft(kept.id, "FX-4");
    return service.saveImport(...args);
  } };
  const { fingerprint } = await planImport(actor, racing, repository);
  const result = await applyImport(actor, racing, repository, concurrent, fingerprint);
  assert.deepEqual([result.created, result.errors], [0, 1]);
  assert.match(result.outcomes[0].message, /joined/);
  const saved = await repository.list(actor.tenantId, "policies", AmsListSchema.parse({}));
  assert.equal(saved.items.length, 4);
  assert.ok(saved.items.every(({ data }) => data.status === "draft"));
});

test("a client ID and name must agree through validation and save", async (t) => {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const service = new AmsService({ repository, members: async () => [] });
  const source = "Fixture records";
  const account = (await service.execute(actor, {
    id: randomUUID(), action: "create", kind: "accounts",
    data: { name: "Fixture Park East", externalId: "11", source },
  })).records[0];
  const row = {
    name: "Fixture Contact", externalId: "C1", accountExternalId: "11",
    suppliedAccountId: "11", matchedAccountName: "Fixture Park East",
  };
  const input = { source, kind: "contacts", rows: [row] };
  const plan = await planImport(actor, input, repository);
  assert.equal(plan.ready, 1);
  const rename = async () => service.execute(actor, {
    id: randomUUID(), action: "update", kind: "accounts", recordId: account.id,
    expectedVersion: account.version, data: { ...account.data, name: "Fixture Park West" },
    reason: "Correct the fictional account",
  });
  const concurrent = { saveImport: async (...args) => {
    await rename();
    return service.saveImport(...args);
  } };
  const result = await applyImport(actor, input, repository, concurrent, plan.fingerprint);
  assert.deepEqual([result.created, result.errors], [0, 1]);
  assert.match(result.outcomes[0].message, /client list changed/);
  await assert.rejects(applyImport(actor, input, repository, service, plan.fingerprint),
    (error) => error.code === "import_invalid");
  assert.equal((await repository.list(actor.tenantId, "contacts", AmsListSchema.parse({}))).items.length, 0);
});

test("generated IDs stay out of saved account data and cannot claim another client", async (t) => {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const service = new AmsService({ repository, members: async () => [] });
  const source = "Fixture ledger";
  const input = { kind: "accounts", source, rows: [
    { name: "Fixture Garden", externalId: "fixture garden", generatedFromName: "Fixture Garden" },
    { name: "Fixture Garage", externalId: "fixture garage", generatedFromName: "Fixture Garage" },
  ] };
  const { fingerprint } = await planImport(actor, input, repository);
  const other = { kind: "accounts", source, rows: [{ name: "Fixture Mill", externalId: "fixture garden" }] };
  const competing = await planImport(actor, other, repository);
  await applyImport(actor, other, repository, service, competing.fingerprint);
  await assert.rejects(applyImport(actor, input, repository, service, fingerprint),
    (error) => error.code === "import_invalid");
  const checked = await planImport(actor, input, repository);
  assert.deepEqual(checked.rows.map((r) => r.status), ["error", "ready"]);
  const one = { ...input, rows: [input.rows[1]] };
  const plan = await planImport(actor, one, repository);
  const saved = await applyImport(actor, one, repository, service, plan.fingerprint);
  const account = await repository.get(actor.tenantId, "accounts", saved.outcomes[0].recordId);
  assert.equal("generatedFromName" in account.data, false);
  assert.equal((await planImport(actor, one, repository)).existing, 1);
});
