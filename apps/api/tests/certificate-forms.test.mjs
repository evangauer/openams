import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, PDFName, PDFSignature, PDFString, degrees } from "pdf-lib";
import {
  certificateOrder,
  certificateValues,
  fieldText,
  isCertificateSource,
  unprintedPolicies,
} from "@openams/contracts";
import { standardCertificate } from "../dist/certificate-form.js";
import { processCertificatePdf } from "../dist/certificate-renderer.js";
import { fileHash } from "../dist/files.js";
import { endlessPdf, heavyPdf } from "./support/heavy-pdf.mjs";
import { pages, printed } from "./support/printed.mjs";

const name = PDFName.of;
/** A small original form. Its fields are named the way form designers name them. */
async function blankForm(more) {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(new Date("2026-01-01T00:00:00Z"));
  pdf.setModificationDate(new Date("2026-01-01T00:00:00Z"));
  const page = pdf.addPage([612, 792]);
  page.drawText("FICTIONAL TEST FORM - NOT EVIDENCE OF INSURANCE", {
    x: 36,
    y: 750,
    size: 12,
  });
  const form = pdf.getForm();
  const text = (key, at, lines) => {
    const field = form.createTextField(key);
    if (lines) field.enableMultiline();
    field.addToPage(page, { height: 11, ...at, borderWidth: 0 });
    return field;
  };
  text("F[0].P1[0].Holder_FullName_A[0]", { x: 36, y: 700, width: 240 });
  text("F[0].P1[0].Holder_CityName_A[0]", { x: 36, y: 680, width: 100 });
  text("F[0].P1[0].Policy_LimitAmount_A[0]", { x: 300, y: 700, width: 60 });
  text("F[0].P1[0].Policy_LimitAmount_B[0]", { x: 300, y: 680, width: 60 });
  text("F[0].P1[0].Remarks_A[0]", { x: 36, y: 560, width: 400, height: 80 }, true);
  form
    .createCheckBox("F[0].P1[0].Policy_WaiverIndicator_A[0]")
    .addToPage(page, { x: 380, y: 700, width: 10, height: 10 });
  await more?.({ pdf, page, form, text });
  return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
}
const refused = (bytes, purpose, message, code = "invalid_template") =>
  assert.rejects(processCertificatePdf(bytes, undefined, purpose), (error) => {
    assert.equal(error.code, code);
    assert.match(error.message, message);
    return true;
  });

test("text prints at a readable size in the small boxes real forms have, and names what doesn't fit", async () => {
  const bytes = await blankForm();
  const { fields } = await processCertificatePdf(bytes);
  assert.deepEqual(
    fields.map(({ label, type }) => [label, type]),
    [
      ["Holder full name A", "text"],
      ["Holder city name A", "text"],
      ["Policy limit amount A", "text"],
      ["Policy limit amount B", "text"],
      ["Remarks A", "text"],
      ["Policy waiver indicator A", "checkbox"],
    ],
    "a field is called what a person would call it",
  );
  const key = "F[0].P1[0].Holder_CityName_A[0]";
  const size = async (text) => {
    const filled = await processCertificatePdf(bytes, { [key]: text });
    assert.equal((await printed(bytes, filled.bytes))[key], text);
    const [{ texts }] = await pages(filled.bytes);
    return texts.find(({ str }) => str === text).size;
  };
  const [short, long] = await Promise.all([
    size("Albany"),
    size("Example-upon-Sample Heights"),
  ]);
  assert.equal(short, 8);
  assert.ok(long < 8 && long >= 6, `a long name prints smaller (${long})`);
  await assert.rejects(
    processCertificatePdf(bytes, { [key]: "x".repeat(80) }),
    /Shorten Holder city name A; the text will not fit at a readable size/,
  );
  await assert.rejects(
    processCertificatePdf(bytes, { [key]: "Łódź" }),
    /Holder city name A has characters a PDF form can't print: Ł ź/,
  );
});

