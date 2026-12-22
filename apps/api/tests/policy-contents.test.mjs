// A policy that holds everything on it: entered once, then read by a certificate, an
// application, endorsements and the next term. Runs on both storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import {
  certificateValues,
  contentsOf,
  itemLine,
  unlistedItems,
} from "@openams/contracts";
import { AmsService } from "../dist/service.js";
import { openRepository } from "./support/backend.mjs";
import { setup } from "./support/submission-fixture.mjs";

const tenant = "fictional-contents";
const people = [["manager-1", "manager"], ["member-1", "member"], ["books-1", "accountant"]].map(
  ([id, role]) => ({ id, role, name: `Fictional ${id}`, email: `${id}@example.test`, active: true }),
);
const as = (id) => ({ userId: id, tenantId: tenant, role: people.find((p) => p.id === id).role, name: `Fictional ${id}` });
const refused = (promise, code) =>
  assert.rejects(promise, (error) => (assert.equal(error.code, code, error.message), true));

/** Two vans, one of them financed, and a driver: what a carrier's declarations list. */
function fleet() {
  const [van, truck, driver] = [randomUUID(), randomUUID(), randomUUID()];
  const vehicle = (id, model, vin, value) => ({
    id, kind: "vehicle", name: model,
    address: { line1: "10 Fictional Way", city: "Sampleton", state: "NY", postalCode: "10001" },
    values: { year: 2022, make: "Fictional", model, vin, use: "Service", vehicleValue: value },
  });
  return {
    van, truck, driver,
    items: [
      vehicle(van, "Cargo Van", "TESTVIN0000000001", 38000),
      vehicle(truck, "Work Truck", "TESTVIN0000000002", 51000),
      { id: driver, kind: "driver", name: "Fictional Driver", values: { licenseState: "NY", licenseNumber: "TEST-100", dateOfBirth: "1988-04-09" } },
    ],
    contents: {
      exposureIds: [van, truck, driver],
      coverages: [
        { name: "Combined single limit", limit: "$1,000,000", premiumCents: 240_000 },
        { name: "Collision", deductible: "$500", exposureIds: [van] },
        { name: "Collision", deductible: "$1,000", exposureIds: [truck] },
      ],
      interests: [{
        id: "lender-1", type: "lienholder", name: "Fictional Lending Bank", reference: "LOAN-77", email: "loans@example.test",
        address: { line1: "1 Lender Plaza", city: "Sampleton", state: "NY", postalCode: "10002" }, exposureIds: [van],
      }],
      forms: [{ number: "FX 00 01", edition: "01 26", title: "Business auto coverage form" }],
    },
  };
}
const auto = {
  number: "CA-100", line: "Commercial auto", carrier: "Evergreen Fixture", carrierNaic: "99999",
  effectiveDate: "2026-07-01", expirationDate: "2027-07-01", premiumCents: 410_000, sourceReference: "Declarations page",
};

async function office(t) {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const clock = { day: "2026-07-15" };
  const service = new AmsService({
    repository, members: async () => people, now: () => new Date(`${clock.day}T12:00:00Z`),
  });
  const command = (kind, action, data, { previous, items, by = "member-1", id = randomUUID() } = {}) =>
    service.execute(as(by), {
      id, kind, action, data, reason: "Fictional reason",
      ...(items && { items }),
      ...(previous && { recordId: previous.id, expectedVersion: previous.version }),
    });
  const run = async (...args) => (await command(...args)).records;
  const account = async (name) => (await run("accounts", "create", { name, status: "active" }))[0];
  const get = (kind, id) => repository.get(tenant, kind, id);
  const insured = async (name = "Fictional Trades") => {
    const owner = await account(name);
    const f = fleet();
    const [policy] = await run("policies", "policy.add", { ...auto, accountId: owner.id, ...f.contents }, { items: f.items });
    return { owner, policy, ...f };
  };
  return { repository, clock, command, run, account, get, insured };
}

