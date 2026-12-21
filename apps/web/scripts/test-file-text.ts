import assert from "node:assert/strict";
import { fileTextNote, searchedInside } from "../src/features/agency/file-text";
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
assert.match(searchedInside({ unsearched: { waiting: 0, scans: 1, incomplete: 0 } }), /1 scan still to be recognized\.$/);

const base = "Searches names, descriptions and the text inside PDFs.";
assert.equal(searchedInside({ unsearched: { waiting: 0, incomplete: 0 } }), base);
assert.match(searchedInside({ unsearched: { waiting: 1, incomplete: 1200 } }), /1 PDF still to be read\. 1,200 PDFs can’t be searched fully/);
assert.match(searchedInside({ unordered: true }), /older PDFs isn’t searched/);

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
