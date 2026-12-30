// What an agency decides each client sees: which policies, a coming end of one, and the
// certificates they were given.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import express from "express";
import { PDFDocument } from "pdf-lib";
import { AmsService } from "../dist/service.js";
import { createAmsRouter } from "../dist/routes.js";
import { createPortalRouter } from "../dist/portal-routes.js";
import { renewalPrompts } from "../dist/portal-visibility.js";
import { portalBackend } from "./support/portal-backend.mjs";
import { printed } from "./support/printed.mjs";

const ROLES = ["admin", "member", "viewer", "elsewhere"];
/** An agency with one client who has signed in, and another who may see none of it. */
async function agency(t) {
  // The local store, or the hosted one when tests/firebase-auth loads this file.
  const backend = await portalBackend();
  const { tenant, repository, files, store } = backend;
  const actor = { tenantId: tenant, userId: "staff", name: "Example Agent", role: "admin" };
  const members = async () => [
    { id: "staff", name: actor.name, email: "agent@example.test", role: "admin", active: true },
  ];
  const deps = {
    store,
    repository,
    files,
    members,
    workspaceName: async () => "Example Agency",
    ...backend.deps,
  };
  const app = express();
  app.use(express.json({ limit: "300kb" }));
  app.use(createPortalRouter(deps));
  app.use(
    createAmsRouter({
      authenticate: (req, res, next) =>
        ROLES.includes(req.headers.authorization)
          ? next()
          : res.status(401).json({ message: "Unauthorized" }),
      actor: ({ headers: { authorization: role } }) =>
        role === "elsewhere"
          ? { ...actor, tenantId: "another-agency" }
          : { ...actor, role },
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
  const call = (path, who, body) =>
    fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(ROLES.includes(who)
          ? { Authorization: who }
          : { Authorization: `Bearer ${who}`, ...backend.clientHeaders }),
        ...(Buffer.isBuffer(body)
          ? { "Content-Type": "application/octet-stream", "x-file-name": "file.txt" }
          : { "Content-Type": "application/json" }),
      },
      body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
  const post = async (path, who, body, status = 200) => {
    const res = await call(path, who, body);
    const value = await res.json();
    assert.equal(res.status, status, `${path}: ${JSON.stringify(value)}`);
    return value;
  };
  const get = async (path, who) => (await call(path, who)).json();

  const service = new AmsService({ repository, members });
  const run = async (kind, action, data, record) =>
    (
      await service.execute(actor, {
        id: randomUUID(),
        kind,
        action,
        data,
        reason: "Fictional test",
        ...(record ? { recordId: record.id, expectedVersion: record.version } : {}),
      })
    ).records.find((row) => row.kind === kind);
  const account = await run("accounts", "create", {
    name: "Example Workshop",
    status: "active",
    address: { line1: "1 Example Road", city: "Albany", state: "NY", postalCode: "12207" },
  });
  const other = await run("accounts", "create", { name: "Other Account", status: "active" });
  const draft = (line, more) =>
    run("policies", "create", {
      accountId: account.id,
      number: `TEST-${randomUUID().slice(0, 8)}`,
      line,
      carrier: "Fictional Carrier",
      effectiveDate: "2026-01-01",
      expirationDate: "2099-01-01",
      premiumCents: 10000,
      coverages: [{ name: "Each occurrence", limit: "$1,000,000" }],
      ...more,
    });
  const issued = async (line, more) =>
    run(
      "policies",
      "policy.issue",
      { sourceReference: "Fictional declarations" },
      await draft(line, more),
    );
  const renew = async (policy, number, expirationDate) => {
    const { records } = await post("/ams/commands", "admin", {
      id: randomUUID(),
      kind: "policies",
      action: "policy.renew",
      recordId: policy.id,
      expectedVersion: policy.version,
      reason: "Fictional renewal",
      data: {
        number,
        effectiveDate: policy.data.expirationDate,
        expirationDate,
        premiumCents: 5000,
        sourceReference: "Fictional declarations",
      },
    });
    const next = records.find((row) => row.kind === "policies" && row.id !== policy.id);
    return next.data.status === "draft"
      ? run("policies", "policy.issue", { sourceReference: "Fictional declarations" }, next)
      : next;
  };
  const session = (accountId, email) =>
    backend.session(
      { accountId, name: "Example Client", email },
      {
        invite: (person) => post("/ams/portal/invitations", "admin", person),
        exchange: async (token) => (await post("/portal/session", "", { token })).token,
      },
    );
  return {
    ...{ repository, tenant, call, post, get, run, account, other, draft, issued, renew },
    client: await session(account.id, "client@example.test"),
    stranger: await session(other.id, "stranger@example.test"),
    /** What the agency decided about this client: each policy, certificate and ID card. */
    choices: () => get(`/ams/portal/accounts/${account.id}/self-service`, "admin"),
    settings: async () =>
      (await get(`/ams/portal/accounts/${account.id}/self-service`, "admin")).policies,
    show: (policy, part, shown, who = "member", status = 200) =>
      post(`/ams/portal/policies/${policy.id}/visibility`, who, { part, shown }, status),
    share: (documentId, shared = true) =>
      post(`/ams/portal/documents/${documentId}/share`, "member", { shared }),
  };
}

test("a client sees every issued policy except the ones the agency hides", async (t) => {
  const f = await agency(t);
  const van = await f.run("exposures", "create", {
    accountId: f.account.id,
    kind: "vehicle",
    name: "Service van",
    values: { year: 2024, make: "Example", model: "Van", vin: "TESTVIN0000000001" },
  });
  const liability = await f.issued("General liability");
  const auto = await f.issued("Commercial auto", { exposureIds: [van.id] });
  const waiting = await f.draft("Umbrella");
  const file = async (name, policy) => {
    const { records } = await f.post(
      `/ams/accounts/${f.account.id}/documents?${new URLSearchParams({
        commandId: randomUUID(),
        category: "policy",
        policyId: policy.id,
      })}`,
      "member",
      Buffer.from(`Fictional ${name}`),
      201,
    );
    const document = records.find((row) => row.kind === "documents");
    await f.share(document.id);
    return document.id;
  };
  const files = { liability: await file("liability", liability), draft: await file("draft", waiting) };
  await f.post(`/ams/portal/id-cards/${auto.id}`, "member", { enabled: true });

  const lines = ({ policies }) => policies.map(({ line }) => line).sort();
  const policyOf = ({ documents }, id) => documents.find((row) => row.id === id).policyId;
  let seen = await f.get("/portal/snapshot", f.client);
  assert.deepEqual(lines(seen), ["Commercial auto", "General liability"]);
  assert.equal(policyOf(seen, files.liability), liability.id, "a file says which policy it is for");
  assert.equal(policyOf(seen, files.draft), null, "but never names a draft");
  assert.equal(seen.idCards.length, 1);
  assert.deepEqual(
    (await f.settings()).map(({ line, visible, notice }) => [line, visible, notice]).sort(),
    [
      ["Commercial auto", true, undefined],
      ["General liability", true, undefined],
    ],
  );

  // Hidden everywhere a client could look or ask, and only from the client.
  await f.show(liability, "policy", false);
  await f.show(auto, "policy", false);
  seen = await f.get("/portal/snapshot", f.client);
  assert.deepEqual(lines(seen), []);
  assert.deepEqual(seen.idCards, []);
  assert.equal(policyOf(seen, files.liability), null, "a shared file stays, without the policy");
  assert.deepEqual((await f.get("/portal/export", f.client)).policies, []);
  assert.equal((await f.call(`/portal/id-cards/${auto.id}`, f.client)).status, 404);
  assert.match((await f.choices()).idCards[0].unavailable, /hidden from the client/);
  const request = () => ({
    id: randomUUID(),
    kind: "message",
    title: "A question",
    body: "About this policy.",
    policyId: liability.id,
  });
  await f.post("/portal/requests", f.client, request(), 404);
  assert.deepEqual(lines(await f.get("/ams/portal/snapshot", "member")), [
    "Commercial auto",
    "General liability",
  ]);
  assert.deepEqual((await f.settings()).map(({ visible }) => visible), [false, false]);

  await f.show(liability, "policy", true);
  assert.deepEqual(lines(await f.get("/portal/snapshot", f.client)), ["General liability"]);
  await f.post("/portal/requests", f.client, request());

  // Someone who works the account decides, and never for another agency's client.
  await f.show(liability, "policy", false, "viewer", 403);
  await f.show(liability, "policy", false, "elsewhere", 404);
  await f.show(waiting, "policy", false, "member", 404);
  await f.show({ id: randomUUID() }, "policy", false, "member", 404);
  const path = `/ams/portal/policies/${liability.id}/visibility`;
  assert.equal((await f.call(path, f.client, { part: "policy", shown: false })).status, 401);
  await f.post(path, "member", { part: "premium", shown: false }, 400);
  assert.deepEqual(lines(await f.get("/portal/snapshot", f.client)), ["General liability"]);
});

test("only active terms in the next 90 days prompt a renewal question", () => {
  const term = (id, expirationDate, effectiveDate = "2026-01-01") => ({
    id, data: { status: "active", accountId: "sample", expirationDate, effectiveDate },
  });
  const terms = [
    term("30", "2027-01-31"), term("90", "2027-04-01"),
    term("91", "2027-04-02"), term("330", "2027-11-27"),
    term("ended", "2027-01-01"), term("scheduled", "2027-03-01", "2027-02-01"),
  ];
  assert.deepEqual([...renewalPrompts(terms, "2027-01-01").keys()], ["30", "90"]);
});

test("only a visible next term or shared notice displaces the client's renewal question", async (t) => {
  const f = await agency(t);
  const now = Date.now();
  const day = (offset) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
  const current = await f.issued("Commercial property", {
    effectiveDate: day(-335), expirationDate: day(30),
  });
  const view = async (term) =>
    (await f.get("/portal/snapshot", f.client)).policies.find((p) => p.id === term.id);
  assert.equal((await view(current)).renewalPrompt, true);
  const next = await f.renew(current, "PROP-2", day(395));
  assert.equal((await view(current)).renewalPrompt, undefined);
  assert.equal((await view(next)).renewalPrompt, undefined);
  await f.show(next, "policy", false);
  assert.equal(await view(next), undefined);
  assert.equal((await view(current)).renewalPrompt, true);

  const auto = await f.issued("Commercial auto", {
    effectiveDate: day(-320), expirationDate: day(45),
  });
  const changed = await f.run("policies", "policy.cancel", {
    effectiveDate: day(15), sourceReference: "Fictional notice",
  }, auto);
  assert.equal((await view(changed)).notice, undefined);
  assert.equal((await view(changed)).renewalPrompt, true);
  await f.show(changed, "notice", true);
  assert.equal((await view(changed)).notice.date, day(15));
  assert.equal((await view(changed)).renewalPrompt, undefined);
  assert.deepEqual((await f.get("/portal/snapshot", f.stranger)).policies, []);
});

test("a renewal stays as the term before it was left, until the agency decides about it", async (t) => {
  const f = await agency(t);
  const { renew } = f;
  const seen = async () =>
    (await f.get("/portal/snapshot", f.client)).policies.map(({ number }) => number).sort();
  const first = await f.issued("Key person life", { number: "KEY-1", expirationDate: "2096-01-01" });
  assert.deepEqual(await seen(), ["KEY-1"]);

  // Hidden once, a policy doesn't come back by itself when it renews.
  await f.show(first, "policy", false);
  const second = await renew(first, "KEY-2", "2097-01-01");
  const third = await renew(second, "KEY-3", "2098-01-01");
  assert.deepEqual(await seen(), []);
  assert.deepEqual((await f.settings()).map(({ visible }) => visible), [false, false, false]);
  const ask = { kind: "message", title: "A question", body: "About it.", policyId: third.id };
  await f.post("/portal/requests", f.client, { id: randomUUID(), ...ask }, 404);

  // Each term is a choice of its own: showing one doesn't bring up the one after it,
  // and hiding an old one takes nothing else away.
  await f.show(second, "policy", true);
  assert.deepEqual(await seen(), ["KEY-2"]);
  await f.show(third, "policy", true);
  await f.show(second, "policy", false);
  assert.deepEqual(await seen(), ["KEY-3"]);
  await f.post("/portal/requests", f.client, { id: randomUUID(), ...ask });
  await renew(third, "KEY-4", "2099-01-01");
  assert.deepEqual(await seen(), ["KEY-3", "KEY-4"]);
});

test("a coming cancellation or non-renewal waits for the agency to show it", async (t) => {
  const f = await agency(t);
  let policy = await f.issued("General liability");
  const shown = async () => (await f.get("/portal/snapshot", f.client)).policies[0].notice;
  const cancel = async (effectiveDate) => {
    policy = await f.run(
      "policies",
      "policy.cancel",
      { effectiveDate, sourceReference: "Fictional notice" },
      policy,
    );
  };
  const refused = await f.show(policy, "notice", true, "member", 409);
  assert.match(refused.message, /no coming cancellation or non-renewal/);

  await cancel("2098-03-01");
  assert.equal(await shown(), undefined, "nothing appears by itself");
  assert.deepEqual((await f.settings())[0].notice, {
    kind: "cancellation",
    date: "2098-03-01",
    shown: false,
  });
  await f.show(policy, "notice", true);
  assert.deepEqual(await shown(), { kind: "cancellation", date: "2098-03-01" });
  assert.equal((await f.settings())[0].notice.shown, true);
  await f.show(policy, "notice", false);
  assert.equal(await shown(), undefined);
  await f.show(policy, "notice", true);

  // Reinstated, then cancelled again: the new notice is a new decision.
  policy = await f.run(
    "policies",
    "policy.reinstate",
    { effectiveDate: "2098-03-01", sourceReference: "Fictional reinstatement" },
    policy,
  );
  assert.equal(await shown(), undefined);
  await cancel("2098-09-01");
  assert.equal(await shown(), undefined);
  assert.equal((await f.settings())[0].notice.date, "2098-09-01");

  policy = await f.issued("Umbrella", { expirationDate: "2098-01-01" });
  policy = await f.run(
    "policies",
    "policy.nonrenew",
    { noticeDate: "2026-01-02", sourceReference: "Fictional notice" },
    policy,
  );
  await f.show(policy, "notice", true);
  const { policies } = await f.get("/portal/snapshot", f.client);
  assert.deepEqual(policies.find(({ id }) => id === policy.id).notice, {
    kind: "nonrenewal",
    date: "2098-01-01",
  });
});

/** Adds a form and makes issued certificates on it, as the staff screen does. */
async function certificates(f, form) {
  const made = async (holderName, { policies, fields, reviewed = true }, status = 200) => {
    const account = await f.repository.get(f.tenant, "accounts", f.account.id);
    const body = {
      commandId: randomUUID(),
      templateId: form.id,
      accountVersion: account.version,
      policyVersions: policies.map(({ id, version }) => ({ id, version })),
      fields,
      request: {
        accountId: account.id,
        policyIds: policies.map(({ id }) => id),
        holderId: null,
        holderName,
        holderAddress: { line1: "77 Holder Street", city: "Albany", state: "NY", postalCode: "12207" },
        holderEmail: "",
        description: "INTERNAL REQUEST NOTE",
        serviceId: null,
        ownerId: null,
        requestedDate: "2026-06-01",
      },
      ...(reviewed ? { reviewed } : {}),
    };
    const result = await f.post("/ams/certificates/make", "member", body, status);
    return result.records?.find((row) => row.kind === "certificates") ?? result;
  };
  return made;
}
/** The form OpenAMS draws, with the holder every certificate here is made out to. */
async function drawnForm(f) {
  const { records } = await f.post(
    "/ams/certificate-templates/standard",
    "admin",
    { commandId: randomUUID() },
    201,
  );
  const make = await certificates(f, records[0]);
  return (holder, more) =>
    make(holder, {
      fields: {
        Insured: "Example Workshop",
        "Certificate holder": `${holder}\n77 Holder Street\nAlbany, NY 12207`,
      },
      ...more,
    });
}
const outdatedFor = async (f) =>
  Object.fromEntries(
    (await f.get("/portal/snapshot", f.client)).issuedCertificates.map((row) => [
      row.holderName,
      row.outdated,
    ]),
  );

test("a client finds the certificates they were given, and hears when one is out of date", async (t) => {
  const f = await agency(t);
  const make = await drawnForm(f);
  let liability = await f.issued("General liability");
  let auto = await f.issued("Commercial auto", { expirationDate: "2098-06-01" });
  const first = await make("First Holder LLC", { policies: [liability] });
  const both = await make("Second Holder LLC", { policies: [liability, auto] });
  const unfinished = await make("Third Holder LLC", { policies: [liability], reviewed: false });

  const seen = async (who = f.client) => (await f.get("/portal/snapshot", who)).issuedCertificates;
  const outdated = () => outdatedFor(f);
  assert.deepEqual(await seen(), [], "issuing one shares nothing");
  for (const { data } of [first, both, unfinished]) await f.share(data.documentId);
  const listed = await seen();
  assert.deepEqual(
    listed.map((row) => row.holderName),
    ["Second Holder LLC", "First Holder LLC"],
    "newest first, without the one nobody has issued",
  );
  assert.deepEqual(listed[1], {
    id: first.id,
    accountId: f.account.id,
    documentId: first.data.documentId,
    name: "Certificate - First Holder LLC.pdf",
    holderName: "First Holder LLC",
    holderAddress: {
      line1: "77 Holder Street",
      line2: "",
      city: "Albany",
      state: "NY",
      postalCode: "12207",
    },
    coverage: "General liability",
    issuedAt: first.data.issuedAt,
    coverageEnds: "2099-01-01",
    outdated: "",
  });
  assert.equal(listed[0].coverageEnds, "2098-06-01", "the first of its policies to end");
  assert.doesNotMatch(JSON.stringify(listed), /INTERNAL REQUEST NOTE/);
  assert.deepEqual(await seen(f.stranger), []);

  // A new phone number changes nothing printed on them. A new limit does.
  await f.run(
    "accounts",
    "update",
    { phone: "555-0101" },
    await f.repository.get(f.tenant, "accounts", f.account.id),
  );
  assert.deepEqual(await outdated(), { "First Holder LLC": "", "Second Holder LLC": "" });
  auto = await f.run(
    "policies",
    "policy.endorse",
    {
      effectiveDate: "2026-06-01",
      premiumDeltaCents: 0,
      coverages: [{ name: "Each occurrence", limit: "$500,000" }],
      sourceReference: "Fictional endorsement",
    },
    auto,
  );
  let state = await outdated();
  assert.equal(state["First Holder LLC"], "");
  assert.match(state["Second Holder LLC"], /policy changed after this was issued/);
  liability = await f.run(
    "policies",
    "policy.cancel",
    { effectiveDate: "2026-06-02", sourceReference: "Fictional notice" },
    liability,
  );
  state = await outdated();
  assert.match(state["First Holder LLC"], /has ended/);
  assert.match(state["Second Holder LLC"], /has ended/);
  await f.run("certificates", "certificate.void", {}, first);
  assert.match((await outdated())["First Holder LLC"], /withdrew this certificate/);
  await f.share(first.data.documentId, false);
  assert.deepEqual(Object.keys(await outdated()), ["Second Holder LLC"]);
});

test("a policy about to be cancelled stops a client's copies, and says so only if the agency does", async (t) => {
  const f = await agency(t);
  const make = await drawnForm(f);
  let policy = await f.issued("General liability");
  policy = await f.run(
    "policies",
    "policy.cancel",
    { effectiveDate: "2098-03-01", sourceReference: "Fictional notice" },
    policy,
  );
  // Staff can still issue one: the coverage is in force until then.
  const certificate = await make("First Holder LLC", { policies: [policy] });
  await f.share(certificate.data.documentId);
  const refused = await f.post(
    `/ams/portal/certificates/${certificate.id}/self-service`,
    "admin",
    { enabled: true },
    409,
  );
  assert.match(refused.message, /has a cancellation coming/);
  assert.deepEqual(await outdatedFor(f), { "First Holder LLC": "" }, "the notice isn't shown");
  await f.show(policy, "notice", true);
  assert.match((await outdatedFor(f))["First Holder LLC"], /set to cancel. Ask your agency/);
});

test("a policy from an account merged into the client's doesn't make its certificates look wrong", async (t) => {
  const f = await agency(t);
  const make = await drawnForm(f);
  const duplicate = await f.run("accounts", "create", { name: "Example Workshop 2", status: "active" });
  const policy = await f.issued("General liability", { accountId: duplicate.id });
  const target = await f.repository.get(f.tenant, "accounts", f.account.id);
  await f.run(
    "accounts",
    "account.consolidate",
    { targetId: target.id, targetVersion: target.version },
    await f.repository.get(f.tenant, "accounts", duplicate.id),
  );
  const certificate = await make("First Holder LLC", {
    policies: [await f.repository.get(f.tenant, "policies", policy.id)],
  });
  await f.share(certificate.data.documentId);
  assert.deepEqual(await outdatedFor(f), { "First Holder LLC": "" });
});

test("a client's copy fills each of the holder's boxes on a form that splits them", async (t) => {
  const f = await agency(t);
  const boxes = {
    Dated: "cert.date",
    Insured: "insured.name",
    "Holder name": "cert.holderName",
    "Holder street": "cert.holder.line1",
    "Holder suite": "cert.holder.line2",
    "Holder city": "cert.holder.city",
    "Holder state": "cert.holder.state",
    "Holder postal code": "cert.holder.postalCode",
    "GL ADDL INSD": "manual",
    Notes: "manual",
  };
  const upload = async (name, keys) => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([612, 792]);
    page.drawText("FICTIONAL FORM - NOT EVIDENCE OF INSURANCE", { x: 36, y: 750, size: 12 });
    for (const [index, key] of keys.entries())
      pdf
        .getForm()
        .createTextField(key)
        .addToPage(page, { x: 36, y: 700 - index * 40, width: 400, height: 20 });
    const { records } = await f.post(
      `/ams/certificate-templates?${new URLSearchParams({
        commandId: randomUUID(),
        name,
        edition: "Test 1",
        authorization: "Fictional test",
        authorized: "true",
      })}`,
      "admin",
      Buffer.from(await pdf.save()),
      201,
    );
    return records[0];
  };
  const matched = (form, sources) =>
    f.run(
      "certificatetemplates",
      "template.map",
      { mapping: form.data.fields.map(({ pdfKey }) => sources[pdfKey]) },
      form,
    );
  const blank = await upload("Split form", Object.keys(boxes));
  const filled = {
    Dated: "06/01/2026",
    Insured: "Example Workshop",
    "Holder name": "First Holder LLC",
    "Holder street": "77 Holder Street",
    "Holder suite": "",
    "Holder city": "Albany",
    "Holder state": "NY",
    "Holder postal code": "12207",
    "GL ADDL INSD": "N",
    Notes: "Operations at job sites.",
  };
  const policies = [await f.issued("General liability")];
  const offer = async (certificate, status) =>
    f.post(
      `/ams/portal/certificates/${certificate.id}/self-service`,
      "admin",
      { enabled: true },
      status,
    );

  // Until the agency says which boxes are the holder's, nobody guesses.
  const guess = await (await certificates(f, blank))("First Holder LLC", {
    policies,
    fields: filled,
  });
  assert.match((await offer(guess, 409)).message, /A manager can match the form's fields/);

  const make = await certificates(f, await matched(blank, boxes));
  const original = await make("First Holder LLC", { policies, fields: filled });
  await offer(original, 200);
  // A box can't say something other than the record that goes with it.
  const mixed = { ...filled, "Holder city": "Troy" };
  assert.equal(
    (await make("First Holder LLC", { policies, fields: mixed }, 422)).error,
    "holder_mismatch",
  );
  const named = await make("First Holder LLC", {
    policies,
    fields: { ...filled, Notes: "For First Holder LLC at its site." },
  });
  assert.match((await offer(named, 409)).message, /names the original holder/);
  // This form takes a letter where others have a box to tick.
  for (const answer of ["Y", "X", "yes"]) {
    const insured = await make("First Holder LLC", {
      policies,
      fields: { ...filled, "GL ADDL INSD": answer },
    });
    assert.match((await offer(insured, 409)).message, /status of their own/);
  }

  const issue = (status, certificate = original, more = {}) =>
    f.post(
      `/portal/certificates/${certificate.id}/copy`,
      f.client,
      {
        id: randomUUID(),
        holderName: "New Holder Co",
        line1: "9 Example Plaza",
        line2: "Suite 4",
        city: "Troy",
        state: "NY",
        postalCode: "12180",
        ...more,
      },
      status,
    );
  /** What the client's copy prints in each box of the form it is made on. */
  const boxesOf = async ({ documentId }, form) => {
    const [page, copy] = await Promise.all(
      [
        f.call(`/ams/certificate-templates/${form.id}/content`, "admin"),
        f.call(`/portal/documents/${documentId}/content`, f.client),
      ].map(async (answer) => (await answer).arrayBuffer()),
    );
    return printed(page, copy);
  };
  // A hidden policy prints on nothing the client makes, until it is shown again.
  await f.show(policies[0], "policy", false);
  assert.deepEqual((await f.get("/portal/snapshot", f.client)).certificates, []);
  await issue(409);
  assert.match((await offer(original, 409)).message, /hidden from the client/);
  const paused = (await f.choices()).certificates.find(({ id }) => id === original.id);
  assert.equal(paused.enabled, true, "the agency's choice is kept");
  assert.match(paused.unavailable, /hidden from the client/);
  await f.show(policies[0], "policy", true);
  assert.equal((await f.get("/portal/snapshot", f.client)).certificates[0].unavailable, "");
  const { Dated, ...rest } = await boxesOf(await issue(200), blank);
  assert.deepEqual(rest, {
    Insured: "Example Workshop",
    "Holder name": "New Holder Co",
    "Holder street": "9 Example Plaza",
    "Holder suite": "Suite 4",
    "Holder city": "Troy",
    "Holder state": "NY",
    "Holder postal code": "12180",
    "GL ADDL INSD": "N",
    Notes: "Operations at job sites.",
  });
  assert.match(Dated, /^\d\d\/\d\d\/\d{4}$/);
  assert.notEqual(Dated, filled.Dated, "the copy carries the day it was made");
  // It joins the client's own list right away.
  const { issuedCertificates } = await f.get("/portal/snapshot", f.client);
  assert.deepEqual(
    issuedCertificates.map(({ holderName, outdated }) => [holderName, outdated]),
    [["New Holder Co", ""]],
  );

  // Other forms print the town on one line and have no place for a suite. Nothing about
  // either holder may go missing or stay behind on those.
  const short = {
    Insured: "insured.name",
    "Holder name": "cert.holderName",
    "Holder street": "cert.holder.line1",
    "Holder town": "cert.holder.cityLine",
  };
  const plain = await upload("Short form", Object.keys(short));
  const fields = {
    Insured: "Example Workshop",
    "Holder name": "First Holder LLC",
    "Holder street": "77 Holder Street",
    "Holder town": "Albany, NY 12207",
  };
  const byHand = await certificates(f, await matched(plain, { ...short, "Holder town": "manual" }));
  await offer(await byHand("First Holder LLC", { policies, fields }), 409);
  const second = await upload("Short form 2", Object.keys(short));
  const whole = await certificates(f, await matched(second, short));
  const offered = await whole("First Holder LLC", { policies, fields });
  await offer(offered, 200);
  const count = async () =>
    (await f.repository.list(f.tenant, "certificates", { accountId: f.account.id, limit: 100 }))
      .items.length;
  const before = await count();
  const noRoom = await issue(422, offered);
  assert.equal(noRoom.error, "holder_unprintable");
  assert.match(noRoom.message, /no separate place for a suite/);
  assert.equal(await count(), before, "nothing was recorded");
  assert.deepEqual(await boxesOf(await issue(200, offered, { line2: "" }), second), {
    Insured: "Example Workshop",
    "Holder name": "New Holder Co",
    "Holder street": "9 Example Plaza",
    "Holder town": "Troy, NY 12180",
  });
});
