import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { pictureSize } from "../dist/document-text.js";
import { setup, source, application, comparison } from "./support/submission-fixture.mjs";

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
      covers: "",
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
  const withCurrent = { ...comparison, includeCurrentPremium: true };
  const current = async (currentMonths) => {
    const { preview } = await f.review({ ...withCurrent, currentMonths });
    return [preview.currentPremiumCents, preview.currentCovers];
  };
  assert.deepEqual(await current(12), [399999, "12 months"]);
  assert.deepEqual(await current(undefined), [399999, ""]);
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
  // A client can't stay with a policy that isn't here to renew, and no premium isn't $0.
  const updated = await f.command(
    "opportunities",
    { currentCarrier: "Fixture South", currentPremiumCents: 0 },
    f.deal,
  );
  const { preview: latest } = await f.post(f.path + "review", {
    expectedVersion: updated.version,
    selection: withCurrent,
  });
  assert.equal(latest.options[0].stay, undefined);
  assert.equal(latest.currentPremiumCents, null);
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

test("an iPhone photo goes into a packet as a JPEG the carrier can open", async (t) => {
  const f = await setup(t);
  const heic = await readFile(new URL("./fixtures/photo-letter.heic", import.meta.url));
  const photo = await f.upload("IMG 2041.HEIC", heic);
  const deal = await f.command("opportunities", { documentIds: [f.doc.id, photo.id] }, f.deal);
  const input = { selection: { ...application, documentIds: [f.doc.id, photo.id] }, expectedVersion: deal.version };
  const body = await f.post(f.path + "review", input);
  assert.equal(body.preview.attachments[0].jpegOf, undefined);
  assert.deepEqual(body.preview.attachments[1], { name: "02-IMG 2041.jpg", bytes: heic.length, jpegOf: "IMG 2041.HEIC" });
  const result = await f.prepare({ ...input, reviewHash: body.reviewHash, commandId: randomUUID(), reviewed: true });
  const [file] = result.records;
  assert.match(file.data.description, /Includes a JPEG copy of 1 iPhone photo\. Prepared only\./);
  assert.deepEqual(file.data.submissionOutput.attachmentIds, [f.doc.id, photo.id]);
  const entries = unzipSync(await f.download(file));
  assert.deepEqual(Object.keys(entries), ["Application.pdf", "01-Prior coverage.pdf", "02-IMG 2041.jpg"]);
  assert.ok(pictureSize(Buffer.from(entries["02-IMG 2041.jpg"])).height > 1000);
  assert.ok((await f.download(photo)).equals(heic), "the filed photo is unchanged");
});

test("a photo that can't be converted stops the packet and is named", async (t) => {
  const f = await setup(t);
  const heic = await readFile(new URL("./fixtures/photo-letter.heic", import.meta.url));
  const torn = await f.upload("torn.heic", heic.subarray(0, 900));
  const more = [];
  for (let n = 0; n < 8; n++) more.push(await f.upload(`p${n}.heic`, heic));
  const deal = await f.command("opportunities", { documentIds: [torn, ...more].map((file) => file.id) }, f.deal);
  const review = (documentIds, status) =>
    f.post(f.path + "review", { selection: { ...application, documentIds }, expectedVersion: deal.version }, status);
  assert.match((await review(deal.data.documentIds, 422)).message, /up to 8 iPhone/);
  const { reviewHash } = await review([torn.id]);
  const refused = await f.prepare(
    { selection: { ...application, documentIds: [torn.id] }, expectedVersion: deal.version, reviewHash, commandId: randomUUID(), reviewed: true },
    422,
  );
  assert.match(refused.message, /torn\.heic/);
});
