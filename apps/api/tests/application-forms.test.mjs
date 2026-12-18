import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { unzipSync } from "fflate";
import { PDFDocument, PDFName } from "pdf-lib";
import { setup, application } from "./support/submission-fixture.mjs";

async function blank(change) {
  const pdf = await PDFDocument.create();
  const [one, two] = [pdf.addPage(), pdf.addPage()];
  const form = pdf.getForm();
  for (const [i, key] of [
    "Applicant",
    "Start date",
    "Additional details",
    "Signature",
  ].entries()) {
    const field = form.createTextField(key);
    field.addToPage(i < 2 ? one : two, {
      x: 42,
      y: 700 - i * 45,
      width: 360,
      height: 28,
    });
    if (i === 0) field.enableRequired();
  }
  form
    .createCheckBox("Option")
    .addToPage(two, { x: 42, y: 320, width: 18, height: 18 });
  change?.(pdf, form);
  return pdf.save();
}
async function fixture(t) {
  const f = await setup(t);
  const admin = { role: "manager" };
  const upload = async (
    bytes,
    status = 201,
    headers = admin,
    commandId = randomUUID(),
    edition = "2027-01",
  ) => {
    const res = await fetch(
      f.url +
        `application-templates?number=TEST&edition=${edition}&authorized=true&commandId=` +
        commandId,
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", ...headers },
        body: bytes,
      },
    );
    const body = await res.json();
    assert.equal(res.status, status, JSON.stringify(body).slice(0, 300));
    return body;
  };
  const action = (record, action, data, status = 200, headers = admin) =>
    f.post(
      "commands",
      {
        id: randomUUID(),
        recordId: record.id,
        kind: record.kind,
        expectedVersion: record.version,
        action,
        data,
        reason: "Fixture review",
      },
      status,
      headers,
    );
  const mapping = ["applicant", "effective", "manual", "skip", "manual"].map(
    (source, index) => ({ source, required: index === 0 }),
  );
  const approval = {
    confirmed: true,
    authorization: "Fictional practice PDF",
    mapping,
  };
  const approve = (record, data = approval, status = 200, headers = admin) =>
    action(record, "template.approve", data, status, headers);
  const publish = async (edition) => {
    const pending = (
      await upload(await blank(), 201, admin, randomUUID(), edition)
    ).records[0];
    return (await approve(pending)).records[0];
  };
  return { ...f, admin, upload, action, approve, approval, publish };
}
const choice = (r) => ({
  type: "form",
  templateId: r.id,
  templateVersion: r.version,
});
test("application editions require a blank, verified PDF and explicit manager mapping", async (t) => {
  const f = await fixture(t);
  const bytes = await blank();
  await f.upload(bytes, 403, { role: "member" });
  await f.upload(JSON.stringify({ length: 24 }), 415, {
    ...f.admin,
    "Content-Type": "application/json",
  });
  await f.upload(
    await blank((_, form) =>
      form.getTextField("Applicant").setText("Already filled"),
    ),
    422,
  );
  await f.upload(
    await blank((pdf) => pdf.addJavaScript("test", "void 0;")),
    422,
  );
  await f.upload(
    await blank((pdf) => pdf.getPages()[0].node.delete(PDFName.of("Annots"))),
    422,
  );
  const id = randomUUID();
  const pending = (await f.upload(bytes, 201, f.admin, id)).records[0];
  assert.equal(pending.data.bytes, bytes.byteLength);
  assert.equal((await f.upload(bytes, 200, f.admin, id)).replayed, true);
  assert.deepEqual(
    pending.data.fields.map((f) => f.page),
    [1, 1, 2, 2, 2],
  );
  await f.review(choice(pending), 409);
  await f.approve(pending, f.approval, 403, { role: "member" });
  await f.post(
    "commands",
    {
      id: randomUUID(),
      kind: "applicationtemplates",
      action: "create",
      data: pending.data,
    },
    400,
    f.admin,
  );
  for (const [i, source] of [
    [0, "skip"],
    [3, "applicant"],
    [4, "agency"],
  ]) {
    const input = structuredClone(f.approval);
    input.mapping[i].source = source;
    await f.approve(pending, input, 422);
  }
  const template = (await f.approve(pending)).records[0];
  await f.approve(template, f.approval, 409);
  await f.review(choice(template), 403, { role: "viewer" });
  const other = await fetch(
    f.url + `application-templates/${template.id}/content`,
    { headers: { tenant: "other" } },
  );
  assert.equal(other.status, 404);
  const content = await fetch(
    f.url + `application-templates/${template.id}/content`,
  );
  assert.deepEqual(
    Buffer.from(await content.arrayBuffer()),
    Buffer.from(bytes),
  );
  f.files.get = async () => Buffer.from("wrong");
  await f.review(choice(template), 409);
});