test("a long text is laid out, or refused by name, without keeping anyone waiting", async () => {
  const bytes = await blankForm(({ text }) => {
    text("Narrow", { x: 500, y: 400, width: 1.5, height: 80 }, true);
  });
  const remarks = "F[0].P1[0].Remarks_A[0]";
  const words = "Roof repair and facade inspection at the example tower. ".repeat(80);
  const fits = words.slice(0, 1000).trim();
  const { bytes: filled } = await processCertificatePdf(bytes, { [remarks]: fits });
  assert.equal((await printed(bytes, filled))[remarks].replaceAll("\n", " "), fits);
  // One that takes too long is refused too, in words that blame the form.
  for (const long of [words.slice(0, 4000), "x".repeat(4000), "a ".repeat(2000)])
    await assert.rejects(
      processCertificatePdf(bytes, { [remarks]: long }),
      /Shorten Remarks A; the text will not fit at a readable size/,
    );
  await assert.rejects(processCertificatePdf(bytes, { Narrow: "Roof repair" }), /Shorten Narrow/);
});

test("hidden characters that come along with pasted text don't stop it from printing", async () => {
  const bytes = await blankForm();
  const [name, remarks] = ["F[0].P1[0].Holder_FullName_A[0]", "F[0].P1[0].Remarks_A[0]"];
  // An address book's marks around a phone number, and what word processors break lines with.
  const pasted = {
    [name]: "\u202d(555) 010-0199\u202c\u2028Suite\u00ad 4\u0007",
    [remarks]: "First line\u000bSecond\u200e line\u2028Third",
  };
  for (const purpose of ["certificate", "application"]) {
    const { bytes: filled } = await processCertificatePdf(bytes, pasted, purpose);
    const seen = await printed(bytes, filled);
    assert.equal(seen[name], "(555) 010-0199 Suite 4", purpose);
    assert.equal(seen[remarks], "First line\nSecond line\nThird", purpose);
  }
});

test("an uploaded form is kept exactly as it is, or without the parts a certificate never needs", async () => {
  const clean = await blankForm();
  const kept = await processCertificatePdf(clean, undefined, "upload");
  assert.equal(kept.bytes, undefined, "a form that passes is not rewritten");
  assert.equal(kept.fields.length, 6);

  const busy = await blankForm(async ({ pdf, page, form, text }) => {
    const { context, catalog } = pdf;
    const script = () =>
      context.obj({ S: "JavaScript", JS: PDFString.of("app.alert('x')") });
    // Everything commercial form designers add around the fields.
    form.acroForm.dict.set(
      name("XFA"),
      context.register(context.stream("<xdp>FICTIONAL-XFA</xdp>")),
    );
    form.acroForm.dict.set(name("SigFlags"), context.obj(3));
    catalog.set(name("OpenAction"), context.register(script()));
    catalog.set(name("Perms"), context.obj({ UR3: { Type: "Sig" } }));
    pdf.addJavaScript("calculate", "app.alert('FICTIONAL-DOC-SCRIPT')");
    await pdf.attach(Buffer.from("FICTIONAL-ATTACHMENT"), "extra.txt");
    form
      .createButton("F[0].P1[0].Clear[0]")
      .addToPage("Clear form", page, { x: 36, y: 40, width: 80, height: 18 });
    form
      .getButton("F[0].P1[0].Clear[0]")
      .acroField.dict.set(name("A"), script());
    const signature = context.obj({
      FT: "Sig",
      T: PDFString.of("F[0].P1[0].Signature_A[0]"),
      Type: "Annot",
      Subtype: "Widget",
      Rect: [300, 40, 500, 60],
      P: page.ref,
    });
    const signatureRef = context.register(signature);
    form.acroForm.addField(signatureRef);
    page.node.addAnnot(signatureRef);
    page.node.addAnnot(
      context.register(
        context.obj({
          Type: "Annot",
          Subtype: "Link",
          Rect: [36, 740, 200, 760],
          A: { S: "URI", URI: PDFString.of("https://example.test/form") },
        }),
      ),
    );
    const comb = text("F[0].P1[0].Policy_Number_A[0]", {
      x: 36,
      y: 520,
      width: 200,
    });
    comb.setMaxLength(12);
    comb.enableCombing();
    text("F[0].P1[0].Rich_A[0]", { x: 36, y: 500, width: 200 })
      .enableRichFormatting();
    const first = form.getTextField("F[0].P1[0].Holder_FullName_A[0]");
    first.acroField.dict.set(name("AA"), context.obj({ K: script() }));
  });
  await refused(busy, "certificate", /scripts, external actions|XFA/);
  const cleaned = await processCertificatePdf(busy, undefined, "upload");
  assert.deepEqual(
    cleaned.fields.map(({ pdfKey }) => pdfKey),
    [
      ...kept.fields.map(({ pdfKey }) => pdfKey),
      "F[0].P1[0].Policy_Number_A[0]",
      "F[0].P1[0].Rich_A[0]",
    ],
    "the button and the signature box are gone, and nothing else is",
  );
  const bytes = Buffer.from(cleaned.bytes);
  const reopened = await PDFDocument.load(bytes);
  assert.ok(
    !reopened
      .getForm()
      .getFields()
      .some((field) => field instanceof PDFSignature),
  );
  assert.equal(reopened.getPages()[0].node.Annots().size(), 8);
  const everything = reopened.context
    .enumerateIndirectObjects()
    .map(([, object]) => {
      const inside = object.getContentsString?.() ?? "";
      return `${object}${inside}`;
    })
    .join("\n");
  for (const left of [
    "JavaScript",
    "FICTIONAL-XFA",
    "FICTIONAL-DOC-SCRIPT",
    "FICTIONAL-ATTACHMENT",
    "example.test",
    "extra.txt",
    "/EmbeddedFile",
    "/XFA",
    "/Perms",
    "/OpenAction",
    "/AA",
    "/Sig",
  ])
    assert.ok(!everything.includes(left), `${left} is not in the kept copy`);
  // The copy fills like any other form, combed and rich boxes as plain text.
  const filled = await processCertificatePdf(bytes, {
    "F[0].P1[0].Policy_Number_A[0]": "DEMO-GL-1042",
    "F[0].P1[0].Rich_A[0]": "Plain words",
    "F[0].P1[0].Policy_WaiverIndicator_A[0]": true,
  });
  const page = await printed(bytes, filled.bytes);
  assert.equal(page["F[0].P1[0].Policy_Number_A[0]"], "DEMO-GL-1042");
  assert.equal(page["F[0].P1[0].Rich_A[0]"], "Plain words");
  assert.equal(page["F[0].P1[0].Policy_WaiverIndicator_A[0]"], true);
  // Applications keep the strict rules: only a certificate form is cleaned.
  await refused(busy, "application", /scripts, external actions|XFA/);
});