test("a two-vehicle policy with a lienholder is entered in one save", async (t) => {
  const f = await office(t);
  const owner = await f.account("Fictional Trades");
  const { items, contents, van, truck, driver } = fleet();
  const id = randomUUID();
  const data = { ...auto, accountId: owner.id, ...contents };
  const first = await f.command("policies", "policy.add", data, { items, id });
  const [policy] = first.records;
  assert.equal(policy.kind, "policies");
  assert.deepEqual(policy.data.exposureIds, [van, truck, driver]);
  assert.equal(policy.data.coverages[0].premiumCents, 240_000);
  assert.equal(policy.data.interests[0].address.city, "Sampleton");
  assert.equal(policy.data.forms[0].edition, "01 26");
  const saved = await f.get("exposures", van);
  assert.equal(saved.data.accountId, owner.id);
  assert.equal(itemLine(saved), "2022 Fictional Cargo Van, VIN TESTVIN0000000001");
  // A retry of the same request adds nothing.
  assert.equal((await f.command("policies", "policy.add", data, { items, id })).replayed, true);
  assert.equal((await f.repository.list(tenant, "exposures", { limit: 10 })).items.length, 3);

  // Nothing is saved when any part is refused.
  const other = fleet();
  const next = { ...auto, number: "CA-101", accountId: owner.id, ...other.contents };
  await refused(f.command("policies", "policy.add", { ...next, exposureIds: [other.van, other.truck] , interests: [{ ...other.contents.interests[0], exposureIds: [other.driver] }] }, { items: other.items }), "invalid_request");
  assert.equal(await f.get("exposures", other.van), null);
  // An id already in use is never taken over, and only policies and opportunities carry items.
  await refused(f.command("policies", "policy.add", { ...next, exposureIds: [van], coverages: [], interests: [] }, { items: [items[0]] }), "stale_record");
  await refused(f.command("notes", "create", { accountId: owner.id, body: "Note" }, { items: other.items }), "permission_denied");
  await refused(f.command("policies", "policy.add", next, { items: other.items, by: "books-1" }), "permission_denied");
  // Another account's vehicle can't be listed or changed from here.
  const neighbor = await f.account("Fictional Neighbor");
  await refused(f.command("policies", "policy.add", { ...auto, number: "CA-102", accountId: neighbor.id, exposureIds: [van] }), "account_mismatch");
  await refused(f.command("policies", "policy.add", { ...auto, number: "CA-102", accountId: neighbor.id }, { items: [{ ...items[0], expectedVersion: saved.version }] }), "not_found");
});

test("an endorsement swaps a vehicle, now or on its day, and keeps the rest", async (t) => {
  const f = await office(t);
  const { policy, van, truck, driver, contents } = await f.insured();
  const added = randomUUID();
  const item = { id: added, kind: "vehicle", name: "Box Truck", values: { year: 2025, make: "Fictional", model: "Box Truck", vin: "TESTVIN0000000003" } };
  const change = {
    effectiveDate: "2026-08-01", premiumDeltaCents: 5_000, sourceReference: "Endorsement 1",
    exposureIds: [van, driver, added],
    coverages: [contents.coverages[0], contents.coverages[1], { name: "Collision", deductible: "$1,000", exposureIds: [added] }],
  };
  // Facts about a vehicle already on the account would change today, not on that day.
  const current = await f.get("exposures", van);
  const { accountId: _account, importOrigin: _origin, ...details } = current.data;
  await refused(f.command("policies", "policy.endorse", change, { previous: policy, items: [item, { ...details, id: van, expectedVersion: current.version, name: "Renamed" }] }), "change_not_due");
  // A future change is checked when it is recorded, not when it is due.
  await refused(f.command("policies", "policy.endorse", { ...change, exposureIds: [van, driver] }, { previous: policy, items: [item] }), "invalid_request");
  const scheduled = (await f.run("policies", "policy.endorse", change, { previous: policy, items: [item] })).find((r) => r.kind === "policychanges");
  assert.deepEqual((await f.get("policies", policy.id)).data.exposureIds, [van, truck, driver]);
  assert.ok(await f.get("exposures", added));
  f.clock.day = "2026-08-01";
  const applied = (await f.run("policychanges", "policyChange.apply", {}, { previous: scheduled })).find((r) => r.kind === "policies");
  assert.deepEqual(applied.data.exposureIds, [van, driver, added]);
  assert.equal(applied.data.coverages.length, 3);
  assert.deepEqual(applied.data.interests, policy.data.interests);
  assert.deepEqual(applied.data.forms, policy.data.forms);
  assert.equal(applied.data.premiumCents, 415_000);
  // Taking a vehicle off without its coverage is refused, not guessed at.
  await refused(f.command("policies", "policy.endorse", { effectiveDate: "2026-08-01", premiumDeltaCents: 0, sourceReference: "E2", exposureIds: [driver] }, { previous: applied }), "invalid_request");
  // Today's endorsement can change a vehicle's facts with it.
  const paid = (await f.run("policies", "policy.endorse", { effectiveDate: "2026-08-01", premiumDeltaCents: 0, sourceReference: "E3", interests: [] }, {
    previous: applied, items: [{ ...details, id: van, expectedVersion: current.version, values: { ...details.values, use: "Delivery" } }],
  }));
  assert.deepEqual(paid[0].data.interests, []);
  assert.equal((await f.get("exposures", van)).data.values.use, "Delivery");
});

