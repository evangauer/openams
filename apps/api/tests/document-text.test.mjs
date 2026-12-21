// Searching the text inside filed PDFs. Runs on both storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { AmsListSchema, searchWords, searchWordMatches } from "@openams/contracts";
import {
  documentText, PAGE_BREAK, readPdfText, readWaitingDocuments, searchPassage, textHasWord, foldedText, TEXT_LIMITS,
} from "../dist/document-text.js";
import { fileHash } from "../dist/files.js";
import { versioned } from "../dist/repository.js";
import { openFiles, openRepository } from "./support/backend.mjs";

const tenant = "fictional-reading-agency";
async function pdf(pages, form) {
  const file = await PDFDocument.create();
  const font = await file.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = file.addPage();
    lines.forEach((line, n) => page.drawText(line, { x: 40, y: 740 - n * 18, size: 11, font }));
  }
  form?.(file);
  return Buffer.from(await file.save());
}
const at = (n) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();
const doc = (id, n, bytes, data = {}, extra = {}) =>
  versioned({
    id, kind: "documents", revision: 1, createdAt: at(n), updatedAt: at(n), createdBy: "m", updatedBy: "m", archivedAt: null,
    data: {
      accountId: "acct-a", policyId: null, name: `file-${id}.pdf`, mediaType: "application/pdf", bytes: bytes.length,
      sha256: fileHash(bytes), storageKey: `ams-documents/${tenant}/${id}/${fileHash(bytes)}`, category: "other",
      supersedesId: null, description: "", ...data,
    },
    ...extra,
  });
async function save(repository, ...records) {
  await repository.transact(tenant, async (tx) => {
    records.forEach((row) => tx.put(row));
    tx.audit({
      id: randomUUID(), sequence: await tx.nextSequence(), commandId: randomUUID(), action: "create", actorId: "m",
      actorName: "Fictional Manager", at: at(0), accountId: null, records: [], reason: "", details: {},
    });
  });
}
const search = (repository, text, options = {}) =>
  repository.list(tenant, "documents", AmsListSchema.parse({ order: "recent", search: text, ...options }));
const ids = (page) => page.items.map((row) => row.id);
const shown = (page, id) => page.texts[id]?.passage?.parts.map((part) => part.text).join("");

test("reads pages, form answers and nothing hidden", async () => {
  const bytes = await pdf([["Loss run", "Water damage at the bakery"], ["Second page: hail"]], (file) => {
    const form = file.getForm();
    const page = file.getPage(0);
    const field = (name, value, set) => {
      const text = form.createTextField(name);
      set?.(text);
      text.setText(value);
      text.addToPage(page, { x: 40, y: 400, width: 200, height: 20 });
    };
    field("insured", "Zeppelin Hangar LLC");
    field("secret", "hunter2", (text) => text.enablePassword());
    const state = form.createDropdown("state");
    state.setOptions(["Texas", "Ohio"]);
    state.select("Ohio");
    state.addToPage(page, { x: 40, y: 300, width: 100, height: 20 });
  });
  const result = await readPdfText(bytes);
  const [first, second] = result.text.split(PAGE_BREAK);
  assert.equal(result.state, "read");
  assert.deepEqual([result.pages, result.readPages], [2, 2]);
  assert.match(first, /Water damage at the bakery/);
  assert.match(first, /Zeppelin Hangar LLC/);
  assert.match(first, /Ohio/);
  assert.doesNotMatch(first, /hunter2/);
  assert.equal(second, "Second page: hail");
  assert.equal(searchPassage(result.text, "hail").page, 2);
});

