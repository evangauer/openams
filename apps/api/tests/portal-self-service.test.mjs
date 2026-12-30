import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import express from "express";
import { PDFDocument } from "pdf-lib";
import { fileHash } from "../dist/files.js";
import { AmsService } from "../dist/service.js";
import { createPortalRouter } from "../dist/portal-routes.js";
import { createAmsRouter } from "../dist/routes.js";
import { processCertificatePdf } from "../dist/certificate-renderer.js";
import { createAccessControl } from "../dist/firebase/external-access.js";
import { digest } from "../dist/repository.js";
import { endlessPdf } from "./support/heavy-pdf.mjs";
import { portalBackend } from "./support/portal-backend.mjs";
import { printed } from "./support/printed.mjs";

/** A fictional fillable form with the fields a certificate copy touches. */
async function formPdf() {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(new Date("2026-01-01T00:00:00Z"));
  pdf.setModificationDate(new Date("2026-01-01T00:00:00Z"));
  const page = pdf.addPage([612, 792]);
  page.drawText("FICTIONAL TEST FORM - NOT EVIDENCE OF INSURANCE", {
    x: 36,
    y: 750,
    size: 12,
  });
  const form = pdf.getForm();
  for (const [index, key] of [
    "date",
    "insured",
    "description",
    "holder",
  ].entries()) {
    const field = form.createTextField(key);
    if (key !== "date") field.enableMultiline();
    field.setMaxLength(400);
    field.addToPage(page, {
      x: 36,
      y: 650 - index * 90,
      width: 520,
      height: 60,
    });
  }
  return Buffer.from(await pdf.save());
}
test("staff attach files to replies, and clients issue certificate copies and ID cards only as the agency allows", async (t) => {
  // The local store, or the hosted one when tests/firebase-auth loads this file.
  const backend = await portalBackend();
  const { tenant, repository, files, store } = backend;
  const member = {
    id: "staff",
    name: "Example Agent",
    email: "agent@example.test",
    role: "admin",
    active: true,
  };
  const owner = {
    id: "owner",
    name: "Example Owner",
    email: "owner@example.test",
    role: "member",
    active: true,
  };
  const members = async () => [member, owner];
  const actor = {
    tenantId: tenant,
    userId: "staff",
    name: member.name,
    role: "admin",
  };
  const service = new AmsService({ repository, members });
  const run = async (kind, action, data, record) =>
    service.execute(actor, {
      id: randomUUID(),
      kind,
      action,
      data,
      reason: "Fictional test",
      ...(record
        ? { recordId: record.id, expectedVersion: record.version }
        : {}),
    });
  const create = async (kind, data) =>
    (await run(kind, "create", data)).records[0];
  const policyFor = async (accountId, line, extra = {}) => {
    const draft = await create("policies", {
      accountId,
      number: `TEST-${randomUUID().slice(0, 8)}`,
      line,
      carrier: "Fictional Carrier",
      effectiveDate: "2026-01-01",
      expirationDate: "2099-01-01",
      premiumCents: 10000,
      coverages: [{ name: "Liability", limit: "$1,000,000" }],
      ...extra,
    });
    return (
      await run(
        "policies",
        "policy.issue",
        { sourceReference: "Fictional test declaration" },
        draft,
      )
    ).records[0];
  };
  const address = {
    line1: "1 Example Road",
    city: "Albany",
    state: "NY",
    postalCode: "12207",
  };
  let account = await create("accounts", { name: "Example Workshop", status: "active", address });
  const other = await create("accounts", { name: "Other Account", status: "active" });
  const liability = await policyFor(account.id, "General liability");
  const vehicle = await create("exposures", {
    accountId: account.id,
    kind: "vehicle",
    name: "Service van",
    values: {
      year: 2024,
      make: "Example",
      model: "Van",
      vin: "TESTVIN0000000001",
    },
  });
  const auto = await policyFor(account.id, "Commercial auto", {
    exposureIds: [vehicle.id],
  });
  const fleet = await policyFor(account.id, "Business auto");

  const deps = {
    store,
    repository,
    files,
    members,
    workspaceName: async () => "Example Agency",
    ...backend.deps,
  };
  const control = backend.db && createAccessControl({
    db: backend.db,
    enabled: true,
    actor: (res) => res.locals.actor,
  });
  async function accessState(state) {
    await backend.db.collection("agency_access").doc(tenant).set({ state });
    control.forget(tenant);
  }
  if (control) {
    await accessState("active");
    deps.hosted.access = async (tenantId) => (await control.access(tenantId)).state;
  }
  const app = express();
  app.use(express.json({ limit: "300kb" }));
  app.use(createPortalRouter(deps));
  app.use(
    createAmsRouter({
      authenticate: (req, res, next) => {
        if (!["staff", "member", "manager"].includes(req.headers.authorization))
          return res.status(401).json({ message: "Unauthorized" });
        const role = req.headers.authorization === "staff" ? "admin" : req.headers.authorization;
        res.locals.actor = { ...actor, role };
        if (control) return control.gate(req, res, next);
        next();
      },
      actor: (req) => req.res.locals.actor,
      enabled: async () => true,
      repository: () => repository,
      files,
      members,
      workspaceName: deps.workspaceName,
      portal: deps,
    }),
  );
  app.use((error, _req, res, _next) =>
    res
      .status(error.status || 500)
      .json({ message: error.message, error: error.code }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await backend.close();
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = (path, token, body) =>
    fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(["staff", "member", "manager"].includes(token)
          ? { Authorization: token }
          : { Authorization: `Bearer ${token}`, ...backend.clientHeaders }),
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const post = async (path, token, body, status = 200) => {
    const res = await call(path, token, body);
    const value = await res.json();
    assert.equal(res.status, status, JSON.stringify(value));
    return value;
  };
  const get = async (path, token) => (await call(path, token)).json();
  const sessionFor = (accountId, email) =>
    backend.session(
      { accountId, name: "Example Client", email },
      {
        invite: (person) => post("/ams/portal/invitations", "staff", person),
        exchange: async (token) =>
          (await post("/portal/session", "", { token })).token,
      },
    );
  const client = await sessionFor(account.id, "client@example.test");
  const stranger = await sessionFor(other.id, "stranger@example.test");

  // An agency-authorized form and a staff-issued certificate prepared from it.
  const register = async (bytes, fields) => {
    const sha256 = fileHash(bytes);
    const id = randomUUID();
    const storageKey = `ams-documents/${tenant}/templates/${id}/${sha256}`;
    await files.put(storageKey, bytes, "application/pdf");
    return (
      await service.registerPdfTemplate(actor, {
        id,
        action: "create",
        kind: "certificatetemplates",
        reason: "Fictional test",
        data: {
          name: "Test form",
          edition: "2026",
          authorization: "Fictional test",
          authorizedBy: actor.userId,
          authorizedAt: new Date().toISOString(),
          storageKey,
          sha256,
          bytes: bytes.length,
          fields,
          requestFingerprint: digest({ id, sha256 }),
        },
      })
    ).records[0];
  };
  const blank = await formPdf();
  const { fields: formFields } = await processCertificatePdf(blank);
  const template = await register(blank, formFields);
  const holderAt = {
    line1: "77 Holder Street",
    city: "Albany",
    state: "NY",
    postalCode: "12207",
  };
  const issue = async (holderName, description, options = {}) => {
    const { form = template } = options;
    const current = await repository.get(tenant, "accounts", account.id);
    let certificate = await create("certificates", {
      accountId: account.id,
      holderName,
      holderAddress: options.holderAddress ?? holderAt,
      policyIds: [liability.id],
      requestedDate: "2026-06-01",
      ...(options.ownerId ? { ownerId: options.ownerId } : {}),
    });
    const fields = {
      date: "06/01/2026",
      insured: "Example Workshop\n1 Example Road",
      description,
      holder: `${holderName}\n77 Holder Street\nAlbany, NY 12207`,
      ...options.fields,
    };
    const bytes = Buffer.from(
      (
        await processCertificatePdf(
          await files.get(template.data.storageKey),
          fields,
        )
      ).bytes,
    );
    const sha256 = fileHash(bytes);
    const documentId = randomUUID();
    const storageKey = `ams-documents/${tenant}/${documentId}/${sha256}`;
    await files.put(storageKey, bytes, "application/pdf");
    const document = (
      await service.createDocument(actor, {
        id: documentId,
        action: "create",
        kind: "documents",
        reason: "Fictional test",
        data: {
          accountId: account.id,
          name: "certificate.pdf",
          mediaType: "application/pdf",
          bytes: bytes.length,
          sha256,
          storageKey,
          category: "certificate",
        },
      })
    ).records.find((r) => r.kind === "documents");
    certificate = (
      await service.prepareCertificate(actor, {
        id: randomUUID(),
        kind: "certificates",
        action: "certificate.prepare",
        recordId: certificate.id,
        expectedVersion: certificate.version,
        reason: "Fictional test",
        data: {
          documentId: document.id,
          preparation: {
            formId: "Test form",
            templateId: form.id,
            templateSha256: form.data.sha256,
            accountVersion: current.version,
            policyVersions: [{ id: liability.id, version: liability.version }],
            fields,
          },
        },
      })
    ).records.find((r) => r.kind === "certificates");
    return (
      await run(
        "certificates",
        "certificate.issue",
        { documentId: document.id, reviewed: true },
        certificate,
      )
    ).records.find((r) => r.kind === "certificates");
  };
  const original = await issue("First Holder LLC", "Operations at job sites.");
  // Each of these would print something wrong on a copy for a different holder.
  const named = await issue(
    "Named Holder Inc",
    "Work performed for Named Holder, Inc. at its premises.",
  );
  const generic = await issue(
    "Generic Holder LLC",
    "Certificate holder is included as an additional insured.",
  );
  const insuredAsHolder = await issue("Example Workshop", "Operations.", {
    holderAddress: address,
    fields: {
      insured: "Example Workshop\n1 Example Road\nAlbany, NY 12207",
      holder: "Example Workshop\n1 Example Road\nAlbany, NY 12207",
    },
  });
  const split = await issue("Split Holder LLC", "Deliver to the site office.", {
    fields: { holder: "Split Holder LLC" },
  });
  const owned = await issue("Owned Holder LLC", "Operations at job sites.", {
    ownerId: owner.id,
  });

  // Nothing is offered until the agency turns it on.
  let seen = await get("/portal/snapshot", client);
  assert.deepEqual(seen.certificates, []);
  assert.deepEqual(seen.idCards, []);
  const copyInput = () => ({
    id: randomUUID(),
    holderName: "New Holder Co",
    line1: "9 Example Plaza",
    line2: "",
    city: "Troy",
    state: "ny",
    postalCode: "12180",
  });
  await post(
    `/portal/certificates/${original.id}/copy`,
    client,
    copyInput(),
    404,
  );
  assert.equal((await call(`/portal/id-cards/${auto.id}`, client)).status, 404);

  // The account's Files list reads and changes which files its clients can open.
  const sharedWith = async (id) =>
    (await get(`/ams/portal/accounts/${id}/shared`, "staff")).shared.sort();
  const firstFile = original.data.documentId;
  const already = await sharedWith(account.id);
  assert.equal(already.includes(firstFile), false);
  for (const shared of [true, false]) {
    await post(`/ams/portal/documents/${firstFile}/share`, "staff", { shared });
    assert.deepEqual(
      await sharedWith(account.id),
      shared ? [...already, firstFile].sort() : already,
    );
    assert.deepEqual(await sharedWith(other.id), []);
    assert.equal(
      (await call(`/portal/documents/${firstFile}/content`, client)).status,
      shared ? 200 : 404,
    );
  }
  for (const [id, who, status] of [
    [randomUUID(), "staff", 404],
    [account.id, client, 401],
  ])
    assert.equal(
      (await call(`/ams/portal/accounts/${id}/shared`, who)).status,
      status,
    );

  const offers = await get(
    `/ams/portal/accounts/${account.id}/self-service`,
    "staff",
  );
  assert.deepEqual(
    offers.certificates
      .map((c) => [c.holderName, c.enabled, Boolean(c.unavailable)])
      .sort(),
    [
      ["Example Workshop", false, true],
      ["First Holder LLC", false, false],
      ["Generic Holder LLC", false, true],
      ["Named Holder Inc", false, true],
      ["Owned Holder LLC", false, false],
      ["Split Holder LLC", false, true],
    ],
  );
  assert.deepEqual(
    offers.idCards
      .map((c) => [c.line, c.vehicles, Boolean(c.unavailable)])
      .sort(),
    [
      ["Business auto", 0, true],
      ["Commercial auto", 1, false],
    ],
  );
  // A standing authorization is an administrator's or manager's decision.
  await post(
    `/ams/portal/certificates/${original.id}/self-service`,
    "member",
    { enabled: true },
    403,
  );
  // Wording that names the original holder would be wrong on anyone else's copy.
  const refusal = await post(
    `/ams/portal/certificates/${named.id}/self-service`,
    "staff",
    { enabled: true },
    409,
  );
  assert.match(refusal.message, /names the original holder/);
  const refused = async (certificate) =>
    (
      await post(
        `/ams/portal/certificates/${certificate.id}/self-service`,
        "staff",
        { enabled: true },
        409,
      )
    ).message;
  assert.match(await refused(generic), /status of their own/);
  // The holder must sit alone in one field: not also the insured, not split up.
  assert.match(await refused(insuredAsHolder), /fields of their own/);
  assert.match(await refused(split), /fields of their own/);
  await post(
    `/ams/portal/id-cards/${fleet.id}`,
    "staff",
    { enabled: true },
    409,
  );
  await post(
    `/ams/portal/id-cards/${liability.id}`,
    "staff",
    { enabled: true },
    404,
  );
  await post(`/ams/portal/certificates/${original.id}/self-service`, "staff", {
    enabled: true,
  });
  await post(`/ams/portal/id-cards/${auto.id}`, "member", { enabled: true });

  seen = await get("/portal/snapshot", client);
  assert.deepEqual(
    seen.certificates.map((c) => [c.id, c.coverage, c.unavailable]),
    [[original.id, "General liability", ""]],
  );
  assert.deepEqual(
    seen.idCards.map((c) => [c.policyId, c.vehicles]),
    [[auto.id, 1]],
  );
  assert.deepEqual((await get("/portal/snapshot", stranger)).certificates, []);
  // Approving another that would print the same copy adds no second choice.
  const allow = (certificate, enabled = true) =>
    post(`/ams/portal/certificates/${certificate.id}/self-service`, "staff", {
      enabled,
    });
  const choices = async () =>
    (await get("/portal/snapshot", client)).certificates.map((c) => c.id);
  await allow(owned);
  assert.deepEqual(await choices(), [owned.id], "the one reviewed last");
  const reworded = await issue("Reworded Holder LLC", "Operations at a warehouse.");
  await allow(reworded);
  assert.deepEqual(await choices(), [reworded.id, owned.id]);
  await allow(owned, false);
  assert.deepEqual(await choices(), [reworded.id, original.id]);

  // Another account's client reaches neither.
  await post(
    `/portal/certificates/${original.id}/copy`,
    stranger,
    copyInput(),
    404,
  );
  assert.equal(
    (await call(`/portal/id-cards/${auto.id}`, stranger)).status,
    404,
  );

  // A form the server can't get through says nothing about the holder they typed.
  const stuck = await issue("Stuck Holder LLC", "Operations on the water.", {
    form: await register(endlessPdf(), formFields),
  });
  await allow(stuck);
  const notMade = await post(`/portal/certificates/${stuck.id}/copy`, client, copyInput(), 503);
  assert.match(notMade.message, /could not be made just now. Try again in a minute/);
  await allow(stuck, false);

  // The copy: same reviewed fields, the new holder, today's date; filed as issued.
  const input = copyInput();
  const copy = await post(
    `/portal/certificates/${original.id}/copy`,
    client,
    input,
  );
  assert.equal(copy.name, "Certificate - New Holder Co.pdf");
  assert.deepEqual(
    await post(`/portal/certificates/${original.id}/copy`, client, input),
    copy,
    "a retry returns the same certificate",
  );
  const pdf = Buffer.from(
    await (
      await call(`/portal/documents/${copy.documentId}/content`, client)
    ).arrayBuffer(),
  );
  const { date, ...rest } = await printed(
    await files.get(template.data.storageKey),
    pdf,
  );
  assert.deepEqual(rest, {
    holder: "New Holder Co\n9 Example Plaza\nTroy, NY 12180",
    insured: "Example Workshop\n1 Example Road",
    description: "Operations at job sites.",
  });
  assert.match(date, /^\d\d\/\d\d\/\d{4}$/);
  assert.notEqual(date, "06/01/2026");
  assert.equal(
    (await call(`/portal/documents/${copy.documentId}/content`, stranger))
      .status,
    404,
  );
  const certificates = (
    await repository.list(tenant, "certificates", {
      limit: 50,
      includeArchived: "false",
    })
  ).items;
  const filed = certificates.filter(
    (c) => c.data.previousCertificateId === original.id,
  );
  assert.equal(filed.length, 1, "one copy, not one per retry");
  assert.equal(filed[0].data.status, "issued");
  assert.equal(filed[0].data.holderName, "New Holder Co");
  assert.equal(filed[0].data.documentId, copy.documentId);
  assert.equal(filed[0].data.deliveries[0].method, "portal");
  assert.match(filed[0].createdBy, /^portal_/);
  assert.equal(
    (await repository.get(tenant, "certificates", original.id)).data.holderName,
    "First Holder LLC",
    "the original is untouched",
  );
  // Making it again starts from what it was made from, or a later one that says the same.
  const again = async () =>
    (await get("/portal/snapshot", client)).issuedCertificates.find(
      (c) => c.documentId === copy.documentId,
    ).offerId;
  assert.equal(await again(), original.id);
  await allow(owned);
  assert.equal(await again(), owned.id);
  for (const certificate of [owned, reworded]) await allow(certificate, false);
  // A client's own copy is not offered onward.
  assert.equal(
    (
      await get(`/ams/portal/accounts/${account.id}/self-service`, "staff")
    ).certificates.some((c) => c.holderName === "New Holder Co"),
    false,
  );
  await post(
    `/portal/certificates/${original.id}/copy`,
    client,
    { ...copyInput(), state: "New York" },
    400,
  );
  // A holder is one line of text; a line break could add wording of the client's own.
  await post(
    `/portal/certificates/${original.id}/copy`,
    client,
    {
      ...copyInput(),
      holderName: "New Holder Co\nADDITIONAL INSURED - WAIVER OF SUBROGATION",
    },
    400,
  );
  // One request ID stands for one holder and address.
  await post(
    `/portal/certificates/${original.id}/copy`,
    client,
    { ...input, line1: "10 Other Road" },
    409,
  );
  // A holder the form cannot print is refused before anything is recorded.
  const drafts = async () =>
    (
      await repository.list(tenant, "certificates", {
        limit: 100,
        includeArchived: "false",
      })
    ).items.filter((c) => c.data.status !== "issued").length;
  const before = await drafts();
  await post(
    `/portal/certificates/${original.id}/copy`,
    client,
    { ...copyInput(), holderName: "Łódź Fictional Sp" },
    422,
  );
  await post(
    `/portal/certificates/${original.id}/copy`,
    client,
    { ...copyInput(), holderName: "Łódź Holder" },
    422,
  );
  assert.equal(await drafts(), before, "no unfinished certificate is left");
  // What staff withdraw stays withdrawn: a replay does not hand the PDF back.
  await run("certificates", "certificate.void", {}, filed[0]);
  await post(`/ams/portal/documents/${copy.documentId}/share`, "staff", {
    shared: false,
  });
  await post(`/portal/certificates/${original.id}/copy`, client, input, 409);
  assert.equal(
    (await call(`/portal/documents/${copy.documentId}/content`, client)).status,
    404,
  );
  // A copy keeps the original's owner, so the offer pauses when they leave the team.
  const offered = async (holderName) =>
    (
      await get(`/ams/portal/accounts/${account.id}/self-service`, "staff")
    ).certificates.find((c) => c.holderName === holderName);
  assert.equal((await offered("Owned Holder LLC")).unavailable, "");
  owner.active = false;
  assert.match((await offered("Owned Holder LLC")).unavailable, /owner/);
  assert.equal(owned.data.ownerId, owner.id);

  // ID cards come from the policy record and only for the client's own policy.
  const cards = await call(`/portal/id-cards/${auto.id}`, client);
  assert.equal(cards.status, 200);
  assert.equal(cards.headers.get("content-type"), "application/pdf");
  assert.equal(
    Buffer.from(await cards.arrayBuffer())
      .subarray(0, 5)
      .toString(),
    "%PDF-",
  );
  assert.equal(
    (await call(`/ams/portal/id-cards/${auto.id}/preview`, "staff")).status,
    200,
  );
  await post(`/ams/portal/id-cards/${auto.id}`, "staff", { enabled: false });
  assert.equal((await call(`/portal/id-cards/${auto.id}`, client)).status, 404);
  // A policy number that cannot be printed in full is never shortened to fit.
  const long = await policyFor(account.id, "Commercial auto", {
    number: `TEST-${"9".repeat(70)}`,
    exposureIds: [vehicle.id],
  });
  assert.match(
    (
      await post(
        `/ams/portal/id-cards/${long.id}`,
        "staff",
        { enabled: true },
        409,
      )
    ).message,
    /too long/,
  );

  // Once the account changes, the reviewed fields may be stale: copies pause.
  account = (await run("accounts", "update", { phone: "555-0101" }, account))
    .records[0];
  seen = await get("/portal/snapshot", client);
  assert.equal(seen.certificates.length, 1);
  assert.match(seen.certificates[0].unavailable, /Send a request/);
  await post(
    `/portal/certificates/${original.id}/copy`,
    client,
    copyInput(),
    409,
  );
  assert.match(
    (await get(`/ams/portal/accounts/${account.id}/self-service`, "staff"))
      .certificates[0].unavailable,
    /account changed/,
  );

  // Files on replies: filed to the request's account, shared only with a client update.
  const request = await post("/portal/requests", client, {
    id: randomUUID(),
    kind: "certificate",
    title: "Certificate for a lease",
    body: "Please send a certificate.",
    policyId: liability.id,
  });
  const upload = async (accountId) => {
    const bytes = Buffer.from("Fictional attachment");
    const res = await fetch(
      `${url}/ams/accounts/${accountId}/documents?commandId=${randomUUID()}&category=certificate`,
      {
        method: "POST",
        headers: {
          Authorization: "staff",
          "Content-Type": "application/octet-stream",
          "x-file-name": "attachment.txt",
        },
        body: bytes,
      },
    );
    assert.equal(res.status < 300, true);
    return (await res.json()).records.find((r) => r.kind === "documents").id;
  };
  const mine = await upload(account.id);
  const theirs = await upload(other.id);
  await post(
    `/ams/portal/requests/${request.id}/update`,
    "staff",
    {
      id: randomUUID(),
      version: 1,
      status: "in_progress",
      ownerId: null,
      body: "",
      attachments: [mine],
    },
    400,
  );
  await post(
    `/ams/portal/requests/${request.id}/update`,
    "staff",
    {
      id: randomUUID(),
      version: 1,
      status: "in_progress",
      ownerId: null,
      body: "Here it is.",
      attachments: [mine, theirs],
    },
    422,
  );
  assert.equal(
    (await call(`/portal/documents/${mine}/content`, client)).status,
    404,
  );
  const internal = await upload(account.id);
  await post(`/ams/portal/requests/${request.id}/notes`, "staff", {
    id: randomUUID(),
    version: 1,
    body: "Underwriter worksheet attached.",
    attachments: [internal],
  });
  const command = {
    id: randomUUID(),
    version: 2,
    status: "completed",
    ownerId: null,
    body: "Here it is.",
    attachments: [mine],
  };
  const send = () => post(`/ams/portal/requests/${request.id}/update`, "staff", command);
  const [updated, duplicate] = await Promise.all([send(), send()]);
  assert.deepEqual(duplicate, updated);
  assert.deepEqual(
    updated.messages
      .filter((m) => m.attachments)
      .map((m) => [m.audience, m.attachments[0].id]),
    [
      ["internal", internal],
      ["team", mine],
    ],
  );
  const conversation = (await get("/portal/snapshot", client)).requests.find(
    (r) => r.id === request.id,
  );
  assert.deepEqual(
    conversation.messages.flatMap((m) => m.attachments ?? []),
    [{ id: mine, name: "attachment.txt", bytes: 20 }],
    "the client sees the file sent to them and not the internal one",
  );
  assert.equal(
    (await call(`/portal/documents/${mine}/content`, client)).status,
    200,
  );
  assert.equal(
    (await call(`/portal/documents/${internal}/content`, client)).status,
    404,
  );
  await post(`/ams/portal/documents/${mine}/share`, "staff", { shared: false });
  assert.deepEqual(await send(), updated);
  assert.equal((await call(`/portal/documents/${mine}/content`, client)).status, 404);
  await post(
    `/portal/requests/${request.id}/reply`,
    client,
    { id: randomUUID(), version: 3, body: "Thanks.", attachments: [mine] },
    422,
  );

  if (control) {
    const second = await sessionFor(account.id, "second@example.test");
    const grant = await store.authenticate(client);
    const revoke = `/ams/portal/invitations/${grant.id}/revoke`;
    await post(`/ams/portal/documents/${mine}/share`, "staff", { shared: true });
    await accessState("suspended");
    await post(revoke, "staff", {}, 402);
    await accessState("pending");
    await post(revoke, "manager", {}, 402);
    await accessState("read_only");
    await post(revoke, "member", {}, 402);
    await post("/ams/portal/invitations", "manager", {}, 402);
    await post(`/ams/portal/documents/${mine}/share`, "staff", { shared: false }, 402);
    assert.equal((await call(`/portal/documents/${mine}/content`, client)).status, 200);
    await post(revoke, "manager", {});
    assert.equal((await call("/portal/snapshot", client)).status, 401);
    assert.equal((await call(`/portal/documents/${mine}/content`, client)).status, 401);
    assert.equal((await call("/portal/snapshot", second)).status, 200);
    assert.equal((await call(`/portal/documents/${mine}/content`, second)).status, 200);
    const audit = await backend.db
      .collection("portal_agencies")
      .doc(tenant)
      .collection("audit")
      .where("target", "==", grant.id)
      .get();
    const revocations = audit.docs.filter(
      (d) => d.get("action") === "revoke" && d.get("actor") === actor.userId,
    );
    assert.equal(revocations.length, 1);
    const secondGrant = await store.authenticate(second);
    await post(`/ams/portal/invitations/${secondGrant.id}/revoke`, "staff", {});
    assert.equal((await call("/portal/snapshot", second)).status, 401);
  }
});
