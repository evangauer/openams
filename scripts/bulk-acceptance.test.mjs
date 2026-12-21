// End-to-end local rehearsal of moving a book in. A fictional 500-term book is
// imported from CSV with its owners, compared with its files and accepted in
// reviewed sets, through the HTTP API and the model the screen uses. Temporary
// SQLite only, independent of any configured agency or provider.
import express from "express";
import { once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AmsListSchema } from "@openams/contracts";
import { importHeaders } from "@openams/contracts/import-csv";
import { createAmsRouter } from "../apps/api/dist/routes.js";
import { SqliteAmsRepository } from "../apps/api/dist/sqlite-repository.js";
import { LocalAmsFiles } from "../apps/api/dist/files.js";
import { migrationFile } from "../apps/web/src/features/agency/migration-files.ts";
import {
  ACCEPT_SET,
  acceptCommand,
  acceptableDrafts,
  heldDrafts,
  reconcileMigration,
} from "../apps/web/src/features/agency/migration-model.ts";
import { csvText } from "../apps/web/src/features/agency/csv-export.ts";

const tenant = "agency-a";
const person = (id, role, name) => ({
  id,
  role,
  name,
  active: true,
  email: id + "@example.test",
});
const members = [
  person("manager", "manager", "Fictional manager"),
  person("pat", "member", "Pat Producer"),
  person("sam", "member", "Sam Service"),
];
const source = "Fictional legacy system";
const TERMS = 500,
  ACCOUNTS = 40;