test("a vehicle on a policy can't be archived from under it, and the next term leaves behind what was", async (t) => {
  const f = await office(t);
  const { policy, van, truck, driver } = await f.insured();
  const archive = async (id) => f.run("exposures", "archive", {}, { previous: await f.get("exposures", id), by: "manager-1" });
  await assert.rejects(archive(truck), (error) => error.code === "exposure_in_use" && /CA-100/.test(error.message));
  // Once the term is over, its vehicles can go.
  f.clock.day = "2027-07-02";
  await archive(truck);
  const [next] = await f.run("policies", "policy.renew", { number: "CA-200", effectiveDate: "2027-07-01", expirationDate: "2028-07-01", premiumCents: 430_000 }, { previous: policy });
  assert.deepEqual(next.data.exposureIds, [van, driver]);
  assert.deepEqual(next.data.coverages.map((c) => [c.name, c.deductible, c.premiumCents]), [["Combined single limit", "", undefined], ["Collision", "$500", undefined]]);
  assert.equal(next.data.interests[0].reference, "LOAN-77");
  // The old term still opens and saves with the vehicle it had.
  const corrected = await f.run("policies", "policy.correct", { notes: "Checked against the declarations" }, { previous: await f.get("policies", policy.id) });
  assert.deepEqual(corrected[0].data.exposureIds, [van, truck, driver]);
});

test("a correction fixes a vehicle alone, and a policy moved to the right account takes its vehicles along", async (t) => {
  const f = await office(t);
  const { policy, van, owner } = await f.insured();
  const { accountId: _account, importOrigin: _origin, ...details } = (await f.get("exposures", van)).data;
  const item = { ...details, id: van, expectedVersion: (await f.get("exposures", van)).version, values: { ...details.values, vin: "TESTVIN0000000009" } };
  const fixed = await f.command("policies", "policy.correct", {}, { previous: policy, items: [item] });
  assert.deepEqual(fixed.records.map((r) => r.kind), ["exposures"]);
  assert.equal(fixed.audit.accountId, owner.id);
  assert.equal((await f.get("policies", policy.id)).version, policy.version);
  await refused(f.command("policies", "policy.correct", {}, { previous: policy, items: [item] }), "stale_record");

  const right = await f.account("Fictional Trades West");
  const records = await f.run("policies", "policy.correct", { accountId: right.id }, { previous: policy, by: "manager-1" });
  const moved = records.find((r) => r.kind === "policies");
  assert.equal(moved.data.accountId, right.id);
  assert.equal(moved.data.exposureIds.includes(van), false);
  const [copy] = await Promise.all(moved.data.exposureIds.map((id) => f.get("exposures", id)));
  assert.deepEqual([copy.data.accountId, copy.data.values.vin], [right.id, "TESTVIN0000000009"]);
  // The coverage and the lender follow the copy.
  assert.deepEqual(moved.data.interests[0].exposureIds, [copy.id]);
  assert.deepEqual(moved.data.coverages[1].exposureIds, [copy.id]);
  assert.equal((await f.get("exposures", van)).archivedAt, null);
});

