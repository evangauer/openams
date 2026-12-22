// Fictional carrier documents: what each says about its policy, and filing it there once.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { documentFacts, fieldText, matchDocument, policyNumberKey } from "@openams/contracts";
import { setup } from "./support/submission-fixture.mjs";
import { carrierPdf } from "./support/download.mjs";

const manager = { role: "manager" };
const term = (id, number, start, data = {}) => ({
  id, archivedAt: null,
  data: {
    accountId: "a1", number, carrier: "Evergreen Fixture", line: "Business owners", carrierId: null, carrierNaic: "",
    effectiveDate: `${start}-02-01`, expirationDate: `${start + 1}-02-01`, status: "active", ...data,
  },
});
const book = (...terms) => (key) => terms.filter(({ data }) => policyNumberKey(data.number) === key);
const dec = (number, start = "02/01/2026", end = "02/01/2027") =>
  ["Evergreen Fixture", "Business owners declarations", `Policy Number: ${number}`, `Policy period ${start} to ${end}`, "Total premium $1,234.00"].join("\n");
const place = (name, text, ...terms) => {
  const { terms: found, sure } = matchDocument(documentFacts(name, text), book(...terms), "2026-06-15T10:00:00.000Z");
  return [found.map(({ id }) => id), sure];
};

test("a document belongs to the term whose number and dates it gives", () => {
  const [last, now, next] = [term("t25", "BOP-123456", 2025), term("t26", "BOP-123456", 2026), term("t27", "BOP-123456", 2027)];
  assert.deepEqual(place("Dec.pdf", dec("BOP 123456"), last, now, next), [["t26", "t27", "t25"], true]);
  assert.deepEqual(place("Dec.pdf", dec("bop123456", "February 1, 2027", "Feb 1, 2028"), last, now, next)[0][0], "t27");
  // The number of the term printed after the policy number.
  assert.deepEqual(place("Dec.pdf", dec("BOP 123456-02"), now), [["t26"], true]);
  // The number is only in the file name.
  assert.deepEqual(place("DEC_BOP-123456_20260201.pdf", "Policy period 2/1/26 - 2/1/27", now), [["t26"], true]);
  assert.deepEqual(place("dec-BOP123456-02.pdf", "2026-02-01 to 2027-02-01", now), [["t26"], true]);
});

test("a document in doubt is only a suggestion", () => {
  const [now, next] = [term("t26", "BOP-123456", 2026), term("t27", "BOP-123456", 2027)];
  // A renewal that isn't recorded yet must not go to the old term.
  assert.deepEqual(place("Dec.pdf", dec("BOP-123456", "02/01/2027", "02/01/2028"), now), [["t26"], false]);
  // A bill gives no term dates.
  assert.deepEqual(place("Bill.pdf", "Invoice\nPolicy BOP-123456\nDue 06/20/2026", now, next), [["t26", "t27"], false]);
  assert.deepEqual(place("Dec.pdf", dec("BOP-123456") + "\nRenewal term 02/01/2027 to 02/01/2028", now, next)[1], false);
  // An umbrella lists the policies under it.
  const umbrella = term("u26", "UMB-998877", 2026, { line: "Commercial umbrella" });
  assert.deepEqual(place("Dec.pdf", dec("UMB-998877") + "\nUnderlying: BOP-123456", now, umbrella), [["u26", "t26"], false]);
  // Two accounts with one number.
  assert.deepEqual(place("Dec.pdf", dec("BOP-123456"), now, term("other", "BOP-123456", 2026, { accountId: "a2" }))[1], false);
  assert.deepEqual(place("Dec.pdf", dec("BOP-1234567"), now), [[], false]);
  assert.deepEqual(place("Dec.pdf", dec("BOP-123456"), { ...now, archivedAt: "2026-06-01" }), [[], false]);
  assert.match(matchDocument(documentFacts("Scan 1.pdf", " "), book(now), "2026-06-15").why, /no text to read/);
});

test("a document says what it is, and amounts, dates and phone numbers are read as such", () => {
  const facts = documentFacts("0042.pdf", dec("BOP-123456") + "\nCall 555-010-0199 by 13/45/2026");
  assert.deepEqual([facts.category, facts.dates, facts.read], ["policy", ["2026-02-01", "2027-02-01"], true]);
  assert.equal(facts.numbers[0], "BOP123456");
  assert.ok(!facts.numbers.includes("123400"));
  const category = (name, text = "") => documentFacts(name, text).category;
  assert.deepEqual(
    [
      category("x.pdf", "Policy Change Endorsement\nSee your declarations"), category("x.pdf", "Premium Invoice\nPolicy"),
      category("x.pdf", "Notice of Cancellation for Nonpayment\nAmount due"), category("Renewal_Declarations.pdf", "Invoice"),
      category("x.pdf", "Fictional words"),
    ],
    ["endorsement", "billing", "correspondence", "policy", "other"],
  );
  // A long form can't make the list of numbers endless.
  assert.equal(documentFacts("x.pdf", Array.from({ length: 5000 }, (_, n) => `Form ${10_000 + n}`).join("\n")).numbers.length, 120);
});

