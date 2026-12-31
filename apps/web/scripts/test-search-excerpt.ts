import assert from "node:assert/strict";
import { searchExcerpt, searchWords } from "@openams/contracts";
import { noteAuthor, type AmsRecord } from "../src/features/agency/model";

const plain = (parts: { text: string }[]) => parts.map((part) => part.text).join("");
const hits = (parts: { text: string; hit: boolean }[]) => parts.filter((p) => p.hit).map((p) => p.text);

// Whole text when it fits, with every match marked and nothing lost.
let parts = searchExcerpt("Roofing quote: the ROOFER called. Proof sent.", "roof");
assert.equal(plain(parts), "Roofing quote: the ROOFER called. Proof sent.");
assert.deepEqual(hits(parts), ["Roofing", "ROOFER"], "the start of a word, never its middle");
assert.deepEqual(hits(searchExcerpt("Call J. at 5 for a cafe or Café", "j caf")), ["J", "cafe", "Café"]);
assert.deepEqual(hits(searchExcerpt("an answer", "an")), ["an"], "short words match whole");
assert.deepEqual(hits(searchExcerpt("anything", "")), []);
assert.deepEqual(searchExcerpt("", "roof"), []);
// Markup in a message is text like any other.
assert.equal(plain(searchExcerpt("<b>hail</b>  \n damage", "hail")), "<b>hail</b> damage");

// A phone or policy number is one mark, however it was typed or written.
const marked = (written: string, typed: string) =>
  assert.deepEqual(hits(searchExcerpt(`Call Dana, ${written}, about the roof`, typed)), [written], `${typed} in ${written}`);
for (const typed of ["614-555-0164", "6145550164", "(614) 555-0164", "+1 614.555.0164", "+1 (614) 555\u20110164", "1-614-555-0164", "16145550164"])
  for (const written of ["614-555-0164", "6145550164", "614) 555-0164", "614 555 0164", "614.555.0164", "16145550164"])
    marked(written, typed);
for (const typed of ["BOP-0012345", "BOP0012345", "bop.001"]) marked("BOP-0012345", typed);
for (const typed of ["DEMO-GL-1042", "DEMOGL1042", "demogl-1042"])
  for (const written of ["DEMO-GL-1042", "DEMOGL1042", "DEMO GL 1042"]) marked(written, typed);
marked("555-0164", "5550164");
for (const [typed, written] of [
  ["77001234", "7700-1234"], ["FIX0123456", "FIX 012 34 56"], ["fix25812345670", "FIX-258-123456-70"],
  ["512345601", "5-123-456-01"], ["123456789", "12-3456789"], ["11012026", "11/01/2026"],
])
  marked(written, typed);
for (const [typed, written] of [
  ["6145550164", "614 claims, 555 calls and 0164 notes"], // apart they are no phone number
  ["2500", "Paid $25.00"],
  ["1/1/2026", "Renews 11/2026"],
  ["1/12/2026", "Renews 11/2/2026"], // the same digits, another day
  ["0164", "Call 6145550164"],
])
  assert.deepEqual(hits(searchExcerpt(written, typed)), typed.includes("/") ? ["2026"] : [], `${typed} in ${written}`);

// A long text is cut around the place that answers most of the search.
const filler = "Routine renewal wording that says very little. ".repeat(30);
const text = `${filler}The hail claim was opened. ${filler}Hail damage to the garage roof was photographed. ${filler}`;
parts = searchExcerpt(text, "hail garage", 160);
assert.deepEqual(hits(parts), ["Hail", "garage"]);
assert.ok(plain(parts).length <= 166, String(plain(parts).length));
assert.ok(plain(parts).startsWith("… ") && plain(parts).endsWith(" …"));
assert.ok(text.includes(plain(parts).slice(2, -2)), "cut between words, unchanged inside");
// A match at either end, one in a word longer than the space, and no match at all.
assert.deepEqual(hits(searchExcerpt(`Hail ${filler}`, "hail", 120)), ["Hail"]);
assert.deepEqual(hits(searchExcerpt(`${filler}hail`, "hail", 120)), ["hail"]);
assert.ok(plain(searchExcerpt("x".repeat(500), "xxx", 100)).length <= 104);
assert.ok(plain(searchExcerpt(filler, "zeppelin", 100)).startsWith("Routine renewal"));

// Every match the server would accept can be marked, for many random texts.
let seed = 11;
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const matches = (term: string, word: string) => (term.length < 3 ? word === term : word.startsWith(term));
const pool = "hail roof roofing garage a an client-side O'Brien naïve 88213 POL-1 called".split(" ");
for (let run = 0; run < 2000; run++) {
  const body = Array.from({ length: 5 + random(80) }, () => pool[random(pool.length)]).join(" ");
  const search = pool[random(pool.length)].slice(0, 1 + random(8));
  const shown = searchExcerpt(body, search, 60 + random(100));
  const found = searchWords(search).some((term) => searchWords(body).some((word) => matches(term, word)));
  assert.equal(hits(shown).length > 0, found, `${search} in ${body}`);
  assert.ok(body.includes(plain(shown).replace(/^… | …$/g, "")));
}

const note = (importOrigin: unknown, createdBy = "m1") =>
  ({ createdBy, data: { importOrigin } }) as unknown as AmsRecord<"notes">;
const session = { members: [{ id: "m1", name: "Fictional Teammate" }] } as Parameters<typeof noteAuthor>[1];
assert.equal(noteAuthor(note(null), session), "Fictional Teammate");
assert.equal(noteAuthor(note(null, "gone"), session), "Former teammate");
assert.equal(noteAuthor(note({ source: "Fictional Legacy", sourceAuthor: "R. Example" }), session), "R. Example");
assert.equal(noteAuthor(note({ source: "Fictional Legacy", sourceAuthor: "" }), session), "Imported from Fictional Legacy");
console.log("PASS search excerpts: matches agree with the server, a number is marked however it is written, long text is cut around the best match, and imported notes keep their author.");