/** An original practice form: one text field per line, no licensed layout. */
async function practiceForm(keys) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 1200]);
  keys.forEach((key, index) => {
    const field = pdf.getForm().createTextField(key);
    field.enableMultiline();
    field.addToPage(page, { x: 30, y: 1120 - index * 72, width: 550, height: 66 });
  });
  return Buffer.from(await pdf.save());
}
const printed = async (bytes) => {
  const form = (await PDFDocument.load(bytes)).getForm();
  return Object.fromEntries(form.getFields().map((field) => [field.getName(), field.getText?.() ?? ""]));
};

test("a sale carries what was asked for into the policy, with a vehicle added on the way", async (t) => {
  const f = await office(t);
  const owner = await f.account("Fictional Trades");
  const { items, contents, van, truck, driver } = fleet();
  const { forms: _forms, ...asked } = contents;
  const [deal] = await f.run("opportunities", "create", {
    accountId: owner.id, title: "Fleet 2026", line: "Commercial auto", targetYear: 2026, producerId: "member-1",
    preparation: { contents: { ...asked, exposureIds: [van, driver], coverages: [asked.coverages[0]] } },
  }, { items: [items[0], items[2]] });
  assert.deepEqual(deal.data.preparation.contents.exposureIds, [van, driver]);
  const sale = { marketId: null, confirmed: true, policy: { ...auto, ...contents } };
  // The truck was never asked for: without its details nothing is saved.
  await refused(f.command("opportunities", "opportunity.sell", sale, { previous: deal }), "not_found");
  assert.equal((await f.get("opportunities", deal.id)).data.stage, deal.data.stage);
  const records = await f.run("opportunities", "opportunity.sell", sale, { previous: deal, items: [items[1]] });
  const policy = records.find((record) => record.kind === "policies");
  assert.deepEqual(policy.data.exposureIds, [van, truck, driver]);
  assert.equal(policy.data.interests[0].name, "Fictional Lending Bank");
  assert.equal((await f.get("exposures", truck)).data.accountId, owner.id);
  assert.equal((await f.get("opportunities", deal.id)).data.policyId, policy.id);
});

