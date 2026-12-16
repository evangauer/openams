import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { createAmsRouter } from "../dist/routes.js";
import { openRepository, openFiles } from "./support/backend.mjs";

const application = { type: "application", marketId: "alpha", documentIds: [] };
const comparison = {
  type: "comparison",
  includeCurrentPremium: false,
  options: [{ marketId: "beta", terms: "$1,000 deductible" }],
};
const source = Buffer.from("%PDF-1.4\n% Fictional attachment\n");
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "ams-packets-"));
  const repository = openRepository(join(dir, "agency.sqlite"));
  const files = openFiles(join(dir, "files"));
  const app = express();
  app.use(express.json({ limit: "300kb" }));
  app.use(
    createAmsRouter({
      authenticate: (_req, _res, next) => next(),
      actor: (req) => ({
        tenantId: req.header("tenant") || "fixture",
        role: req.header("role") || "member",
        name: "Fixture Producer",
        userId: "member-1",
      }),
      enabled: async () => true,
      repository: () => repository,
      files,
      members: async () => [
        {
          id: "member-1",
          role: "member",
          active: true,
          name: "Fixture Producer",
          email: "staff@example.test",
        },
      ],
      workspaceName: async () => "Sample Agency",
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    repository.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}/ams/`;
  async function post(path, data, status = 200, headers = {}) {
    const response = await fetch(url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(data),
    });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body).slice(0, 400));
    return body;
  }
  const command = (kind, data, record, status = 200) =>
    post(
      "commands",
      {
        kind,
        data,
        id: randomUUID(),
        action: record ? "update" : "create",
        recordId: record?.id,
        expectedVersion: record?.version,
      },
      status,
    ).then((body) => body.records?.[0]);
  const account = await command("accounts", {
    name: "Fictional Workshop",
    notes: "Private account note",
    phone: "555-0101",
  });
  async function upload(name) {
    const res = await fetch(
      `${url}accounts/${account.id}/documents?commandId=${randomUUID()}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-file-name": encodeURIComponent(name),
        },
        body: source,
      },
    );
    assert.equal(res.status, 201);
    return (await res.json()).records[0];
  }
  const doc = await upload("Prior coverage.pdf");
  const deal = await command("opportunities", {
    accountId: account.id,
    title: "Private sales title",
    line: "Commercial property",
    targetYear: 2027,
    producerId: "member-1",
    currentPremiumCents: 399999,
    requestedCoverage: "Building and contents",
    stage: "quoted",
    notes: "Private producer note",
    documentIds: [doc.id],
    markets: [
      { id: "alpha", carrier: "Fixture North", status: "planned" },
      {
        id: "beta",
        carrier: "Fixture South",
        status: "quoted",
        submittedOn: "2025-01-10",
        reference: "Confidential reference",
        premiumCents: 322200,
        terms: "Raw internal terms",
      },
      {
        id: "gamma",
        carrier: "Fixture West",
        status: "declined",
        submittedOn: "2025-01-11",
        terms: "Private decline",
      },
    ],
    preparation: {
      effectiveDate: "2027-01-01",
      operations: "Fictional cabinet shop",
      requirements: [
        {
          id: "one",
          marketId: "beta",
          label: "Driver list",
          status: "requested",
        },
      ],
    },
  });
  const path = `opportunities/${deal.id}/`;
  const input = (selection = application) => ({
    selection,
    expectedVersion: deal.version,
  });
  const review = (selection = application, status = 200, headers) =>
    post(path + "review", input(selection), status, headers);
  const prepare = (body, status = 201) => post(path + "prepare", body, status);
  const confirm = async (selection) => ({
    ...input(selection),
    commandId: randomUUID(),
    reviewed: true,
    reviewHash: (await review(selection)).reviewHash,
  });
  const download = async (file, tenant = "fixture", status = 200) => {
    const response = await fetch(`${url}documents/${file.id}/content`, {
      headers: { tenant },
    });
    assert.equal(response.status, status);
    assert.match(response.headers.get("cache-control"), /no-store/);
    return Buffer.from(await response.arrayBuffer());
  };
  return {
    files,
    account,
    repository,
    doc,
    deal,
    upload,
    command,
    path,
    input,
    review,
    prepare,
    post,
    confirm,
    download,
  };
}