test("cleaning a form keeps everything it prints", async () => {
  const link = ({ pdf, page }) =>
    page.node.addAnnot(
      pdf.context.register(
        pdf.context.obj({
          Subtype: "Link",
          Rect: [36, 740, 200, 760],
          A: { S: "URI", URI: PDFString.of("https://example.test/form") },
        }),
      ),
    );
  /** The form's tick is called "A" in the PDF, and wording was typed on with a PDF editor. */
  const busy = (extra) =>
    blankForm((parts) => {
      const { pdf, page, form } = parts;
      const [box] = form.getCheckBox("F[0].P1[0].Policy_WaiverIndicator_A[0]").acroField.getWidgets();
      for (const state of ["N", "D"]) {
        const looks = box.dict.lookup(name("AP")).lookup(name(state));
        looks.set(name("A"), looks.get(name("Yes")));
        looks.delete(name("Yes"));
      }
      const note = pdf.context.register(
        pdf.context.obj({
          Subtype: "FreeText",
          Rect: [36, 60, 400, 80],
          Contents: PDFString.of("FICTIONAL TYPED WORDING"),
          DA: PDFString.of("/Helv 10 Tf 0 g"),
        }),
      );
      page.node.addAnnot(note);
      extra?.(parts);
    });
  const look = async (bytes) => {
    const page = (await PDFDocument.load(bytes)).getPages()[0];
    const kinds = page.node
      .Annots()
      .asArray()
      .map((ref) => page.doc.context.lookup(ref).lookup(name("Subtype")).decodeText());
    return { typed: kinds.includes("FreeText"), links: kinds.includes("Link") };
  };
  const plain = await busy();
  assert.equal(
    (await processCertificatePdf(plain, undefined, "upload")).bytes,
    undefined,
    "none of it is a reason to change the form",
  );
  const cleaned = Buffer.from((await processCertificatePdf(await busy(link), undefined, "upload")).bytes);
  assert.deepEqual(await look(cleaned), { typed: true, links: false });
  const waiver = "F[0].P1[0].Policy_WaiverIndicator_A[0]";
  const ticked = await processCertificatePdf(cleaned, { [waiver]: true });
  assert.equal((await printed(cleaned, ticked.bytes))[waiver], true, "the tick still has its look");
  assert.deepEqual(await look(ticked.bytes), { typed: true, links: false });

  // Two ways a script or a file can hide from a check of the usual places.
  for (const hide of [
    ({ context }) => ({ Type: "3D", OnInstantiate: context.register(context.stream("FICTIONAL-HIDDEN")) }),
    ({ context }) => ({ Kept: context.register(context.stream("FICTIONAL-HIDDEN", { Type: "EmbeddedFile" })) }),
  ]) {
    const hiding = await blankForm(({ pdf }) =>
      pdf.catalog.set(name("Custom"), pdf.context.obj(hide(pdf))),
    );
    await refused(hiding, "certificate", /scripts, external actions/);
    const { bytes } = await processCertificatePdf(hiding, undefined, "upload");
    const left = (await PDFDocument.load(bytes)).context
      .enumerateIndirectObjects()
      .map(([, object]) => object.getContentsString?.() ?? "");
    assert.ok(!left.some((content) => content.includes("FICTIONAL-HIDDEN")));
  }
});

