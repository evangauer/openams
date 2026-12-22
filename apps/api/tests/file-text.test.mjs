// Reading Word, Excel, text and email files.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE_BREAK, readFileText, TEXT_LIMITS } from "../dist/document-text.js";
import { EXCEL, links, office, WORD, workbook } from "./support/office.mjs";

const read = async (bytes, type) => readFileText(Buffer.from(bytes), type);
const word = (body, extra = {}, targets = []) =>
  office({
    "_rels/.rels": links(["officeDocument", "/word/document2.xml"]),
    "word/document2.xml": `<w:document><w:body>${body}</w:body></w:document>`,
    "word/_rels/document2.xml.rels": links(...targets),
    ...extra,
  });

test("a Word file is read as people see it", async () => {
  const bytes = word(
    `<w:p><w:r><w:t>Zeppelin Han</w:t></w:r><w:r><w:t>gar &amp; Sons</w:t></w:r></w:p>
     <w:p><w:del><w:r><w:delText>removedword</w:delText></w:r></w:del><w:r><w:instrText>FIELDCODE</w:instrText></w:r>
     <w:moveFrom><w:r><w:t>movedaway</w:t></w:r></w:moveFrom><w:r><w:t>Hail</w:t><w:tab/><w:t>damage</w:t></w:r></w:p>
     <mc:AlternateContent><mc:Choice><w:t>In a box</w:t></mc:Choice><mc:Fallback><w:t>In a box</w:t></mc:Fallback></mc:AlternateContent>`,
    { "word/footer1.xml": "<w:ftr><w:p><w:t>FIC-204418</w:t></w:p></w:ftr>", "word/comments.xml": "<w:comments><w:comment><w:p><w:t>Ask Juniper</w:t></w:p></w:comment></w:comments>" },
    [["footer", "footer1.xml"], ["comments", "comments.xml"]],
  );
  const { state, text } = await read(bytes, WORD);
  assert.equal(state, "read");
  assert.equal(text, "Zeppelin Hangar & Sons Hail damage In a box FIC-204418 Ask Juniper");
  assert.equal((await read(word("<w:p/>"), WORD)).state, "read", "an empty file hides nothing");
  assert.equal((await read(word("<w:p/>", { "word/media/image1.png": "x" }), WORD)).state, "no_text");
});

test("an Excel file is searched the way it looks", async () => {
  const styles = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="00000"/><numFmt numFmtId="166" formatCode="[$-409]mmmm d, yyyy;@"/></numFmts>
    <cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs>${[0, 14, 164, 165, 10, 166, 20].map((id) => `<xf numFmtId="${id}"/>`).join("")}</cellXfs></styleSheet>`;
  const strings = "<sst><si><t>Hartwell </t><r><t>Bakery_x000D_</t></r><rPh><t>phonetic</t></rPh></si></sst>";
  const cells = `<row><c t="s"><v>0</v></c><c s="1"><v>46082</v></c><c s="2"><v>4815.2</v></c><c s="2"><v>-12.5</v></c><c s="3"><v>2134</v></c><c s="4"><v>0.125</v></c>
    <c s="5"><v>46082</v></c><c s="6"><v>0.604166666</v></c><c><f>A1+A2</f><v>0.30000000000000004</v></c><c t="b"><v>1</v></c><c t="e"><v>#REF!</v></c><c><v>88213</v></c></row>`;
  const parts = { "xl/styles.xml": styles, "xl/sharedStrings.xml": strings };
  const result = await read(workbook({ "Loss runs": cells, Fleet: "<row><c t='str'><v>Transit van</v></c></row>" }, parts), EXCEL);
  const [first, second] = result.text.split(PAGE_BREAK);
  assert.equal(first, "Hartwell Bakery · 3/1/2026 · $4,815.20 · -$12.50 · 02134 · 12.50% · 3/1/2026 · 14:30 · 0.3 · TRUE · 88213 ·");
  assert.equal(second, "Transit van ·");
  assert.deepEqual(result.sheets, [{ name: "Loss runs", page: 1 }, { name: "Fleet", page: 2 }]);
  const mac = await read(workbook({ A: '<row><c s="1"><v>44620</v></c></row>' }, parts, '<workbookPr date1904="1"/>'), EXCEL);
  assert.equal(mac.text, "3/1/2026 ·");
});