test("scans, damaged files, blank pages and slow files are told apart", async () => {
  assert.equal((await readPdfText(await pdf([[], []]))).state, "no_text");
  const mixed = await readPdfText(await pdf([["Words"], []]));
  assert.deepEqual([mixed.state, mixed.pages, mixed.readPages], ["partial", 2, 1]);
  assert.equal((await readPdfText(Buffer.from("%PDF-1.7 not really"))).state, "failed");
  const long = await pdf(Array.from({ length: 30 }, () => ["Words"]));
  assert.equal(await readPdfText(long, { timeoutMs: 1 }), null, "worth another try");
  assert.equal((await readPdfText(long, { timeoutMs: 1, lastTry: true })).state, "failed");
});

test("a very long file is kept up to the limit and says so", () => {
  const page = (n) => Array.from({ length: 2000 }, (_, i) => `w${n}x${i}`).join(" ");
  const result = documentText(Array.from({ length: 60 }, (_, n) => page(n)), 60);
  assert.equal(result.state, "partial");
  assert.ok(result.readPages > 0 && result.readPages < 60);
  assert.ok(Buffer.byteLength(result.text) <= TEXT_LIMITS.bytes);
  assert.equal(documentText(["x".repeat(TEXT_LIMITS.bytes + 1)], 1).state, "partial");
  assert.equal(documentText(["ok \ud800 text"], 1).text, "ok text", "nothing storage would refuse");
});

test("matching whole text agrees with matching word by word", () => {
  const pool = "hail roof roofing garage a an client-side O'Brien naïve 88213 POL-1 Café".split(" ");
  let seed = 5;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let run = 0; run < 3000; run++) {
    const text = Array.from({ length: 1 + random(12) }, () => pool[random(pool.length)]).join(" ");
    for (const term of searchWords(pool[random(pool.length)].slice(0, 1 + random(8))))
      assert.equal(
        textHasWord(foldedText(text), term),
        searchWords(text).some((word) => searchWordMatches(term, word)),
        `${term} in ${text}`,
      );
  }
});