test("a filed application matches the reviewed bytes and is selectable only on its own current opportunity", async (t) => {
  const f = await fixture(t);
  const template = await f.publish();
  const selection = choice(template);
  const draft = {
    templateId: template.id,
    templateVersion: template.version,
    overrides: { 2: "Manual details", 4: true },
  };
  for (const overrides of [
    { 3: "Never sign" },
    { 99: "Unknown" },
    { 4: "yes" },
  ])
    await f.command(
      "opportunities",
      { applicationDrafts: [{ ...draft, overrides }] },
      f.deal,
      422,
    );
  const record = await f.command(
    "opportunities",
    { applicationDrafts: [draft] },
    f.deal,
  );
  const input = { expectedVersion: record.version, selection };
  const review = await f.post(f.path + "review", input);
  const bytes = Buffer.from(review.formPdf, "base64");
  const pdf = await PDFDocument.load(bytes);
  const fields = pdf.getForm();
  assert.equal(fields.getTextField("Applicant").getText(), f.account.data.name);
  assert.equal(fields.getTextField("Start date").getText(), "01/01/2027");
  assert.equal(
    fields.getTextField("Additional details").getText(),
    "Manual details",
  );
  assert.ok(!fields.getTextField("Signature").getText());
  assert.ok(fields.getCheckBox("Option").isChecked());
  for (const field of fields.getFields()) {
    assert.ok(field.isReadOnly());
    for (const widget of field.acroField.getWidgets())
      assert.ok(widget.getAppearances()?.normal);
  }
  const command = {
    ...input,
    commandId: randomUUID(),
    reviewed: true,
    reviewHash: review.reviewHash,
  };
  const output = (await f.prepare(command)).records[0];
  assert.deepEqual(await f.download(output), bytes);
  assert.equal(output.data.submissionOutput.form.templateId, template.id);
  assert.equal((await f.prepare(command, 200)).records[0].id, output.id);
  const packet = {
    ...input,
    selection: { ...application, documentIds: [output.id] },
  };
  const packetReview = await f.post(f.path + "review", packet);
  const saved = (
    await f.prepare({
      ...packet,
      reviewHash: packetReview.reviewHash,
      reviewed: true,
      commandId: randomUUID(),
    })
  ).records[0];
  assert.deepEqual(
    Buffer.from(
      unzipSync(await f.download(saved))[
        packetReview.preview.attachments[0].name
      ],
    ),
    bytes,
  );
  const another = await f.command("opportunities", {
    ...record.data,
    title: "Separate opportunity",
  });
  await f.post(
    `opportunities/${another.id}/review`,
    { ...packet, expectedVersion: another.version },
    422,
  );
  await f.command(
    "accounts",
    { legalName: "Changed fictional name" },
    f.account,
  );
  await f.post(f.path + "review", packet, 409);
  await f.prepare({ ...command, commandId: randomUUID() }, 409);
});

test("a missing required answer, changed PDF or revoked edition blocks preparation and further packet use", async (t) => {
  const f = await fixture(t);
  const template = await f.publish();
  const selection = choice(template);
  const confirmed = await f.confirm(selection);
  await f.prepare({ ...confirmed, reviewHash: "0".repeat(64) }, 409);
  const output = (await f.prepare(confirmed)).records[0];
  const draft = {
    templateId: template.id,
    templateVersion: template.version,
    overrides: { 0: "" },
  };
  const deal = await f.command(
    "opportunities",
    { applicationDrafts: [draft] },
    f.deal,
  );
  await f.post(
    f.path + "review",
    { selection, expectedVersion: deal.version },
    422,
  );
  const reset = await f.command(
    "opportunities",
    { applicationDrafts: [] },
    deal,
  );
  const packet = {
    expectedVersion: reset.version,
    selection: { ...application, documentIds: [output.id] },
  };
  const review = await f.post(f.path + "review", packet);
  await f.action(template, "template.revoke", {});
  await f.post(
    f.path + "review",
    { selection, expectedVersion: reset.version },
    409,
  );
  await f.prepare(
    {
      ...packet,
      reviewHash: review.reviewHash,
      commandId: randomUUID(),
      reviewed: true,
    },
    409,
  );
  assert.ok((await f.download(output)).length);
});

test("required checkboxes need an explicit choice, including an intentional unchecked box", async (t) => {
  const f = await fixture(t);
  const pending = (await f.upload(await blank())).records[0];
  const approval = structuredClone(f.approval);
  approval.mapping[4].required = true;
  const template = (await f.approve(pending, approval)).records[0];
  const selection = choice(template);
  await f.review(selection, 422);
  const draft = {
    templateId: template.id,
    templateVersion: template.version,
    overrides: { 4: false },
  };
  const updated = await f.command(
    "opportunities",
    { applicationDrafts: [draft] },
    f.deal,
  );
  const review = await f.post(f.path + "review", {
    selection,
    expectedVersion: updated.version,
  });
  const pdf = await PDFDocument.load(Buffer.from(review.formPdf, "base64"));
  assert.equal(pdf.getForm().getCheckBox("Option").isChecked(), false);
});

test("a second form can share a packet but it cannot replace another edition's saved answers", async (t) => {
  const f = await fixture(t);
  const first = await f.publish();
  const second = await f.publish("2027-02");
  const form = (await f.prepare(await f.confirm(choice(first)))).records[0];
  const duplicate = (await f.prepare(await f.confirm(choice(first))))
    .records[0];
  await f.review({ ...application, documentIds: [form.id, duplicate.id] }, 422);
  const secondDraft = {
    templateId: second.id,
    templateVersion: second.version,
    overrides: { 2: "Second form" },
  };
  const updated = await f.command(
    "opportunities",
    { applicationDrafts: [secondDraft] },
    f.deal,
  );
  const input = { selection: choice(second), expectedVersion: updated.version };
  const review = await f.post(f.path + "review", input);
  const command = {
    ...input,
    commandId: randomUUID(),
    reviewed: true,
    reviewHash: review.reviewHash,
  };
  const next = (await f.prepare(command)).records[0];
  const selection = { ...application, documentIds: [form.id, next.id] };
  const packet = await f.post(f.path + "review", {
    selection,
    expectedVersion: updated.version,
  });
  assert.equal(packet.preview.attachments.length, 2);
  const revised = await f.command(
    "opportunities",
    { applicationDrafts: [{ ...secondDraft, overrides: { 2: "Revised" } }] },
    updated,
  );
  await f.post(
    f.path + "review",
    { selection, expectedVersion: revised.version },
    409,
  );
});