test("text files are read in the encoding they were saved in", async () => {
  const say = "Café Müller";
  for (const bytes of [Buffer.from(say), Buffer.from(say, "latin1"), Buffer.from("﻿" + say), Buffer.from("﻿" + say, "utf16le")])
    assert.equal((await read(bytes, "text/csv")).text, say);
  const long = await read(Buffer.from("filler words here ".repeat(60_000) + "lastword"), "text/plain");
  assert.equal(long.state, "partial");
  assert.ok(long.text.length > TEXT_LIMITS.bytes * 0.9, "kept up to the limit");
  assert.doesNotMatch(long.text, /lastword/);
  assert.ok(long.text.split(PAGE_BREAK).every((part) => /^(filler|words|here)\b.*\b(filler|words|here)$/.test(part)), "never cut inside a word");
});

test("an email gives its people, message and attachment names", async () => {
  const mail = (type, body) =>
    ["Subject: =?utf-8?Q?Hail_claim_=E2=80=93_garage?=", "From: Juniper Vale <juniper@example.test>", "To: b@example.test", "Cc: c@example.test",
      'Content-Type: multipart/mixed; boundary="x"', "", "--x", `Content-Type: ${type}`, "", body, "--x",
      'Content-Type: application/pdf; name="loss-run.pdf"', 'Content-Disposition: attachment; filename="loss-run.pdf"', "", "secretbytes", "--x--", ""].join("\r\n");
  const plain = await read(mail("text/plain", "The roof was hit."), "message/rfc822");
  assert.equal(plain.text, "Hail claim – garage \"Juniper Vale\" <juniper@example.test> b@example.test c@example.test The roof was hit. Attachments: loss-run.pdf");
  const html = await read(mail("text/html", "<style>p{color:red}</style><p>The <b>roof</b> was hit.</p><img src='https://example.test/x.png'>"), "message/rfc822");
  assert.match(html.text, /The roof was hit\./);
  assert.doesNotMatch(html.text, /color|x\.png/);
});

test("damaged and hostile files end their reader, not the server", async () => {
  for (const bytes of [Buffer.from("PK"), Buffer.from("PK\x03\x04 nothing"), office({ "a.txt": "x" }), word("<w:p/>").subarray(0, 200)])
    for (const type of [WORD, EXCEL]) assert.equal((await read(bytes, type)).state, "failed");
  // Small files that unpack to 500 MB: of nothing, and of one endless attribute.
  const space = Buffer.alloc(100_000_000, " ");
  const footers = ["a", "b", "c", "d", "e"].map((name) => ["footer", `${name}.xml`]);
  const bomb = (start) =>
    word("<w:p><w:t>found first</w:t></w:p>", Object.fromEntries(footers.map(([, name]) => [`word/${name}`, Buffer.concat([Buffer.from(start), space])])), footers);
  for (const [bytes, state] of [[bomb("<w:ftr>"), "partial"], [bomb('<w:ftr x="'), "partial"]]) {
    assert.ok(bytes.length < 5_000_000);
    const before = process.memoryUsage().rss;
    let most = before;
    const watch = setInterval(() => (most = Math.max(most, process.memoryUsage().rss)), 20);
    const result = await readFileText(bytes, WORD, { lastTry: true });
    clearInterval(watch);
    assert.equal(result.state, state);
    assert.equal(result.text, "found first");
    assert.ok(most - before < 500_000_000, `used ${Math.round((most - before) / 1e6)} MB`);
  }
  // Entities that would expand without end are left as they are.
  const entities = `<!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b SYSTEM "file:///etc/hosts">]><w:document><w:t>ok &a; &b;</w:t></w:document>`;
  const kept = await read(office({ "_rels/.rels": links(["officeDocument", "w.xml"]), "w.xml": entities }), WORD);
  assert.equal(kept.text, "ok &a; &b;");
  assert.equal(await readFileText(Buffer.from("x"), "text/plain", { timeoutMs: 1 }), null, "worth another try");
});