test("a form that can't be used says why in words a person can act on", async () => {
  const locked = await PDFDocument.load(await blankForm());
  locked.context.trailerInfo.Encrypt = locked.context.register(
    locked.context.obj({ Filter: "Standard", V: 1, R: 2 }),
  );
  const dynamic = await PDFDocument.create();
  dynamic.addPage();
  dynamic
    .getForm()
    .acroForm.dict.set(
      name("XFA"),
      dynamic.context.register(dynamic.context.stream("<xdp/>")),
    );
  const flat = await PDFDocument.create();
  flat.addPage();
  await Promise.all([
    refused(Buffer.from(await locked.save()), "upload", /locked against changes/),
    refused(Buffer.from(await dynamic.save()), "upload", /Only Adobe software/),
    refused(Buffer.from(await flat.save()), "upload", /1 to 300 text or checkbox/),
    refused(Buffer.from("not a PDF"), "upload", /can't be read as a PDF/),
  ]);
});

test("a small file that unpacks to a great deal stops only itself", async () => {
  const megabyte = 1024 * 1024;
  await Promise.all([
    refused(heavyPdf("[0 0]", megabyte), "certificate", /1 to 300 text or checkbox/),
    refused(heavyPdf("[0 0]", 40 * megabyte), "certificate", /can't be read as a PDF/),
    // In a thread of the server's own, this one would stop the server.
    refused(endlessPdf(), "certificate", /within the renderer limits/, "renderer_stopped"),
  ]);
});

test("layout notes in an accessible PDF are not mistaken for actions", async () => {
  const tagged = await blankForm(({ pdf }) => {
    const { context, catalog } = pdf;
    const note = context.register(
      context.obj({ O: "Layout", Placement: "Block" }),
    );
    catalog.set(
      name("StructTreeRoot"),
      context.register(
        context.obj({
          Type: "StructTreeRoot",
          K: [
            { Type: "StructElem", A: note },
            { Type: "StructElem", A: [note, 0] },
          ],
        }),
      ),
    );
  });
  assert.equal(
    (await processCertificatePdf(tagged, undefined, "upload")).bytes,
    undefined,
  );
  const disguised = await blankForm(({ pdf }) => {
    const { context, catalog } = pdf;
    catalog.set(
      name("StructTreeRoot"),
      context.register(
        context.obj({ A: { O: "Layout", S: "Launch", F: PDFString.of("x") } }),
      ),
    );
  });
  await refused(disguised, "certificate", /scripts, external actions/);
});

test("a finished PDF is a plain page that says the same in every viewer", async () => {
  const [kept, insured, secret] = ["TYPED BY THE AGENCY", "Harbor & Pine Construction", "NOT FOR THE HOLDER"];
  const bytes = await blankForm(({ pdf, page, form, text }) => {
    const { context, catalog } = pdf;
    // The insured's name a second time, a box on its side, and one nobody is meant to see.
    form
      .getTextField("F[0].P1[0].Holder_FullName_A[0]")
      .addToPage(page, { x: 300, y: 640, width: 200, height: 16 });
    text("Sideways", { x: 560, y: 400, width: 160, rotate: degrees(90) });
    text("Hidden", { x: 36, y: 480, width: 200 }).acroField.getWidgets()[0].setFlags(2);
    // Ticks as other programs draw them: on a sheet of another size, turned, or with a
    // font only the form knows, and none for a box that is left empty.
    const tick = (key, x, look, dict) => {
      const box = form.createCheckBox(key);
      box.addToPage(page, { x, y: 440, width: 14, height: 14 });
      const [{ dict: widget }] = box.acroField.getWidgets();
      const looks = widget.lookup(name("AP")).lookup(name("N"));
      looks.set(name("Yes"), context.register(context.stream(look, dict)));
      looks.delete(name("Off"));
    };
    const cross = "0 0 m 9 9 l S";
    tick("Scaled", 36, cross, { Subtype: "Form", BBox: [-50, -50, 50, 50] });
    tick("Turned", 56, cross, { Subtype: "Form", BBox: [0, 0, 14, 28], Matrix: [0, 1, -1, 0, 0, 0] });
    tick("Borrowed", 76, "BT /ZaDb 14 Tf (4) Tj ET", { BBox: [0, 0, 14, 14] });
    tick("Empty", 96, cross, { Subtype: "Form", BBox: [0, 0, 14, 14] });
    const font = context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "ZapfDingbats" });
    form.acroForm.dict.set(name("DR"), context.obj({ Font: { ZaDb: context.register(font) } }));
    page.node.addAnnot(
      context.register(
        context.obj({ Subtype: "FreeText", Rect: [36, 60, 400, 80], Contents: PDFString.of(kept) }),
      ),
    );
    // The page's own drawing ends with its origin and scale changed.
    page.node.normalize();
    page.node.Contents().push(context.register(context.stream("2 0 0 2 100 100 cm")));
    // An accessible form's outline, and the rights its maker signed for.
    catalog.set(name("StructTreeRoot"), context.register(context.obj({ Type: "StructTreeRoot" })));
    catalog.set(name("MarkInfo"), context.obj({ Marked: true }));
    catalog.set(name("Perms"), context.obj({ UR3: context.register(context.obj({ Name: "Rights" })) }));
  });
  const wanted = {
    "F[0].P1[0].Holder_FullName_A[0]": insured,
    "F[0].P1[0].Holder_CityName_A[0]": "",
    "F[0].P1[0].Policy_LimitAmount_A[0]": "1,000,000",
    "F[0].P1[0].Policy_LimitAmount_B[0]": "",
    "F[0].P1[0].Remarks_A[0]": "First line\nSecond line",
    "F[0].P1[0].Policy_WaiverIndicator_A[0]": false,
    Sideways: "Reads up the page",
    Hidden: secret,
    Scaled: true,
    Turned: true,
    Borrowed: true,
    Empty: false,
  };
  const finished = (await processCertificatePdf(bytes, wanted)).bytes;
  assert.deepEqual(await printed(bytes, finished), { ...wanted, Hidden: "" });

  const { catalog, context } = await PDFDocument.load(finished);
  for (const key of ["AcroForm", "StructTreeRoot", "MarkInfo", "Perms"])
    assert.ok(!catalog.has(name(key)), `${key} is gone`);
  const objects = context.enumerateIndirectObjects().map(([, object]) => object);
  const all = objects.map((object) => `${object} ${object.getContentsString?.() ?? ""}`).join("\n");
  assert.match(all, new RegExp(kept), "what the agency typed onto its form stays");
  assert.doesNotMatch(all, /Widget/);
  // The font only the form knew is still there for the tick that needs it.
  const borrowed = objects.find((object) => object.getContentsString?.().includes("/ZaDb"));
  assert.ok(borrowed.dict.lookup(name("Resources")).lookup(name("Font")).lookup(name("ZaDb")));
  const [{ drawings }] = await pages(finished);
  assert.ok(!drawings.some(({ y }) => Math.abs(y - 480) < 2), "a hidden box prints nothing");
});

