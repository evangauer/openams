import assert from "node:assert/strict";
import { fileTextNote, passagePlace, searchedInside } from "../src/features/agency/file-text";
import { isAppleMobile } from "../src/features/photo-types";
import { readSome } from "../src/features/agency/history-list";

const info = (state: string, pages = 3, readPages = 3) => ({ state, pages, readPages }) as Parameters<typeof fileTextNote>[0];
assert.equal(fileTextNote(undefined), "");
assert.equal(fileTextNote(info("read")), "");
assert.match(fileTextNote(info("waiting")), /Not read yet/);
assert.match(fileTextNote(info("no_text")), /scan/);
assert.match(fileTextNote(info("locked")), /Password/);
assert.equal(fileTextNote(info("partial", 9, 7)), "7 of 9 pages have searchable text.");

assert.equal(fileTextNote({ ...info("partial", 9, 7)!, pendingPages: 2 }), "Scan: 2 of 9 pages still to be recognized.");
assert.match(fileTextNote({ ...info("read")!, recognizedPages: 1 }), /recognized from scanned pages/);
assert.match(searchedInside({ unsearched: { waiting: 0, scans: 1, incomplete: 0 } }), /1 scan or photo still to be recognized\.$/);

// Photos: what is said about them, and only where they are looked into.
assert.match(fileTextNote({ ...info("no_text", 1, 0)!, pendingPages: 1 }, "image/jpeg"), /^Photo: .*still to be recognized/);
assert.match(fileTextNote(info("no_words", 1, 0), "image/png"), /No words could be made out/);
assert.match(searchedInside({ unsearched: { waiting: 0, scans: 0, pictures: 2, incomplete: 0 } }), /inside files and photos\. No words could be made out in 2 photos\.$/);
assert.match(searchedInside({ unsearched: { waiting: 0, incomplete: 3 } }), /inside files\. 3 files can’t be searched fully \(photos, scans, /);
assert.equal(passagePlace({ page: 1, parts: [], recognized: true }, "image/jpeg"), "In the photo");
assert.equal(passagePlace({ page: 2, parts: [], recognized: true }, "application/pdf"), "Page 2 (scan)");
assert.equal(passagePlace({ page: 2, parts: [] }, "application/pdf"), "Page 2");

// Other files have no pages, so none are mentioned.
const EXCEL = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
assert.equal(passagePlace({ page: 7, parts: [], sheet: "Loss runs" }, EXCEL), "Sheet “Loss runs”");
assert.equal(passagePlace({ page: 7, parts: [] }, "message/rfc822"), "In the email");
assert.equal(passagePlace({ page: 7, parts: [] }, "text/csv"), "In the file");
assert.match(fileTextNote(info("partial", 377, 117), EXCEL), /^Only part of this file’s text/);
assert.match(fileTextNote(info("no_text", 0, 0), EXCEL), /Pictures inside it aren’t read/);

const base = "Searches names, descriptions and the text inside files.";
assert.equal(searchedInside({ unsearched: { waiting: 0, incomplete: 0 } }), base);
assert.match(searchedInside({ unsearched: { waiting: 1, incomplete: 1200 } }), /1 file still to be read\. 1,200 files can’t be searched fully/);
assert.match(searchedInside({ unordered: true }), /older files isn’t searched/);

// Passages from every page of results are kept, and the counts from the first.
const pages = [
  { items: [{ id: "a" }], nextCursor: "2", texts: { a: info("read") }, unsearched: { waiting: 4, incomplete: 0 } },
  { items: [{ id: "b" }], nextCursor: null, texts: { b: info("locked") } },
];
globalThis.fetch = (async () => new Response(JSON.stringify(pages.shift()), { headers: { "content-type": "application/json" } })) as typeof fetch;
async function pagesTest() {
  const read = await readSome("documents", { search: "hail" }, 50, null, new AbortController().signal);
  assert.deepEqual(Object.keys(read.texts!), ["a", "b"]);
  assert.deepEqual(read.unsearched, { waiting: 4, incomplete: 0 });
  console.log("PASS file text: results say which files could not be searched, and why.");
}
void pagesTest();

// An iPhone sends JPEGs by itself unless a page asks for HEIC, so it is only offered elsewhere.
assert.equal(isAppleMobile({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)", maxTouchPoints: 5 }), true);
assert.equal(isAppleMobile({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 }), true);
assert.equal(isAppleMobile({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 }), false);
assert.equal(isAppleMobile({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 10 }), false);
