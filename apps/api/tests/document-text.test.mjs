// Searching the text inside filed documents. Runs on both storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { AmsListSchema, searchWords } from "@openams/contracts";
import {
  documentText, PAGE_BREAK, readPdfText, readWaitingDocuments, searchPassage, textHas, foldedText, TEXT_LIMITS,
  pictureSize, readPicture,
  withoutRecognition,
} from "../dist/document-text.js";
import { recognizePages, recognizeWaitingScans } from "../dist/scan-reader.js";
import { fileHash } from "../dist/files.js";
import { versioned } from "../dist/repository.js";
import { EXCEL, workbook } from "./support/office.mjs";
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
  const matches = (term, word) => ([...term].length < 3 ? word === term : word.startsWith(term));
  for (let run = 0; run < 3000; run++) {
    const text = Array.from({ length: 1 + random(12) }, () => pool[random(pool.length)]).join(" ");
    for (const term of searchWords(pool[random(pool.length)].slice(0, 1 + random(8))))
      assert.equal(
        textHas(foldedText(text), term),
        searchWords(text).some((word) => matches(term, word)),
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
      loss: await pdf([["Loss run for the bakery", "Adjuster: (614) 555-0164"], ["Claim 88213: hail damage to the garage roof"]]),
      scan: await pdf([[]]),
      dec: await pdf([["Declarations. Hail deductible 2 percent.", "Policy DEMO-24680135791234567 and 12-34-56-78"]]),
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
    assert.deepEqual(page.unsearched, { waiting: 4, scans: 0, pictures: 0, incomplete: 0 });
    assert.equal(page.texts.scan.state, "waiting");

    const run = () => readWaitingDocuments({ repository, files, tenantId: tenant, deadline: Date.now() + 60_000 });
    assert.equal(await run(), 5);
    assert.equal(await run(), 0, "each file is read once; the missing one waits its turn");

    page = await search(repository, "hail");
    assert.deepEqual(ids(page), ["sheet", "dec", "scan", "loss"], "newest first, names and text together");
    assert.deepEqual(page.unsearched, { waiting: 1, scans: 1, pictures: 0, incomplete: 0 });
    assert.equal(page.texts.loss.passage.page, 2);
    assert.equal(shown(page, "loss"), "Claim 88213: hail damage to the garage roof");
    assert.equal(page.texts.scan.state, "no_text");
    assert.equal(page.texts.scan.passage, undefined);
    assert.equal(page.texts.sheet, undefined);

    assert.deepEqual(ids(await search(repository, "file loss garag")), ["loss"], "one word from the name, others inside");
    assert.deepEqual(ids(await search(repository, "arage")), [], "word beginnings only");
    for (const query of ["DEMO24680135791234567", "12345678"])
      assert.deepEqual(ids(await search(repository, query)), ["dec"], query);
    const phone = await search(repository, "6145550164");
    assert.deepEqual(ids(phone), ["loss"], "a number, however it was typed or printed");
    assert.deepEqual(phone.texts.loss.passage.parts.filter((part) => part.hit).map((part) => part.text), ["614) 555-0164"]);
    assert.deepEqual(ids(await search(repository, "hail", { includeArchived: "only" })), ["old"]);
    const scoped = await repository.list(tenant, "documents", {
      ...AmsListSchema.parse({ order: "recent", search: "hail" }), accountIds: ["acct-b"],
    });
    assert.deepEqual(ids(scoped), ["dec"]);
    assert.deepEqual(scoped.unsearched, { waiting: 0, scans: 0, pictures: 0, incomplete: 0 });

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
    assert.deepEqual((await search(repository, "hail")).unsearched, { waiting: 0, scans: 1, pictures: 0, incomplete: 1 });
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

// Page 1 is text. 2 is a scan, 3 a sideways scan under a signing stamp, 4 is blank, 5 a photo.
const scans = await readFile(new URL("./fixtures/scans.pdf", import.meta.url));

test("scanned pages are recognized on this computer, the right way up", async () => {
  const read = await readPdfText(scans);
  assert.equal(read.state, "partial");
  assert.deepEqual(read.scan.pending, [2, 3, 4, 5], "a stamp on a scan doesn't make it readable");
  assert.equal(read.readPages, 1);
  const { pages, end } = await recognizePages(scans, read.scan.pending);
  assert.equal(end, "done");
  assert.match(pages.get(2).text, /Zeppelin Hangar Rentals/);
  assert.match(pages.get(2).text, /FIC-204418/);
  assert.match(pages.get(3).text, /sprinkler system must stay in service/);
  assert.deepEqual(pages.get(4), { text: null, blank: true });
  assert.deepEqual(pages.get(5), { text: null, blank: false }, "a photo gives no made-up words");
});

test("the formats office scanners write are recognized, up to 600 dpi", async () => {
  for (const name of ["scan-fax-600dpi.pdf", "scan-jbig2.pdf"]) {
    const bytes = await readFile(new URL(`./fixtures/${name}`, import.meta.url));
    const { pages } = await recognizePages(bytes, (await readPdfText(bytes)).scan.pending);
    assert.match(pages.get(1).text ?? "", /Zeppelin Hangar Rentals/, name);
  }
});

test("scans are searched once recognized, resume where they stopped, and never block the queue", async () => {
  const folder = await mkdtemp(join(tmpdir(), "openams-scan-"));
  const repository = openRepository(":memory:");
  const files = openFiles(folder);
  const run = (recognize) =>
    recognizeWaitingScans({ repository, files, tenantId: tenant, deadline: Date.now() + 60_000, recognize });
  const state = async (id) => (await search(repository, id)).texts[id];
  try {
    const rows = [doc("first", 1, scans), doc("second", 2, scans)];
    for (const row of rows) await files.put(row.data.storageKey, scans, "application/pdf");
    await save(repository, ...rows);
    await readWaitingDocuments({ repository, files, tenantId: tenant, deadline: Date.now() + 60_000 });

    let page = await search(repository, "sprinkler");
    assert.deepEqual(ids(page), []);
    assert.deepEqual(page.unsearched, { waiting: 0, scans: 2, pictures: 0, incomplete: 0 });
    assert.equal((await state("first")).pendingPages, 4);
    const off = withoutRecognition(await search(repository, "first"));
    assert.deepEqual(off.unsearched, { waiting: 0, incomplete: 2 }, "nothing is promised while it is off");
    assert.equal(off.texts.first.pendingPages, undefined);

    // An engine that can't start says nothing about the files.
    assert.equal(await run(async () => ({ pages: new Map(), end: "unavailable" })), 0);
    assert.equal((await search(repository, "sprinkler")).unsearched.scans, 2);

    // Stopped part-way: what was found is kept and searchable.
    const asked = [];
    await run(async (_bytes, pages) => {
      asked.push(pages);
      return { pages: new Map([[2, { text: "hail sprinkler report", blank: false }]]), end: "stopped" };
    });
    assert.deepEqual(asked, [[2, 3, 4, 5], [2, 3, 4, 5]]);
    page = await search(repository, "sprinkler");
    assert.deepEqual(ids(page), ["second", "first"]);
    assert.equal(page.texts.first.passage.recognized, true);
    assert.equal(page.texts.first.passage.page, 2);
    assert.deepEqual(page.unsearched, { waiting: 0, scans: 2, pictures: 0, incomplete: 0 });
    assert.equal((await search(repository, "cover letter")).texts.first.passage.recognized, undefined);

    // Page 3 stops the engine twice, so it is left out and the rest goes on.
    const breaks = async (_bytes, [next]) =>
      next === 3
        ? { pages: new Map(), end: "broke" }
        : { pages: new Map([[4, { text: null, blank: true }], [5, { text: "photo caption", blank: false }]]), end: "done" };
    await run(breaks);
    assert.equal((await state("first")).pendingPages, 3);
    await run(breaks);
    assert.equal((await state("first")).pendingPages, 2);
    await run(breaks);
    const done = await search(repository, "caption");
    assert.deepEqual(ids(done), ["second", "first"]);
    assert.deepEqual(done.unsearched, { waiting: 0, scans: 0, pictures: 0, incomplete: 2 });
    assert.deepEqual(
      [done.texts.first.state, done.texts.first.readPages, done.texts.first.recognizedPages],
      ["partial", 4, 2],
    );
    assert.equal(await run(() => assert.fail("nothing is left to recognize")), 0);

    // With every page accounted for, blank ones included, the file is fully searchable.
    const whole = doc("whole", 3, scans);
    await files.put(whole.data.storageKey, scans, "application/pdf");
    await save(repository, whole);
    await readWaitingDocuments({ repository, files, tenantId: tenant, deadline: Date.now() + 60_000 });
    await run(async (_bytes, pages) => ({
      pages: new Map(pages.map((n) => [n, n === 4 ? { text: null, blank: true } : { text: "words", blank: false }])),
      end: "done",
    }));
    assert.equal((await state("whole")).state, "read");
  } finally {
    repository.close?.();
    await rm(folder, { recursive: true, force: true });
  }
});

test("a page that takes too long ends the engine, not the server", async () => {
  const { pages, end } = await recognizePages(scans, [2, 3], { pageMs: 1 });
  assert.ok(end === "broke" || end === "unavailable");
  assert.equal(pages.size, 0);
  assert.equal((await recognizePages(scans, [2, 3], { stopped: () => true })).end, "stopped");
});

// A letter on a table, held at an angle, in shadow, with the phone on its side.
const letter = await readFile(new URL("./fixtures/photo-letter.jpg", import.meta.url));
function drawn(width, height, type, paint) {
  const canvas = createCanvas(width, height);
  paint?.(canvas.getContext("2d"));
  return canvas.toBuffer(type);
}

/** A right header with nothing usable after it. */
const torn = Buffer.concat([drawn(400, 300, "image/png").subarray(0, 33), Buffer.alloc(200, 7)]);

test("a picture's size is known before it is opened", () => {
  assert.deepEqual(pictureSize(drawn(31, 17, "image/png")), { width: 31, height: 17 });
  assert.deepEqual(pictureSize(drawn(31, 17, "image/jpeg")), { width: 31, height: 17 });
  assert.equal(readPicture(letter).state, "no_text");
  assert.deepEqual(readPicture(letter).scan.pending, [1]);
  const huge = drawn(31, 17, "image/png");
  huge.writeUInt32BE(60_000, 16);
  huge.writeUInt32BE(60_000, 20);
  assert.equal(readPicture(huge).state, "failed", "refused without allocating it");
  for (const bad of [Buffer.alloc(0), Buffer.from([255, 216, 255]), Buffer.from("no picture at all, only text"), letter.subarray(0, 40), Buffer.concat([Buffer.from([255, 216]), Buffer.alloc(40, 255)])])
    assert.equal(readPicture(bad).state, "failed");
});

test("photos and screenshots are recognized", async () => {
  const read = async (bytes) => (await recognizePages(bytes, [1], { picture: true })).pages.get(1);
  const { text } = await read(letter);
  for (const words of [/Zeppelin Hangar Rentals/i, /FIC-204418/, /sprinkler system at 14 Lakeshore Road/, /4,815\.20/])
    assert.match(text, words);
  // Black writing on a see-through background.
  const clear = drawn(900, 300, "image/png", (context) => {
    context.font = "36px sans-serif";
    context.fillText("Deductible for hail is two percent", 40, 120);
  });
  assert.match((await read(clear)).text, /Deductible for hail is two percent/);
  assert.deepEqual(await read(drawn(400, 300, "image/png")), { text: null, blank: true });
  const wall = drawn(900, 600, "image/jpeg", (context) => {
    for (let row = 0; row < 12; row++)
      for (let brick = 0; brick < 9; brick++) {
        context.fillStyle = `rgb(${140 + ((row * 7 + brick * 13) % 40)},60,45)`;
        context.fillRect(brick * 110 - (row % 2) * 55, row * 50, 104, 45);
      }
  });
  assert.deepEqual(await read(wall), { text: null, blank: false }, "no made-up words");
  assert.equal((await read(torn)).unopened, true);
});

test("a photo of a letter is found by its words, and one without words is told apart", async () => {
  const folder = await mkdtemp(join(tmpdir(), "openams-photo-"));
  const repository = openRepository(":memory:");
  const files = openFiles(folder);
  try {
    const photo = (id, n, bytes, mediaType = "image/jpeg") =>
      doc(id, n, bytes, { name: `${id}.${mediaType === "image/png" ? "png" : "jpg"}`, mediaType });
    const contents = { letter, roof: Buffer.concat([letter, Buffer.from("1")]), torn };
    const rows = [photo("letter", 1, contents.letter), photo("roof", 2, contents.roof), photo("torn", 3, contents.torn, "image/png")];
    for (const row of rows) await files.put(row.data.storageKey, contents[row.id], row.data.mediaType);
    await save(repository, ...rows);
    const input = { repository, files, tenantId: tenant, deadline: Date.now() + 60_000 };
    assert.equal((await search(repository, "sprinkler")).unsearched.waiting, 3);
    assert.equal(await readWaitingDocuments(input), 3);
    assert.deepEqual((await search(repository, "sprinkler")).unsearched, { waiting: 0, scans: 3, pictures: 0, incomplete: 0 });
    assert.deepEqual(withoutRecognition(await search(repository, "sprinkler")).unsearched, { waiting: 0, incomplete: 3 });

    await recognizeWaitingScans({
      ...input,
      recognize: async (bytes, pages, options) => {
        assert.equal(options.picture, true);
        return bytes.equals(contents.roof)
          ? { pages: new Map([[1, { text: null, blank: false }]]), end: "done" }
          : recognizePages(bytes, pages, options);
      },
    });
    const page = await search(repository, "sprinkler lakeshore");
    assert.deepEqual(ids(page), ["letter"]);
    assert.equal(page.texts.letter.state, "read");
    assert.equal(page.texts.letter.passage.recognized, true);
    assert.deepEqual(page.unsearched, { waiting: 0, scans: 0, pictures: 1, incomplete: 1 });
    assert.equal((await search(repository, "roof")).texts.roof.state, "no_words");
    assert.equal((await search(repository, "torn")).texts.torn.state, "failed");
  } finally {
    repository.close?.();
    await rm(folder, { recursive: true, force: true });
  }
});

test("Excel sheets and emails are searched beside PDFs", async () => {
  const folder = await mkdtemp(join(tmpdir(), "openams-office-"));
  const repository = openRepository(":memory:");
  const files = openFiles(folder);
  try {
    const contents = {
      fleet: workbook({ Drivers: "<row><c t='inlineStr'><is><t>Juniper Vale</t></is></c></row>", "Loss runs": "<row><c t='inlineStr'><is><t>Hail on the garage</t></is></c></row>" }),
      mail: Buffer.from("Subject: Hail claim\r\nFrom: a@example.test\r\n\r\nThe garage roof was hit.\r\n"),
    };
    const rows = [
      doc("fleet", 1, contents.fleet, { name: "fleet.xlsx", mediaType: EXCEL }),
      doc("mail", 2, contents.mail, { name: "message.eml", mediaType: "message/rfc822" }),
    ];
    for (const row of rows) await files.put(row.data.storageKey, contents[row.id], row.data.mediaType);
    await save(repository, ...rows);
    assert.equal(await readWaitingDocuments({ repository, files, tenantId: tenant, deadline: Date.now() + 60_000 }), 2);
    const page = await search(repository, "hail garage");
    assert.deepEqual(ids(page), ["mail", "fleet"]);
    assert.equal(page.texts.fleet.passage.sheet, "Loss runs");
    assert.equal(page.texts.mail.passage.sheet, undefined);
    assert.deepEqual(page.unsearched, { waiting: 0, scans: 0, pictures: 0, incomplete: 0 });
    assert.equal((await search(repository, "juniper")).texts.fleet.passage.sheet, "Drivers");
  } finally {
    repository.close?.();
    await rm(folder, { recursive: true, force: true });
  }
});