test("a ticked box prints a tick, whether or not its form has one to print", async () => {
  const bytes = await blankForm(({ pdf, page, form }) => {
    const { context } = pdf;
    const box = (key, x, change, more = []) => {
      const field = form.createCheckBox(key);
      for (const at of [x, ...more]) field.addToPage(page, { x: at, y: 440, width: 14, height: 14 });
      for (const [index, { dict }] of field.acroField.getWidgets().entries())
        change?.(dict, dict.lookup(name("AP")).lookup(name("N")), index);
    };
    box("Own", 36);
    box("No look", 56, (dict) => dict.delete(name("AP")));
    box("Only empty", 76, (_, looks) => looks.delete(name("Yes")));
    box("One look", 96, (dict, looks) =>
      dict.lookup(name("AP")).set(name("N"), context.register(looks.lookup(name("Off")))));
    // Printed twice, and only the second place has a tick, under a name of its own.
    box("Two places", 116, (dict, looks, index) => {
      if (!index) return dict.delete(name("AP"));
      looks.set(name("1"), looks.get(name("Yes")));
      looks.delete(name("Yes"));
    }, [136]);
  });
  const { fields } = await processCertificatePdf(bytes);
  const boxes = fields.filter(({ type }) => type === "checkbox").map(({ pdfKey }) => pdfKey);
  assert.equal(boxes.length, 6);
  for (const ticked of [true, false]) {
    const answers = Object.fromEntries(boxes.map((key) => [key, ticked]));
    const seen = await printed(bytes, (await processCertificatePdf(bytes, answers)).bytes);
    for (const key of boxes) assert.equal(seen[key], ticked, `${key}, ${ticked}`);
  }
});