test("the policy entered once fills a certificate and a carrier application", async (t) => {
  const f = await setup(t);
  const manager = { role: "manager" };
  const { items, contents, van } = fleet();
  const send = (body, status = 200, headers) =>
    f.post("commands", { id: randomUUID(), reason: "Fixture review", ...body }, status, headers);
  const [policy] = (await send({ kind: "policies", action: "policy.add", data: { ...auto, accountId: f.account.id, ...contents }, items })).records;
  const template = async (route, query, bytes) => {
    const response = await fetch(`${f.url}${route}?${new URLSearchParams({ commandId: randomUUID(), authorized: "true", ...query })}`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream", ...manager }, body: bytes,
    });
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    return body.records[0];
  };

  // The certificate: an agency maps its own form once.
  const certificateFields = { holder: "cert.holder", what: "cert.description", number: "auto.number", expires: "auto.expires", limit: "auto.combined", insurer: "insurer.A.naic", glNumber: "gl.number", vehicle: "vehicle.1.vin", lender: "vehicle.1.interest", note: "manual" };
  const blank = await template("certificate-templates", { name: "Fictional certificate", edition: "Test 1", authorization: "Original practice form" }, await practiceForm(Object.keys(certificateFields)));
  const map = (mapping, status, headers = manager) =>
    send({ kind: "certificatetemplates", action: "template.map", recordId: blank.id, expectedVersion: blank.version, data: { mapping } }, status, headers);
  const mapping = Object.values(certificateFields);
  await map(mapping, 403, { role: "member" });
  await map(mapping.slice(1), 422);
  await map(mapping.with(0, "driver.1.licenseNumber"), 400);
  const [mapped] = (await map(mapping)).records;
  const [lender] = contents.interests;
  const [certificate] = (await send({ kind: "certificates", action: "create", data: {
    accountId: f.account.id, policyIds: [policy.id], requestedDate: "2026-07-15",
    holderName: lender.name, holderAddress: lender.address, holderEmail: lender.email, description: "Fictional van, loan LOAN-77",
  } })).records;
  const exposures = (await f.repository.list("fixture", "exposures", { limit: 20 })).items;
  const { values } = certificateValues({ certificate: certificate.data, account: f.account.data, agency: "Sample Agency", policies: [policy.data], items: exposures, date: "2026-07-15" });
  const fields = Object.fromEntries(mapped.data.fields.map(({ pdfKey }, index) => [pdfKey, values[mapped.data.mapping[index]] ?? ""]));
  const prepared = await f.post(`certificates/${certificate.id}/prepare`, {
    commandId: randomUUID(), expectedVersion: certificate.version, templateId: mapped.id, accountVersion: f.account.version,
    policyVersions: [{ id: policy.id, version: policy.version }], fields,
  });
  assert.deepEqual(await printed(await f.download(prepared.records.find((r) => r.kind === "documents"))), {
    holder: "Fictional Lending Bank\n1 Lender Plaza\nSampleton, NY 10002",
    what: "Fictional van, loan LOAN-77", number: "CA-100", expires: "07/01/2027", limit: "1,000,000", insurer: "99999",
    glNumber: "", vehicle: "TESTVIN0000000001", lender: "Fictional Lending Bank", note: "",
  });

  // The application: the request starts from the same policy.
  const applicationFields = { applicant: "applicant", vin1: "vehicle.1.vin", collision1: "vehicle.1.collision", vin2: "vehicle.2.vin", collision2: "vehicle.2.collision", born: "driver.1.dateOfBirth", license: "driver.1.licenseNumber", limit: "auto.combined", loan: "interest.1.reference", item: "interest.1.items", all: "coverage.all" };
  const form = await template("application-templates", { number: "TEST", edition: "2026-01" }, await practiceForm(Object.keys(applicationFields)));
  const approve = (source, status = 200) => send({ kind: "applicationtemplates", action: "template.approve", recordId: form.id, expectedVersion: form.version, data: {
    confirmed: true, authorization: "Original practice form",
    mapping: Object.values(applicationFields).map((key, index) => ({ source: index ? key : source, required: index < 2 })),
  } }, status, manager);
  await approve("cert.holder", 400);
  const [approved] = (await approve("applicant")).records;
  const deal = await f.command("opportunities", {
    line: "Commercial auto", requestedCoverage: "",
    preparation: { effectiveDate: "2027-07-01", contents: contentsOf(policy.data) },
  }, f.deal);
  assert.equal(deal.data.preparation.contents.coverages[0].premiumCents, undefined);
  const selection = { type: "form", templateId: approved.id, templateVersion: approved.version };
  const review = async (choice, expectedVersion) => f.post(f.path + "review", { selection: choice, expectedVersion });
  const { formPdf } = await review(selection, deal.version);
  assert.deepEqual(await printed(Buffer.from(formPdf, "base64")), {
    applicant: "Fictional Workshop", vin1: "TESTVIN0000000001", collision1: "500", vin2: "TESTVIN0000000002", collision2: "1,000",
    born: "04/09/1988", license: "TEST-100", limit: "1,000,000", loan: "LOAN-77",
    item: "2022 Fictional Cargo Van, VIN TESTVIN0000000001",
    all: "Combined single limit: $1,000,000\nCollision, deductible $500 (2022 Fictional Cargo Van)\nCollision, deductible $1,000 (2022 Fictional Work Truck)",
  });

  // The summary for underwriting lists every item, without a typed coverage request.
  const application = { type: "application", marketId: "alpha", documentIds: [] };
  const { preview } = await review(application, deal.version);
  assert.deepEqual(preview.sections.map((s) => s.heading), ["Coverage request", "Coverages", "Vehicles", "Drivers", "Others with an interest"]);
  assert.match(JSON.stringify(preview), /Vehicle value: \$38,000/);
  const file = async (choice) => {
    const { reviewHash } = await review(choice, deal.version);
    return (await f.prepare({ selection: choice, expectedVersion: deal.version, commandId: randomUUID(), reviewed: true, reviewHash })).records[0];
  };
  const filed = await file(selection);
  await file({ ...application, documentIds: [filed.id] });
  // A VIN corrected after the form was filed needs a fresh form.
  const item = await f.repository.get("fixture", "exposures", van);
  await f.command("exposures", { values: { ...item.data.values, vin: "TESTVIN0000000009" } }, item);
  assert.equal((await f.post(f.path + "review", { selection: { ...application, documentIds: [filed.id] }, expectedVersion: deal.version }, 409)).error, "stale_form");

  // A request can't list something that isn't the account's.
  await f.command("opportunities", { preparation: { contents: { coverages: [], exposureIds: ["missing"], interests: [] } } }, deal, 404);
});