async function office(t) {
  const f = await setup(t, { carrierInbox: true });
  const call = async (path, body, { status = 200, role = "manager" } = {}) => {
    const response = await fetch(f.url + path, {
      method: body ? "POST" : "GET",
      headers: { role, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value).slice(0, 300));
    return value;
  };
  const upload = async (name, lines) => {
    const response = await fetch(f.url + "carrier-files", {
      method: "POST",
      headers: { ...manager, "content-type": "application/octet-stream", "x-file-name": name },
      body: Buffer.isBuffer(lines) ? lines : await carrierPdf(lines),
    });
    assert.equal(response.status, 200);
    return (await response.json()).sha256;
  };
  const save = async (kind, action, data, record) =>
    (await f.post("commands", {
      id: randomUUID(), kind, action, data, reason: "Fictional evidence",
      ...(record && { recordId: record.id, expectedVersion: record.version }),
    }, 200, manager)).records;
  const add = async (number) =>
    (await save("policies", "policy.add", {
      accountId: f.account.id, number, line: "Business owners", carrier: "Evergreen Fixture",
      effectiveDate: "2026-02-01", expirationDate: "2027-02-01", premiumCents: 100_000, sourceReference: "Policy copy",
    })).find((r) => r.kind === "policies");
  const documents = async () => (await f.repository.list("fixture", "documents", { limit: 500, includeArchived: "true" })).items
    .filter(({ data }) => data.storageKey.includes("/carrier-files/"));
  return { ...f, call, upload, save, add, documents };
}

test("documents are read on arrival and filed together, each once and only where a person said", { timeout: 120_000 }, async (t) => {
  const f = await office(t);
  const [one, two] = [await f.add("BOP-100001"), await f.add("BOP-100002")];
  const first = await f.upload("Declarations 1.pdf", dec("BOP-100001").split("\n"));
  const second = await f.upload("Bill.pdf", ["Premium invoice", "Policy BOP-100002", "Due 06/20/2026"]);
  const scan = await f.upload("Scan.pdf", []);
  const broken = await f.upload("Broken.pdf", Buffer.from("not really a PDF"));

  const waiting = async () => (await f.call("carrier-files/open")).documents;
  const open = await waiting();
  assert.deepEqual(open.map(({ name, found }) => [name, found.numbers.includes(policyNumberKey(one.data.number)), found.category, found.read]), [
    ["Declarations 1.pdf", true, "policy", true], ["Bill.pdf", false, "billing", true],
    ["Scan.pdf", false, "other", false], ["Broken.pdf", false, "other", false],
  ]);
  assert.equal((await f.call("session")).carrierDocumentsWaiting, 4);
  assert.equal((await f.documents()).length, 0);

  const choice = (sha256, policy, category = "policy") => ({ sha256, policyId: policy.id, category });
  const files = [choice(first, one), choice(second, two, "billing"), choice(broken, one, "other"), choice(scan, { id: "missing" })];
  const result = await f.call("carrier-files/file", { files });
  assert.deepEqual(result.filed.map(({ sha256, policyId }) => [sha256, policyId]), [[first, one.id], [second, two.id]]);
  assert.deepEqual(result.failed.map(({ sha256 }) => sha256), [broken, scan]);
  assert.match(result.failed[0].message, /PDF header/);
  const [document] = result.records;
  assert.deepEqual(
    [document.data.accountId, document.data.policyId, document.data.name, document.data.category, document.data.mediaType, document.createdBy],
    [f.account.id, one.id, "Declarations 1.pdf", "policy", "application/pdf", "member-1"],
  );
  // The policy's copy is the original that was received.
  const content = await fetch(f.url + `documents/${document.id}/content`, { headers: manager });
  const original = await fetch(f.url + `carrier-files/${first}/content`, { headers: manager });
  const bytes = Buffer.from(await original.arrayBuffer());
  assert.deepEqual(Buffer.from(await content.arrayBuffer()), bytes);
  assert.equal(content.headers.get("content-type"), "application/pdf");
  assert.deepEqual((await waiting()).map(({ name }) => name), ["Scan.pdf", "Broken.pdf"]);
  const listed = (await f.call("carrier-files")).files.find(({ sha256 }) => sha256 === first);
  assert.deepEqual([listed.filed.map(({ policyId, documentId }) => [policyId, documentId]), listed.reviewedBy], [[[one.id, document.id]], "member-1"]);

  // Asking again, or receiving the file again, changes nothing.
  const again = await f.call("carrier-files/file", { files: files.slice(0, 2) });
  assert.deepEqual(again.filed, result.filed);
  await f.upload("Declarations 1.pdf", bytes);
  assert.equal((await waiting()).length, 2);
  assert.equal((await f.documents()).length, 2);
  // One document can be for two policies.
  assert.equal((await f.call("carrier-files/file", { files: [choice(first, two)] })).filed[0].policyId, two.id);
  assert.deepEqual((await f.documents()).filter(({ data }) => data.sha256 === first).map(({ data }) => data.policyId).sort(), [one.id, two.id].sort());
  const both = (await f.call("carrier-files")).files.find(({ sha256 }) => sha256 === first);
  assert.deepEqual(both.filed.map(({ policyId }) => policyId), [one.id, two.id]);

  // Marking one reviewed says it needs no policy.
  await f.call(`carrier-files/${scan}/review`, {});
  assert.deepEqual((await waiting()).map(({ name }) => name), ["Broken.pdf"]);
});

test("two people filing one document make one, and an interrupted filing is finished", { timeout: 120_000 }, async (t) => {
  const f = await office(t);
  const policy = await f.add("BOP-200001");
  const sha256 = await f.upload("Declarations.pdf", dec("BOP-200001").split("\n"));
  const files = [{ sha256, policyId: policy.id, category: "policy" }];
  const both = await Promise.all([
    f.call("carrier-files/file", { files }),
    f.call("carrier-files/file", { files: [{ ...files[0], category: "other" }] }),
  ]);
  assert.deepEqual(both.map(({ failed }) => failed), [[], []]);
  assert.equal(both[0].filed[0].documentId, both[1].filed[0].documentId);
  assert.equal((await f.documents()).length, 1);
  // The document was saved, but the inbox never heard of it.
  await f.carrierStore.mark("fixture", sha256, { pending: "file", filed: [] });
  const [resumed] = (await f.call("carrier-files/file", { files })).filed;
  assert.equal(resumed.documentId, both[0].filed[0].documentId);
  assert.equal((await f.documents()).length, 1);
  assert.equal((await f.call("carrier-files/open")).documents.length, 0);
});

test("a document that arrived before it could be read is read when someone opens it", { timeout: 60_000 }, async (t) => {
  const f = await office(t);
  const sha256 = await f.upload("Declarations.pdf", dec("BOP-300001").split("\n"));
  await f.carrierStore.mark("fixture", sha256, { found: null });
  assert.ok((await f.call(`carrier-files/${sha256}/found`)).found.numbers.includes("BOP300001"));
  assert.ok((await f.carrierStore.get("fixture", sha256)).found.numbers.includes("BOP300001"));
  const download = await f.upload("Night.al3", Buffer.from("fictional"));
  await f.call(`carrier-files/${download}/found`, undefined, { status: 422 });
  await f.call("carrier-files/file", { files: [{ sha256, policyId: "p", category: "policy" }] }, { status: 403, role: "member" });
  await f.call("carrier-files/file", { files: [] }, { status: 400 });
  const same = { sha256, policyId: "p", category: "policy" };
  await f.call("carrier-files/file", { files: [same, same] }, { status: 400 });
  assert.match((await f.call("carrier-files/file", { files: [{ ...same, sha256: download }] })).failed[0].message, /Only a PDF/);
});

test("a document for a policy whose account was merged stays with that policy", { timeout: 60_000 }, async (t) => {
  const f = await office(t);
  const policy = await f.add("BOP-400001");
  const [primary] = await f.save("accounts", "create", { name: "Fictional Primary", status: "active" });
  await f.save("accounts", "account.consolidate", { targetId: primary.id, targetVersion: primary.version }, f.account);
  const sha256 = await f.upload("Declarations.pdf", dec("BOP-400001").split("\n"));
  const { filed, failed, records } = await f.call("carrier-files/file", { files: [{ sha256, policyId: policy.id, category: "policy" }] });
  assert.deepEqual([filed.length, failed], [1, []]);
  assert.deepEqual([records[0].data.accountId, records[0].data.policyId], [f.account.id, policy.id]);
});

test("a file from outside can't hold the server up with a long run of one mark", () => {
  const started = performance.now();
  for (const mark of ['"', "'", "*", ".", "-", "#", "/", " ", "\t", "9", "A"])
    documentFacts("Fictional.pdf", `Policy A${mark.repeat(59_000)}A`);
  assert.equal(fieldText(`1 Fictional Way${"\t".repeat(59_000)}Suite 2`).length, 59_022);
  assert.ok(performance.now() - started < 2_000);
  // The marks around a number still come off, and lines still become one.
  assert.deepEqual(documentFacts("x.pdf", 'Policy: #"FIC-204418"*.').numbers, ["FIC204418"]);
  assert.equal(fieldText("1 Fictional Way\r\n\n  Suite 2. \nColumbus"), "1 Fictional Way, Suite 2. Columbus");
  assert.equal(fieldText(" \n "), "");
});
