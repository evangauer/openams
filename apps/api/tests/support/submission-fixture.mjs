import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { createAmsRouter } from "../../dist/routes.js";
import {
  SqliteCarrierStore,
  FirestoreCarrierStore,
} from "../../dist/carrier-store.js";
import {
  backend,
  firebaseServices,
  openRepository,
  openFiles,
} from "./backend.mjs";

const application = { type: "application", marketId: "alpha", documentIds: [] };
const comparison = {
  type: "comparison",
  includeCurrentPremium: false,
  options: [{ marketId: "beta", terms: "$1,000 deductible" }],
};
const source = Buffer.from("%PDF-1.4\n% Fictional attachment\n");
async function setup(t, { carrierInbox = false, staff = [] } = {}) {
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
        userId: req.header("fixture-user") || "member-1",
      }),
      enabled: async () => true,
      carrierFiles: carrierInbox
        ? {
            store:
              backend === "sqlite"
                ? new SqliteCarrierStore(repository)
                : new FirestoreCarrierStore(
                    (await firebaseServices()).firestore,
                  ),
          }
        : undefined,
      repository: () => repository,
      files,
      members: async () => [
        ...staff,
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
    status: "active",
    notes: "Private account note",
    phone: "555-0101",
  });
  async function upload(name, bytes = source) {
    const res = await fetch(
      `${url}accounts/${account.id}/documents?commandId=${randomUUID()}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-file-name": encodeURIComponent(name),
        },
        body: bytes,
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
    url,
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

export { setup, source, application, comparison };