test("a form with too little room says so, and an unclear limit stays blank", () => {
  const { items, contents } = fleet();
  const on = { contents, items: items.map(({ id, ...data }) => ({ id, data: { address: {}, description: "", ...data } })) };
  assert.deepEqual(unlistedItems(["vehicle.1.vin", "vehicle.1.make", "driver.1.name"], on), [{ many: "vehicles", places: 1, listed: 2 }]);
  assert.deepEqual(unlistedItems(["vehicle.1.vin", "vehicle.all"], on), []);
  assert.deepEqual(unlistedItems(["applicant"], on), []);
  const policy = (line, extra = {}) => ({ ...auto, line, coverages: [], exposureIds: [], ...extra });
  const values = (...policies) =>
    certificateValues({
      certificate: { holderName: "Fictional Holder", holderAddress: {}, holderEmail: "", description: "" },
      account: { name: "Fictional Trades", legalName: "", dba: "", phone: "", email: "", address: {} },
      agency: "Sample Agency", policies, items: on.items, date: "2026-07-15",
    }).values;
  // Two different collision deductibles: neither is the policy's.
  assert.equal(values(policy("Commercial auto", contents))["auto.collision"], "");
  const split = values(policy("Personal auto", { coverages: [{ name: "Bodily injury liability", limit: "$100,000 / $300,000", deductible: "" }] }));
  assert.deepEqual([split["auto.bodilyPerson"], split["auto.bodilyAccident"]], ["100,000", "300,000"]);
  // A business owners policy fills the liability section only when it lists liability.
  const bop = (coverages) => values(policy("Business owners", { number: "BOP-1", coverages }));
  assert.equal(bop([{ name: "Each occurrence", limit: "$2,000,000", deductible: "" }])["gl.occurrence"], "2,000,000");
  assert.equal(bop([{ name: "Building", limit: "$900,000", deductible: "" }])["gl.number"], undefined);
  // Two policies that could be the same section fill neither.
  assert.equal(values(policy("General liability"), policy("General liability", { number: "GL-2" }))["gl.number"], undefined);
  const mixed = values(policy("General liability", { number: "GL-1" }), policy("Cyber", { number: "CY-1", carrier: "Second Fixture", coverages: [{ name: "Aggregate", limit: "$1,000,000", deductible: "" }] }));
  assert.deepEqual([mixed["gl.letter"], mixed["other.letter"], mixed["other.line"], mixed["other.coverages"]], ["A", "B", "Cyber", "Aggregate: $1,000,000"]);
});