test("a page's own drawing neither moves what is printed on it nor changes", async () => {
  const title = "BT /F1 18 Tf 72 1300 Td (OWN TITLE) Tj ET";
  const half = "0.5 0 0 0.5 0 0 cm";
  const drawings = {
    "closes everything": [[`q ${half} ${title} Q`], 4],
    "leaves a state open": [[`${half} q ${title}`], 5],
    "leaves two open, one of them scaled": [[`q ${half} q ${title}`], 5],
    "goes back once too often on the way": [[`${half} q Q Q ${title}`], 4],
    "goes back once too often at the end": [[`q ${half} ${title} Q Q`], 4],
    "is in two parts": [[`${half} q`, `${title} Q Q q`], 5],
    "has the same letters in its text": [
      [
        `q ${half} BT /F1 1 Tf 0 0 Td (q \\( q \\\\ (q) q) Tj <71> Tj ET % q q
         /q <</q 1 /Q(> q q)>> BDC EMC BI /W 4 /H 1 /BPC 8 /CS /G ID q (q EI ${title} Q`,
      ],
      4,
    ],
  };
  const wanted = { "F[0].P1[0].Holder_FullName_A[0]": "Harbor & Pine Construction" };
  for (const [what, [parts, streams]] of Object.entries(drawings)) {
    const bytes = await blankForm(({ pdf: { context }, page }) => {
      const font = context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" });
      page.node.setFontDictionary(name("F1"), context.register(font));
      const list = parts.map((part) => context.register(context.flateStream(part)));
      page.node.set(name("Contents"), list.length > 1 ? context.obj(list) : list[0]);
    });
    const finished = (await processCertificatePdf(bytes, wanted)).bytes;
    const [key, value] = Object.entries(wanted)[0];
    assert.equal((await printed(bytes, finished))[key], value, what);
    const [{ texts, streams: count }] = await pages(finished);
    const own = texts.find(({ str }) => str === "OWN TITLE");
    assert.deepEqual([own.x, own.y, own.size], [36, 650, 9], what);
    assert.equal(count, streams, `${what}: nothing is added without need`);
  }
});

