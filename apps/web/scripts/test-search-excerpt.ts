import assert from "node:assert/strict";
import { searchExcerpt, searchWords, searchWordMatches } from "@openams/contracts";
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
const pool = "hail roof roofing garage a an client-side O'Brien naïve 88213 POL-1 called".split(" ");
for (let run = 0; run < 2000; run++) {
  const body = Array.from({ length: 5 + random(80) }, () => pool[random(pool.length)]).join(" ");
  const search = pool[random(pool.length)].slice(0, 1 + random(8));
  const shown = searchExcerpt(body, search, 60 + random(100));
  const found = searchWords(search).some((term) => searchWords(body).some((word) => searchWordMatches(term, word)));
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
console.log("PASS search excerpts: matches agree with the server, long text is cut around the best match, and imported notes keep their author.");