test("search finds files by what is inside them and says what it could not look in", async () => {
  const folder = await mkdtemp(join(tmpdir(), "openams-text-"));
  const repository = openRepository(":memory:");
  const files = openFiles(folder);
  try {
    const contents = {
      loss: await pdf([["Loss run for the bakery"], ["Claim 88213: hail damage to the garage roof"]]),
      scan: await pdf([[]]),
      dec: await pdf([["Declarations. Hail deductible 2 percent."]]),
      old: await pdf([["Hail schedule from an archived term"]]),
      lost: await pdf([["Hail words nobody can open"]]),
    };
    const rows = [
      doc("loss", 1, contents.loss),
      doc("scan", 2, contents.scan, { name: "hail photos.pdf" }),
      doc("dec", 3, contents.dec, { accountId: "acct-b" }),
      doc("old", 4, contents.old, {}, { archivedAt: at(9) }),
      doc("lost", 5, contents.lost),
      doc("sheet", 6, Buffer.from("PK"), { name: "hail.xlsx", mediaType: "application/x" }),
    ];
    for (const row of rows)
      if (!["lost", "sheet"].includes(row.id))
        await files.put(row.data.storageKey, contents[row.id], "application/pdf");
    await save(repository, ...rows);

    // Before anything is read only names match, and the search says so.
    let page = await search(repository, "hail");
    assert.deepEqual(ids(page), ["sheet", "scan"]);
    assert.deepEqual(page.unsearched, { waiting: 4, incomplete: 0 });
    assert.equal(page.texts.scan.state, "waiting");

    const run = () => readWaitingDocuments({ repository, files, tenantId: tenant, deadline: Date.now() + 60_000 });
    assert.equal(await run(), 5);
    assert.equal(await run(), 0, "each file is read once; the missing one waits its turn");

    page = await search(repository, "hail");
    assert.deepEqual(ids(page), ["sheet", "dec", "scan", "loss"], "newest first, names and text together");
    assert.deepEqual(page.unsearched, { waiting: 1, incomplete: 1 });
    assert.equal(page.texts.loss.passage.page, 2);
    assert.equal(shown(page, "loss"), "Claim 88213: hail damage to the garage roof");
    assert.equal(page.texts.scan.state, "no_text");
    assert.equal(page.texts.scan.passage, undefined);
    assert.equal(page.texts.sheet, undefined);

    assert.deepEqual(ids(await search(repository, "file loss garag")), ["loss"], "one word from the name, others inside");
    assert.deepEqual(ids(await search(repository, "arage")), [], "word beginnings only");
    assert.deepEqual(ids(await search(repository, "hail", { includeArchived: "only" })), ["old"]);
    const scoped = await repository.list(tenant, "documents", {
      ...AmsListSchema.parse({ order: "recent", search: "hail" }), accountIds: ["acct-b"],
    });
    assert.deepEqual(ids(scoped), ["dec"]);
    assert.deepEqual(scoped.unsearched, { waiting: 0, incomplete: 0 });

    // Page by page gives the same files, without repeating the counts.
    const first = await search(repository, "hail", { limit: 2 });
    const second = await search(repository, "hail", { limit: 2, cursor: first.nextCursor });
    assert.deepEqual([...ids(first), ...ids(second)], ["sheet", "dec", "scan", "loss"]);
    assert.equal(second.unsearched, undefined);

    // Renaming or archiving a document keeps its text, and the record never holds it.
    const before = await repository.get(tenant, "documents", "loss");
    assert.deepEqual(before, JSON.parse(JSON.stringify(rows[0])));
    const { version: _version, ...rest } = before;
    await save(repository, versioned({ ...rest, revision: 2, data: { ...rest.data, name: "renamed.pdf" } }));
    assert.deepEqual(ids(await search(repository, "renam garage")), ["loss"]);
    assert.equal(await run(), 0);
    const plain = await repository.list(tenant, "documents", AmsListSchema.parse({}));
    assert.equal(plain.texts, undefined);
    assert.equal(plain.unsearched, undefined);

    // A file that never opens is given up on and reported.
    const later = async () => {
      for (const { document, attempts } of await repository.documentsToRead(tenant, "2099-01-01T00:00:00.000Z", 10)) {
        assert.equal(document.id, "lost");
        return attempts;
      }
    };
    assert.equal(await later(), 1);
    await repository.saveDocumentText(tenant, "lost", { attempts: 3, retryAt: "2026-01-01T00:00:00.000Z" });
    assert.equal(await run(), 1);
    assert.equal(await later(), undefined);
    assert.deepEqual((await search(repository, "hail")).unsearched, { waiting: 0, incomplete: 2 });
    if (repository.reindex) {
      await repository.reindex(tenant);
      assert.equal(await later(), undefined, "reindexing doesn't read files again");
      assert.deepEqual(ids(await search(repository, "garage")), ["loss"]);
    }
  } finally {
    repository.close?.();
    await rm(folder, { recursive: true, force: true });
  }
});

test("a file whose bytes don't match its record is not searched", async () => {
  const folder = await mkdtemp(join(tmpdir(), "openams-text-"));
  const repository = openRepository(":memory:");
  const files = openFiles(folder);
  try {
    const row = doc("changed", 1, await pdf([["original"]]));
    await files.put(row.data.storageKey, await pdf([["substitute"]]), "application/pdf");
    const elsewhere = doc("elsewhere", 2, await pdf([["another"]]), { storageKey: "ams-documents/someone-else/x/y" });
    await save(repository, row, elsewhere);
    await readWaitingDocuments({ repository, files, tenantId: tenant, deadline: Date.now() + 60_000 });
    assert.deepEqual(ids(await search(repository, "substitute")), []);
    assert.deepEqual((await search(repository, "changed")).texts.changed.state, "failed");
    assert.deepEqual((await search(repository, "elsewhere")).texts.elsewhere.state, "failed");
  } finally {
    repository.close?.();
    await rm(folder, { recursive: true, force: true });
  }
});