test("fields and pages that share something in the file still print only their own", async () => {
  const bytes = await blankForm(({ pdf, page, form, text }) => {
    const { context } = pdf;
    // Some programs save what is the same once: an empty look, or a whole page's drawing.
    const looks = ["First", "Second"].map((key, index) => {
      const [{ dict }] = text(key, { x: 36, y: 480 - index * 20, width: 200 }).acroField.getWidgets();
      return dict;
    });
    const shared = context.register(looks[0].lookup(name("AP")));
    for (const dict of looks) dict.set(name("AP"), shared);
    const [{ dict: backwards }] = text("Backwards", {
      x: 560, y: 400, width: 160, rotate: degrees(270),
    }).acroField.getWidgets();
    backwards.lookup(name("MK")).set(name("R"), context.obj(-90));
    const layer = context.register(context.obj({ Type: "OCG", Name: PDFString.of("Draft") }));
    pdf.catalog.set(name("OCProperties"), context.obj({ OCGs: [layer], D: { OFF: [layer] } }));
    const [{ dict: layered }] = text("Layered", { x: 36, y: 420, width: 200 }).acroField.getWidgets();
    layered.set(name("OC"), layer);
    const [alike, onLayer] = ["Alike", "Alike, on a layer"].map((key, index) => {
      const box = form.createCheckBox(key);
      box.addToPage(page, { x: 36 + index * 20, y: 380, width: 14, height: 14, borderWidth: 0 });
      return box.acroField.getWidgets()[0].dict;
    });
    onLayer.set(name("AP"), alike.get(name("AP")));
    onLayer.set(name("OC"), layer);
    const second = pdf.addPage([612, 792]);
    form.createTextField("Next page").addToPage(second, { x: 36, y: 700, width: 200, height: 11, borderWidth: 0 });
    const list = context.register(page.node.Contents());
    for (const { node } of [page, second]) node.set(name("Contents"), list);
  });
  const wanted = {
    First: "GL-111",
    Second: "AUTO-222",
    Backwards: "Reads down the page",
    Layered: "ON A LAYER",
    "Next page": "WC-333",
  };
  const finished = (await processCertificatePdf(bytes, wanted)).bytes;
  const seen = await printed(bytes, finished);
  for (const [key, value] of Object.entries(wanted)) assert.equal(seen[key], value, key);
  const [first, second] = await pages(finished);
  assert.ok(!first.texts.some(({ str }) => str.includes("WC-333")));
  assert.ok(!second.texts.some(({ str }) => str.includes("GL-111")));
  assert.deepEqual(
    first.drawings.filter(({ layered }) => layered).map(({ x, y }) => [x, y]),
    [
      [36, 420],
      [56, 380],
    ],
    "what was on a layer stays on it, alone",
  );
});

test("the numbered copy prints each field's place in the list", async () => {
  const bytes = await blankForm(({ text }) => {
    for (let index = 7; index <= 11; index++)
      text(`Extra ${index}`, { x: 36, y: 520 - index * 14, width: 30 });
    // One character is no room for a two-digit number, and a sliver no room for any.
    text("One letter", { x: 90, y: 400, width: 30 }).setMaxLength(1);
    text("Sliver", { x: 130, y: 400, width: 3 });
  });
  const { fields } = await processCertificatePdf(bytes);
  const numbered = await printed(
    bytes,
    (await processCertificatePdf(bytes, undefined, "numbered")).bytes,
  );
  assert.deepEqual(
    fields.map(({ pdfKey }) => numbered[pdfKey]),
    ["1", "2", "3", "4", "5", false, "7", "8", "9", "10", "11", "", ""],
  );
});

