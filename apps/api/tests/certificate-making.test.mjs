import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import express from "express";
import { createAmsRouter } from "../dist/routes.js";
import { openRepository, openFiles } from "./support/backend.mjs";
import { printed } from "./support/printed.mjs";

const KINDS = ["accounts", "certificates", "documents", "certificatetemplates"];
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ams-making-"));
  const repository = openRepository(join(dir, "agency.sqlite"));
  const store = openFiles(join(dir, "files"));
  /** Lets a test lose the connection to file storage for one write. */
  const outage = { next: false };
  const files = {
    get: (key) => store.get(key),
    put: async (...args) => {
      if (outage.next) {
        outage.next = false;
        throw new Error("storage unavailable");
      }
      return store.put(...args);
    },
  };
  const app = express();
  app.use(express.json());
  app.use(
    createAmsRouter({
      authenticate: (req, res, next) =>
        req.header("authorization") ? next() : res.sendStatus(401),
      actor: (req) => {
        const who = req.header("authorization");
        return {
          tenantId: who === "other" ? "other-agency" : "agency-1",
          userId: "user-1",
          name: "Fixture User",
          role: ["viewer", "member", "accountant"].includes(who) ? who : "admin",
        };
      },
      enabled: async () => true,
      repository: () => repository,
      files,
      members: async () => [],
      workspaceName: async () => "Fixture Agency",
      timeZone: async () => "America/New_York",
    }),
  );
  app.use((error, _req, res, _next) =>
    res
      .status(error.status || 500)
      .json({ error: error.code || "internal", message: error.message }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    repository.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const send = (path, body, token = "admin") =>
    fetch(url + path, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const json = async (path, body, token) => {
    const response = await send(path, body, token);
    return { status: response.status, ...(await response.json()) };
  };
  async function execute(kind, action, data = {}, record) {
    const result = await json("/ams/commands", {
      id: randomUUID(),
      kind,
      action,
      data,
      reason: "Fixture review",
      ...(record ? { recordId: record.id, expectedVersion: record.version } : {}),
    });
    assert.equal(result.status, 200, JSON.stringify(result));
    return result.records.find((row) => row.kind === kind);
  }
  const account = await execute("accounts", "create", {
    name: "Example Roofing",
    status: "active",
  });
  const policy = async (number, line, dates, accountId = account.id) =>
    execute(
      "policies",
      "policy.issue",
      { sourceReference: "Fictional issued policy" },
      await execute("policies", "create", {
        accountId,
        number,
        line,
        carrier: "Fictional Mutual",
        premiumCents: 10000,
        effectiveDate: "2020-01-01",
        expirationDate: "2099-01-01",
        ...dates,
      }),
    );
  const count = async () =>
    Object.fromEntries(
      await Promise.all(
        KINDS.map(async (kind) => [
          kind,
          (
            await repository.list("agency-1", kind, {
              limit: 200,
              includeArchived: "true",
            })
          ).items.length,
        ]),
      ),
    );
  const added = await json("/ams/certificate-templates/standard", {
    commandId: randomUUID(),
  });
  assert.equal(added.status, 201, JSON.stringify(added));
  const form = added.records[0];
  const gl = await policy("DEMO-GL-1", "General liability");
  /** What the screen sends for this account, before anything a test changes. */
  const body = (
    more = {},
    { policies = [gl], holderName = "Example Property LLC", ...request } = {},
  ) => ({
    commandId: randomUUID(),
    templateId: form.id,
    accountVersion: account.version,
    policyVersions: policies.map(({ id, version }) => ({ id, version })),
    fields: {
      Insured: "Example Roofing",
      "Certificate holder": `${holderName}\n1 Sample Plaza\nAlbany, NY 12207`,
      "Policy 1 number": "DEMO-GL-1",
    },
    request: {
      accountId: account.id,
      policyIds: policies.map(({ id }) => id),
      holderId: null,
      holderName,
      holderAddress: { line1: "1 Sample Plaza", city: "Albany", state: "NY", postalCode: "12207" },
      holderEmail: "proof@example.test",
      description: "Roof repair",
      serviceId: null,
      ownerId: null,
      requestedDate: "2026-12-29",
      ...request,
    },
    ...more,
  });
  return { repository, files, outage, send, json, execute, policy, count, account, gl, form, body };
}
const pick = (result, kind) => result.records.find((row) => row.kind === kind);
/** What a finished certificate prints in each box of the form. */
const reads = async (f, bytes) =>
  printed(await f.files.get(f.form.data.storageKey), bytes);

test("an agency adds the form OpenAMS draws once, and only a manager can", async (t) => {
  const f = await fixture(t);
  const path = "/ams/certificate-templates/standard";
  assert.equal(f.form.data.name, "Certificate of insurance");
  assert.equal(f.form.data.mapping.length, f.form.data.fields.length);
  assert.equal(f.form.data.authorizedBy, "user-1");
  assert.equal((await f.json(path, { commandId: randomUUID() }, "member")).status, 403);
  const again = await f.json(path, { commandId: randomUUID() });
  assert.deepEqual([again.status, again.error], [409, "template_exists"]);

  // Another agency has its own copy, and neither can open the other's.
  const commandId = randomUUID();
  const other = await f.json(path, { commandId }, "other");
  assert.equal(other.status, 201);
  const retried = await f.json(path, { commandId }, "other");
  assert.deepEqual([retried.status, retried.records[0].id], [200, other.records[0].id]);
  for (const part of ["content", "numbered"]) {
    const mine = await f.send(`/ams/certificate-templates/${f.form.id}/${part}`);
    assert.equal(mine.status, 200);
    assert.equal(mine.headers.get("content-type"), "application/pdf");
    assert.equal(
      (await f.send(`/ams/certificate-templates/${f.form.id}/${part}`, undefined, "other")).status,
      404,
    );
  }

  // Once it is out of use it can be added again.
  await f.execute("certificatetemplates", "template.revoke", {}, f.form);
  assert.equal((await f.json(path, { commandId: randomUUID() })).status, 201);
});

test("a preview shows the finished PDF and saves nothing", async (t) => {
  const f = await fixture(t);
  const before = await f.count();
  const path = `/ams/certificate-templates/${f.form.id}/preview`;
  const { fields } = f.body();
  const response = await f.send(path, { fields }, "member");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /^inline/);
  const page = await reads(f, await response.arrayBuffer());
  assert.equal(page.Insured, "Example Roofing");
  assert.deepEqual(await f.count(), before);

  assert.equal((await f.send(path, { fields }, "viewer")).status, 403);
  assert.equal((await f.send(path, { fields }, "other")).status, 404);
  const wide = await f.json(path, { fields: { "Policy 1 NAIC": "9".repeat(60) } });
  assert.deepEqual([wide.status, wide.error], [422, "invalid_template"]);
  assert.match(wide.message, /Shorten Policy 1 NAIC/);
});

test("one save makes, files and issues a certificate, and trying again never makes a second", async (t) => {
  const f = await fixture(t);
  const before = await f.count();
  const body = f.body({ reviewed: true });
  const made = await f.json("/ams/certificates/make", body);
  assert.equal(made.status, 200, JSON.stringify(made));
  const certificate = pick(made, "certificates");
  const document = pick(made, "documents");
  assert.equal(certificate.data.status, "issued");
  assert.equal(certificate.data.documentId, document.id);
  assert.equal(certificate.data.holderName, "Example Property LLC");
  assert.equal(certificate.data.preparation.templateId, f.form.id);
  assert.equal(certificate.data.policySnapshots[0].data.number, "DEMO-GL-1");
  assert.deepEqual(certificate.data.deliveries, [], "issuing it sends nothing");
  assert.equal(document.data.name, "Certificate - Example Property LLC.pdf");
  assert.equal(document.data.category, "certificate");
  const page = await reads(f, await f.files.get(document.data.storageKey));
  assert.equal(page["Policy 1 number"], "DEMO-GL-1");

  const again = await f.json("/ams/certificates/make", body);
  assert.equal(again.status, 200);
  assert.equal(pick(again, "certificates").id, certificate.id);
  assert.equal(pick(again, "certificates").data.status, "issued");
  assert.deepEqual(await f.count(), {
    ...before,
    certificates: before.certificates + 1,
    documents: before.documents + 1,
  });
  const changed = await f.json("/ams/certificates/make", {
    ...body,
    fields: { ...body.fields, Description: "Something else" },
  });
  assert.deepEqual([changed.status, changed.error], [409, "idempotency_conflict"]);

  // Each step is in the history: asked for, prepared, issued.
  const history = await f.json(`/ams/audit?accountId=${f.account.id}`);
  assert.deepEqual(
    history.items
      .filter(({ records }) => records.some(({ id }) => id === certificate.id))
      .map(({ action }) => action),
    ["certificate.issue", "certificate.prepare", "create"],
  );
});

test("a save that was cut off picks up where it stopped", async (t) => {
  const f = await fixture(t);
  const before = await f.count();
  const body = f.body({ reviewed: true });
  f.outage.next = true;
  assert.equal((await f.json("/ams/certificates/make", body)).status, 500);
  const partly = await f.count();
  assert.equal(partly.documents, before.documents, "no PDF was filed");
  const made = await f.json("/ams/certificates/make", body);
  assert.equal(made.status, 200, JSON.stringify(made));
  assert.equal(pick(made, "certificates").data.status, "issued");
  assert.deepEqual(await f.count(), {
    ...before,
    certificates: before.certificates + 1,
    documents: before.documents + 1,
  });
});

test("a draft is kept for later and finished as the same certificate", async (t) => {
  const f = await fixture(t);
  const before = await f.count();
  const typed = ["Insured"];
  const draft = pick(await f.json("/ams/certificates/make", f.body({ typed })), "certificates");
  assert.equal(draft.data.status, "review");
  assert.equal(draft.data.issuedAt, null);
  assert.deepEqual(draft.data.preparation.typed, typed, "it says which fields a person filled in");
  const finish = (certificate, more) =>
    f.json(
      "/ams/certificates/make",
      f.body({ certificate, reviewed: true }, { holderName: "Example Tower LLC", ...more }),
    );
  const seen = { id: draft.id, version: draft.version };
  const stale = await finish({ ...seen, version: "0".repeat(64) });
  assert.deepEqual([stale.status, stale.error], [409, "stale_record"]);
  const issued = pick(await finish(seen), "certificates");
  assert.equal(issued.id, draft.id);
  assert.equal(issued.data.status, "issued");
  assert.equal(issued.data.holderName, "Example Tower LLC");
  assert.equal(issued.data.preparation.typed, undefined);
  assert.equal((await f.count()).certificates, before.certificates + 1);
  const finished = await finish({ id: issued.id, version: issued.version });
  assert.equal(finished.status, 409, "an issued certificate is not rewritten");
});

test("whatever would stop a certificate stops it before anything is saved", async (t) => {
  const f = await fixture(t);
  const otherAccount = await f.execute("accounts", "create", { name: "Other Example" });
  const [ended, elsewhere, waiting] = await Promise.all([
    f.policy("DEMO-GL-0", "General liability", {
      effectiveDate: "2020-01-01",
      expirationDate: "2021-01-01",
    }),
    f.policy("DEMO-GL-9", "General liability", {}, otherAccount.id),
    f.execute("policies", "create", {
      accountId: f.account.id,
      number: "DEMO-CA-1",
      line: "Commercial auto",
      carrier: "Fictional Mutual",
      premiumCents: 1,
      effectiveDate: "2020-01-01",
      expirationDate: "2099-01-01",
    }),
  ]);
  const before = await f.count();
  const issue = { reviewed: true };
  const cases = [
    ["viewer", f.body(issue), 403, "permission_denied"],
    ["accountant", f.body(issue), 403, "permission_denied"],
    ["other", f.body(issue), 404, "not_found"],
    ["admin", f.body({ ...issue, accountVersion: "old" }), 409, "certificate_sources_changed"],
    [
      "admin",
      f.body({ ...issue, policyVersions: [{ id: f.gl.id, version: "old" }] }),
      409,
      "certificate_sources_changed",
    ],
    ["admin", f.body(issue, { policies: [ended] }), 422, "policy_not_active"],
    ["admin", f.body(issue, { policies: [f.gl, waiting] }), 422, "policy_not_active"],
    [
      "admin",
      { ...f.body(issue), fields: { ...f.body().fields, "No such field": "x" } },
      422,
      "invalid_template",
    ],
    ["admin", f.body({ reviewed: false }), 400, undefined],
    ["admin", f.body(issue, { holderName: "" }), 400, undefined],
    ["admin", f.body(issue, { status: "issued" }), 400, undefined],
    ["admin", f.body({ ...issue, typed: Array(301).fill("Insured") }), 400, undefined],
    // The PDF and the record that can't be corrected later name the same holder.
    [
      "admin",
      { ...f.body(issue), fields: f.body({}, { holderName: "Someone Else LLC" }).fields },
      422,
      "holder_mismatch",
    ],
    ["admin", f.body({ ...issue, fields: {} }), 422, "holder_mismatch"],
  ];
  for (const [who, body, status, code] of cases) {
    const result = await f.json("/ams/certificates/make", body, who);
    assert.equal(result.status, status, `${who}: ${JSON.stringify(result)}`);
    if (code) assert.equal(result.error, code);
    assert.deepEqual(await f.count(), before, `${status} ${code} saved nothing`);
  }
  // Another client's policy is refused by the rules every certificate follows.
  const mixed = await f.json("/ams/certificates/make", f.body(issue, { policies: [elsewhere] }));
  assert.ok(mixed.status >= 400 && mixed.status < 500, JSON.stringify(mixed));
  assert.deepEqual(await f.count(), before);
});

test("a saved holder corrected in the meantime never ends up on the record alone", async (t) => {
  const f = await fixture(t);
  const address = { line1: "1 Sample Plaza", city: "Albany", state: "NY", postalCode: "12207" };
  const read = { holderEmail: "proof@example.test" };
  let holder = await f.execute("certificateholders", "create", {
    name: "Example Property LLC",
    address,
    email: read.holderEmail,
  });
  read.holderId = holder.id;
  const draft = pick(await f.json("/ams/certificates/make", f.body({}, read)), "certificates");
  assert.equal(draft.data.holderId, holder.id);

  // Someone corrects it while another certificate for it is being read.
  holder = await f.execute(
    "certificateholders",
    "update",
    { address: { ...address, line1: "2 Changed Avenue" } },
    holder,
  );
  const before = await f.count();
  const late = await f.json("/ams/certificates/make", f.body({ reviewed: true }, read));
  assert.deepEqual([late.status, late.error], [409, "certificate_sources_changed"]);
  assert.deepEqual(await f.count(), before, "nothing was saved");

  // A draft already on file keeps the details it was saved with, on the PDF and off.
  const issued = await f.json(
    "/ams/certificates/make",
    f.body({ certificate: { id: draft.id, version: draft.version }, reviewed: true }, read),
  );
  assert.equal(issued.status, 200, JSON.stringify(issued));
  const { data } = pick(issued, "certificates");
  const page = await reads(f, await f.files.get(pick(issued, "documents").data.storageKey));
  assert.equal(data.holderAddress.line1, "1 Sample Plaza");
  assert.match(page["Certificate holder"], /1 Sample Plaza/);
});

test("the agency's mailing address stays when a screen that doesn't show it saves", async (t) => {
  const f = await fixture(t);
  const profile = {
    name: "Harbor Example Agency",
    timeZone: "America/New_York",
    email: "service@example.test",
    phone: "555-0100",
    defaultOwnerId: null,
    calendarAcknowledged: true,
  };
  const address = { line1: "25 Example Avenue", city: "White Plains", state: "NY", postalCode: "10601" };
  let setup = await f.execute("workspace", "workspace.configure", { ...profile, address });
  assert.equal(setup.data.address.line1, "25 Example Avenue");
  setup = await f.execute("workspace", "workspace.configure", { ...profile, phone: "555-0111" }, setup);
  assert.equal(setup.data.phone, "555-0111");
  assert.equal(setup.data.address.line1, "25 Example Avenue");
  setup = await f.execute("workspace", "workspace.configure", { ...profile, address: {} }, setup);
  assert.equal(setup.data.address.line1, "");
});