test("a 500-term fictional book is owned from its files and in force after ten reviewed sets, without opening a policy", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "openams-acceptance-"));
  const repo = new SqliteAmsRepository(join(dir, "agency.sqlite"));
  const app = express();
  app.use(express.json({ limit: "300kb" }));
  app.use(
    createAmsRouter({
      authenticate: (_req, _res, next) => next(),
      actor: (req) => {
        const m = members.find((m) => m.id === (req.header("as") || "manager"));
        return { tenantId: tenant, userId: m.id, role: m.role, name: m.name };
      },
      enabled: async () => true,
      repository: () => repo,
      files: new LocalAmsFiles(join(dir, "files")),
      members: async () => members,
      workspaceName: async () => "Fixture agency",
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    repo.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}/ams/`;
  const post = async (path, body, as = "manager") => {
    const response = await fetch(url + path, {
      method: "POST",
      headers: { "content-type": "application/json", as },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const row = (kind, values) =>
    importHeaders[kind].map((header) => values[header] ?? "");
  const file = (kind, rows) =>
    migrationFile(kind + ".csv", csvText([importHeaders[kind], ...rows]));
  const accounts = file(
    "accounts",
    Array.from({ length: ACCOUNTS }, (_, i) =>
      row("accounts", {
        external_id: "C-" + String(i).padStart(3, "0"),
        name: "Fictional client " + i,
        status: "active",
        service_owner_email: "sam@example.test",
        producer_email: "pat@example.test",
      }),
    ),
  );
  const lines = ["General liability", "Business auto", "Commercial property"];
  const policies = file(
    "policies",
    Array.from({ length: TERMS }, (_, i) =>
      row("policies", {
        account_external_id: "C-" + String(i % ACCOUNTS).padStart(3, "0"),
        policy_number: "FX-" + String(i).padStart(5, "0"),
        line: lines[i % 3],
        carrier: i % 2 ? "Evergreen Fixture" : "Juniper Sample Mutual",
        effective_date: "2026-0" + ((i % 9) + 1) + "-01",
        expiration_date: "2027-0" + ((i % 9) + 1) + "-01",
        billing: i % 10 ? "direct" : "agency",
        premium: String(1000 + i),
        commission_rate: "12",
        producer_email: "pat@example.test",
      }),
    ),
  );
  // Reviewed batches of up to 250 rows, as the import screen sends them.
  for (const { kind, rows } of [accounts, policies])
    for (let at = 0; at < rows.length; at += 250) {
      const input = { source, kind, rows: rows.slice(at, at + 250) };
      const plan = await post("import/validate", input);
      assert.equal(plan.body.errors, 0, JSON.stringify(plan.body).slice(0, 300));
      const applied = await post("import/apply", {
        input,
        fingerprint: plan.body.fingerprint,
      });
      assert.equal(applied.body.complete, true);
    }
  const all = async (kind) => {
    const items = [];
    let cursor;
    do {
      const page = await repo.list(
        tenant,
        kind,
        AmsListSchema.parse({ limit: 100, ...(cursor && { cursor }) }),
      );
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  };
  const session = {
    actor: { tenantId: tenant, userId: "manager", role: "manager", name: "" },
    members,
  };
  const compare = async () =>
    reconcileMigration(
      { accounts: await all("accounts"), policies: await all("policies") },
      session,
      source,
      [accounts, policies],
    );

  // Every account arrived with its team, so nothing waits for an owner.
  const saved = await all("accounts");
  assert.equal(saved.length, ACCOUNTS);
  assert.ok(
    saved.every((a) => a.data.serviceOwnerId === "sam" && a.data.producerId === "pat"),
  );
  let report = await compare();
  assert.equal(
    report.rows.filter((r) => r.checks.some((c) => /owner|producer/i.test(c))).length,
    0,
  );
  assert.equal(acceptableDrafts(report.rows).length, TERMS);
  assert.equal(heldDrafts(report.rows), 0);

  // A term edited after import and a draft added by hand are left out.
  const [edited] = (await all("policies")).filter(
    (p) => p.data.number === "FX-00007",
  );
  const command = (body, as) =>
    post("commands", { id: randomUUID(), reason: "Fictional", ...body }, as);
  assert.equal(
    (
      await command({
        kind: "policies",
        action: "update",
        recordId: edited.id,
        expectedVersion: edited.version,
        data: { ...edited.data, premiumCents: edited.data.premiumCents + 500 },
      })
    ).status,
    200,
  );
  await command({
    kind: "policies",
    action: "create",
    data: { ...edited.data, number: "HAND-1", sourceReference: "" },
  });
  report = await compare();
  const drafts = acceptableDrafts(report.rows);
  assert.equal(drafts.length, TERMS - 1);
  assert.equal(heldDrafts(report.rows), 2);
  assert.ok(!drafts.some((p) => ["FX-00007", "HAND-1"].includes(p.data.number)));

  // Staff cannot accept. A manager accepts the book in ten sets.
  const first = acceptCommand(drafts.slice(0, 2), "Fictional", randomUUID());
  assert.equal((await post("commands", first, "pat")).status, 403);
  const started = Date.now();
  let commands = 0;
  for (let at = 0; at < drafts.length; at += ACCEPT_SET) {
    const result = await post(
      "commands",
      acceptCommand(
        drafts.slice(at, at + ACCEPT_SET),
        "Compared counts and premium with the fictional source totals",
        randomUUID(),
      ),
    );
    assert.equal(result.status, 200, JSON.stringify(result.body).slice(0, 300));
    commands++;
  }
  const elapsed = Date.now() - started;
  assert.equal(commands, 10);

  const terms = await all("policies");
  const active = terms.filter((p) => p.data.status === "active");
  assert.equal(active.length, TERMS - 1);
  assert.deepEqual(
    terms.filter((p) => p.data.status === "draft").map((p) => p.data.number).sort(),
    ["FX-00007", "HAND-1"],
  );
  assert.ok(active.every((p) => p.data.producerId === "pat"));
  assert.ok(
    active.every((p) => p.data.sourceReference.startsWith("Imported from " + source)),
  );
  // Expected commission exists for every accepted direct-bill term.
  const direct = active.filter((p) => p.data.billing === "direct");
  const commissions = await all("commissions");
  assert.equal(commissions.length, direct.length);
  assert.equal(
    commissions.reduce((n, c) => n + c.data.expectedCents, 0),
    direct.reduce((n, p) => n + Math.round(p.data.premiumCents * 0.12), 0),
  );
  // The history names the manager, the action and the note on each term.
  const history = await repo.history(tenant, undefined, undefined, 5);
  assert.equal(history.items[0].action, "policy.issueMany");
  assert.equal(history.items[0].actorId, "manager");
  assert.equal(history.items[0].records.filter((r) => r.kind === "policies").length, 49);
  report = await compare();
  assert.equal(acceptableDrafts(report.rows).length, 0);
  assert.equal(heldDrafts(report.rows), 2);
  t.diagnostic(
    `${TERMS - 1} terms accepted in ${commands} commands, ${elapsed} ms on SQLite`,
  );
});