test("the form OpenAMS draws is one exact file that fills itself in for six policies", async () => {
  const [form, again] = await Promise.all([
    standardCertificate(),
    standardCertificate(),
  ]);
  assert.equal(fileHash(form.bytes), fileHash(again.bytes));
  assert.equal(form.fields.length, form.mapping.length);
  assert.ok(form.mapping.every(isCertificateSource));
  assert.deepEqual(
    form.fields.map(({ pdfKey }) => pdfKey),
    (await processCertificatePdf(form.bytes)).fields.map(({ pdfKey }) => pdfKey),
    "its list is in the order the numbered copy counts",
  );
  // Ticks and the signature are a person's.
  for (const [index, { type, pdfKey }] of form.fields.entries())
    if (type === "checkbox" || pdfKey === "Authorized representative")
      assert.equal(form.mapping[index], "manual", pdfKey);

  const address = {
    line1: "1200 Example Commerce Boulevard",
    line2: "Suite 400",
    city: "Sample-on-Hudson",
    state: "NY",
    postalCode: "10999",
    country: "US",
  };
  const policy = (index, line, coverages) => ({
    number: `DEMO-2026-${index}-0001234567`,
    line,
    carrier: "Evergreen Example Mutual Insurance Company",
    writingCarrier: "",
    effectiveDate: "2026-12-01",
    expirationDate: "2027-12-01",
    coverages: coverages.map(([name, limit]) => ({
      name,
      limit,
      deductible: "",
      notes: "",
    })),
    exposureIds: [],
    interests: [],
  });
  const policies = certificateOrder([
    policy(6, "Cyber liability", [["Aggregate", "$1,000,000"]]),
    policy(3, "Umbrella", [
      ["Each occurrence", "$5,000,000"],
      ["Aggregate", "$5,000,000"],
      ["Retention", "$10,000"],
    ]),
    policy(1, "General liability", [
      ["Each occurrence", "$1,000,000"],
      ["Damage to rented premises", "$100,000"],
      ["Medical expense", "$5,000"],
      ["Personal and advertising injury", "$1,000,000"],
      ["General aggregate", "$2,000,000"],
      ["Products and completed operations aggregate", "$2,000,000"],
    ]),
    policy(5, "Commercial property", [["Building", "$4,000,000"]]),
    policy(2, "Commercial auto", [["Combined single limit", "$1,000,000"]]),
    policy(4, "Workers compensation", [
      ["Each accident", "$1,000,000"],
      ["Disease, each employee", "$1,000,000"],
      ["Disease, policy limit", "$1,000,000"],
    ]),
  ]);
  assert.equal(policies[0].line, "General liability", "liability comes first");
  const { values: facts, places } = certificateValues({
    certificate: {
      holderName: "Example Property Management Company LLC",
      holderAddress: address,
      holderEmail: "proof@example.test",
      description:
        "Example Tower, 88 Sample Avenue. Annual facade inspection and repair.\nHolder is listed for information.",
    },
    policies,
    account: { name: "Example Contractors", legalName: "", address },
    workspace: {
      name: "Harbor Example Agency",
      phone: "555-0100",
      email: "service@example.test",
      address,
    },
    agency: "Harbor Example Agency",
    items: [],
    date: "2026-12-29",
  });
  assert.deepEqual(unprintedPolicies(form.mapping, places), []);
  const fields = Object.fromEntries(
    form.fields.map(({ pdfKey, type, multiline }, index) => [
      pdfKey,
      type === "checkbox"
        ? false
        : fieldText(facts[form.mapping[index]] ?? "", multiline),
    ]),
  );
  const page = await printed(form.bytes, (await processCertificatePdf(form.bytes, fields)).bytes);
  assert.match(page.Agency, /^Harbor Example Agency\n1200 Example Commerce/);
  assert.match(page["Certificate holder"], /LLC\n1200 Example.*\nSuite 400\n/);
  assert.equal(page["Policy 1 type"], "General liability");
  assert.match(page["Policy 1 limits"], /Medical expense: \$5,000/);
  assert.equal(page["Policy 6 number"], "DEMO-2026-6-0001234567");
  assert.equal(page["Policy 6 effective"], "12/01/2026");

  // Records are rarely as short as a form's boxes, or typed as plainly.
  const tight = await printed(
    form.bytes,
    (
      await processCertificatePdf(form.bytes, {
        "Policy 1 number": "ABCD-1234567890-1234567890-01",
        "Policy 2 number": "ABCDEFGHIJ1234567890KLMNOPQRST",
        "Policy 1 limits": [
          "Each occurrence: $1,000,000",
          "Damage to rented premises: $100,000",
          "Medical expense: $5,000",
          "Personal and advertising injury: $1,000,000",
          "General aggregate: $2,000,000",
          "Products and completed operations aggregate: $2,000,000",
          "Employee benefits liability: $1,000,000, deductible $1,000",
          "Hired and non-owned auto: $1,000,000",
          "Liquor liability: $1,000,000",
        ].join("\n"),
        // Pasted: an accent in two parts, a tab, a hidden character, unusual hyphens.
        "Certificate holder": "Jose\u0301 Example\n12\u20111 Sample\u200b Street",
        Description: "Job:\tRoof repair, lot\u00a012",
      })
    ).bytes,
  );
  assert.equal(tight["Policy 1 number"], "ABCD-1234567890-\n1234567890-01");
  assert.equal(tight["Policy 2 number"].replace("\n", ""), "ABCDEFGHIJ1234567890KLMNOPQRST");
  const limits = tight["Policy 1 limits"].replaceAll("\n", " ");
  assert.match(limits, /^Each occurrence: \$1,000,000; Damage to rented premises/);
  assert.match(limits, /; Liquor liability: \$1,000,000$/);
  assert.equal(tight["Certificate holder"], "José Example\n12-1 Sample Street");
  assert.equal(tight.Description, "Job: Roof repair, lot 12");

  // A seventh has nowhere to print, and the person is told which one.
  const seven = certificateValues({
    certificate: { holderName: "x", holderAddress: address, holderEmail: "", description: "" },
    policies: [...policies, policy(7, "Inland marine", [])],
    account: { name: "Example Contractors", legalName: "", address },
    agency: "Harbor Example Agency",
    items: [],
    date: "2026-12-29",
  });
  assert.deepEqual(
    unprintedPolicies(form.mapping, seven.places).map(({ line }) => line),
    ["Inland marine"],
  );
});