test("a reviewed packet files exact originals once, without advancing the opportunity", async (t) => {
  const f = await setup(t);
  const second = await f.upload("Prior coverage.pdf");
  const deal = await f.command(
    "opportunities",
    { documentIds: [f.doc.id, second.id] },
    f.deal,
  );
  const input = {
    selection: { ...application, documentIds: deal.data.documentIds },
    expectedVersion: deal.version,
  };
  const { preview, reviewHash } = await f.post(f.path + "review", input);
  assert.deepEqual(
    preview.attachments.map((file) => file.name),
    ["01-Prior coverage.pdf", "02-Prior coverage.pdf"],
  );
  assert.match(JSON.stringify(preview), /Building and contents/);
  assert.doesNotMatch(
    JSON.stringify(preview),
    /Private|Confidential|Fixture South|Fixture West|322200|399999|Driver list|555-0101/,
  );
  const command = {
    ...input,
    reviewHash,
    commandId: randomUUID(),
    reviewed: true,
  };
  const result = await f.prepare(command);
  const [file] = result.records;
  assert.equal(result.records.length, 1);
  assert.equal(file.kind, "documents");
  assert.equal(file.data.accountId, f.account.id);
  assert.equal(file.data.submissionOutput.sourceRevision, deal.revision);
  assert.equal(file.data.mediaType, "application/zip");
  assert.equal(result.audit.action, "opportunity.prepare");
  const zip = unzipSync(await f.download(file));
  assert.deepEqual(Object.keys(zip), [
    "Application.pdf",
    "01-Prior coverage.pdf",
    "02-Prior coverage.pdf",
  ]);
  assert.deepEqual(Buffer.from(zip["01-Prior coverage.pdf"]), source);
  assert.deepEqual(Buffer.from(zip["02-Prior coverage.pdf"]), source);
  assert.equal(
    (await PDFDocument.load(zip["Application.pdf"])).getTitle(),
    "Application summary",
  );
  const latest = await f.repository.get("fixture", "opportunities", deal.id);
  assert.equal(latest.version, deal.version);
  assert.equal(latest.data.markets[0].status, "planned");
  const retry = await f.prepare(command, 200);
  assert.equal(retry.replayed, true);
  assert.equal(retry.records[0].id, file.id);
  await f.prepare({ ...command, selection: application }, 409);
  await f.download(file, "other", 404);
});

test("a client comparison includes only selected current quotes and reviewed wording", async (t) => {
  const f = await setup(t);
  const { preview } = await f.review(comparison);
  assert.deepEqual(preview.options, [
    {
      carrier: "Fixture South",
      premiumCents: 322200,
      terms: "$1,000 deductible",
    },
  ]);
  assert.equal(preview.currentPremiumCents, null);
  assert.doesNotMatch(
    JSON.stringify(preview),
    /Private|Confidential|Fixture North|Fixture West|Raw internal|399999|Driver list|Prior coverage|cabinet shop/,
  );
  const result = await f.prepare(await f.confirm(comparison));
  const file = result.records[0];
  assert.equal(file.data.mediaType, "application/pdf");
  assert.equal(
    (await PDFDocument.load(await f.download(file))).getTitle(),
    "Quote comparison",
  );
  assert.equal(
    (await f.review({ ...comparison, includeCurrentPremium: true })).preview
      .currentPremiumCents,
    399999,
  );
  await f.review({ ...comparison, options: [] }, 400);
  await f.review(
    { ...comparison, options: [...comparison.options, ...comparison.options] },
    422,
  );
  for (const marketId of ["alpha", "gamma", "unknown"])
    await f.review(
      { ...comparison, options: [{ marketId, terms: "Details" }] },
      422,
    );
});

test("long terms paginate and unrenderable text cannot produce a misleading PDF", async (t) => {
  const f = await setup(t);
  const terms = (value) => ({
    ...comparison,
    options: [{ marketId: "beta", terms: value }],
  });
  const result = await f.prepare(
    await f.confirm(terms("Keep this term.\n".repeat(90))),
  );
  const pdf = await PDFDocument.load(await f.download(result.records[0]));
  assert.ok(pdf.getPageCount() >= 2);
  const refused = await f.prepare(await f.confirm(terms("Limit 例")), 422);
  assert.equal(refused.error, "unsupported_text");
  const tooLong = await f.prepare(
    await f.confirm(terms("A" + "\n".repeat(1900) + "B")),
    413,
  );
  assert.equal(tooLong.error, "packet_pages");
  assert.equal(
    (await f.repository.list("fixture", "documents", { limit: 10 })).items
      .length,
    2,
  );
});

test("requirements are market-specific and stale approvals, direct commands and unrelated files are refused", async (t) => {
  const f = await setup(t);
  for (const role of ["viewer", "accountant"])
    await f.review(application, 403, { role });
  await f.review(application, 404, { tenant: "elsewhere" });
  for (const marketId of ["beta", "gamma", null, "missing"])
    await f.review({ ...application, marketId }, 422);
  await f.review(
    { ...application, documentIds: [(await f.upload("Unlinked.pdf")).id] },
    422,
  );
  await f.review({ ...application, documentIds: [f.doc.id, f.doc.id] }, 422);
  await f.command(
    "opportunities",
    {
      preparation: {
        requirements: [{ id: "one", label: "History", status: "waived" }],
      },
    },
    f.deal,
    400,
  );
  await f.command(
    "opportunities",
    {
      preparation: {
        requirements: [{ id: "one", label: "History", marketId: "foreign" }],
      },
    },
    f.deal,
    400,
  );
  const approval = await f.confirm(application);
  await f.prepare({ ...approval, reviewed: false }, 400);
  await f.prepare({ ...approval, selection: comparison }, 409);
  await f.post(
    "commands",
    {
      kind: "opportunities",
      action: "opportunity.prepare",
      id: randomUUID(),
      recordId: f.deal.id,
      expectedVersion: f.deal.version,
      data: {},
    },
    403,
  );
  await f.command("accounts", { name: "Updated applicant" }, f.account);
  await f.prepare(approval, 409);
  const revised = await f.confirm(application);
  await f.command(
    "opportunities",
    { missingInfo: "Updated statement" },
    f.deal,
  );
  await f.prepare(revised, 409);
  assert.equal(
    (await f.repository.list("fixture", "documents", { limit: 10 })).items
      .length,
    2,
  );
});

test("the packet fails closed for corrupt originals, incomplete requests and closed opportunities", async (t) => {
  const f = await setup(t);
  const input = await f.confirm({ ...application, documentIds: [f.doc.id] });
  f.files.get = async () => Buffer.from("corrupt");
  await f.prepare(input, 409);
  const incomplete = await f.command(
    "opportunities",
    { missingInfo: "Confirm revenue" },
    f.deal,
  );
  await f.post(
    f.path + "review",
    { selection: application, expectedVersion: incomplete.version },
    422,
  );
  const closed = await f.post("commands", {
    id: randomUUID(),
    kind: "opportunities",
    action: "opportunity.close",
    recordId: incomplete.id,
    expectedVersion: incomplete.version,
    data: { stage: "lost", followUp: { mode: "do_not_contact" } },
    reason: "Declined",
  });
  await f.post(
    f.path + "review",
    { selection: comparison, expectedVersion: closed.records[0].version },
    409,
  );
  assert.equal(
    (await f.repository.list("fixture", "documents", { limit: 10 })).items
      .length,
    1,
  );
});
