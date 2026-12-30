// Reads a finished PDF as a person does: by what is printed in which box. It has no
// fields of its own, so its blank form says where each one was.
import assert from "node:assert/strict";
import { PDFCheckBox, PDFDict, PDFDocument, PDFName, decodePDFRawStream } from "pdf-lib";
import { getDocumentProxy } from "unpdf";

const name = PDFName.of;
const contents = (stream) =>
  Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
const numbers = (stream, key) =>
  stream.dict
    .lookup(name(key))
    ?.asArray()
    .map((number) => number.asNumber());

/** The part of the page a drawing covers: its own box, turned its own way, then placed. */
function landing(stream, placed) {
  const [left, bottom, right, top] = numbers(stream, "BBox");
  const own = numbers(stream, "Matrix") ?? [1, 0, 0, 1, 0, 0];
  const move = ([a, b, c, d, e, f], [x, y]) => [a * x + c * y + e, b * x + d * y + f];
  const corners = [
    [left, bottom],
    [right, bottom],
    [left, top],
    [right, top],
  ].map((corner) => move(placed, move(own, corner)));
  const [xs, ys] = [0, 1].map((axis) => corners.map((corner) => corner[axis]));
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
/** Each page's text, and the drawings on it, with their places. */
export async function pages(bytes) {
  const pdf = await PDFDocument.load(bytes);
  assert.ok(!pdf.catalog.has(name("AcroForm")), "no form is left to fill in");
  const text = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  return Promise.all(
    pdf.getPages().map(async ({ node }, index) => {
      const { items } = await (await text.getPage(index + 1)).getTextContent();
      const looks = node.Resources()?.lookup(name("XObject"));
      const drawn = (node.Contents()?.asArray() ?? [])
        .map((ref) => contents(node.context.lookup(ref)))
        .join("\n");
      return {
        streams: node.Contents()?.size(),
        texts: items
          .filter(({ str }) => str?.trim())
          .map(({ str, transform: [, , , size, x, y] }) => ({ str, x, y, size })),
        drawings: [...drawn.matchAll(/((?:[-\d.]+ ){6})cm\s+\/(\S+) Do/g)].map(
          ([, placed, key]) => {
            const stream = looks.lookup(name(key));
            return {
              ...landing(stream, placed.trim().split(" ").map(Number)),
              look: contents(stream),
              layered: stream.dict.has(name("OC")),
            };
          },
        ),
      };
    }),
  );
}

const near = (a, b) =>
  ["x", "y", "width", "height"].every((key) => Math.abs(a[key] - b[key]) < 0.01);
const within = (item, { x, y, width, height }) =>
  item.x >= x && item.x <= x + width && item.y >= y && item.y <= y + height;
/**
 * What each field of the blank form has in its place on the finished PDF: its text, line by
 * line, or whether its box is ticked.
 */
export async function printed(blank, finished) {
  const form = await PDFDocument.load(blank);
  const found = await pages(finished);
  const pageOf = new Map(
    form.getPages().flatMap(({ node }, index) =>
      (node.Annots()?.asArray() ?? []).map((ref) => [form.context.lookup(ref), index]),
    ),
  );
  const read = (field, widget) => {
    const { texts, drawings } = found[pageOf.get(widget.dict)];
    const place = widget.getRectangle();
    if (field instanceof PDFCheckBox) {
      const looks = widget.dict.lookup(name("AP"))?.lookup(name("N"));
      const drawing = drawings.find((drawing) => near(drawing, place));
      // A box without a tick of its own gets pdf-lib's: two strokes from one end.
      if (!(looks instanceof PDFDict) || !widget.getOnValue())
        return / m\n\S+ \S+ l\n\S+ \S+ l\nS/.test(drawing?.look);
      const empty = looks.lookup(name("Off"));
      return Boolean(drawing) && drawing.look !== (empty && contents(empty));
    }
    const lines = new Map();
    for (const item of texts.filter((item) => within(item, place)))
      lines.set(item.y, (lines.get(item.y) ?? "") + item.str);
    return [...lines]
      .sort(([a], [b]) => b - a)
      .map(([, line]) => line)
      .join("\n");
  };
  return Object.fromEntries(
    form
      .getForm()
      .getFields()
      .map((field) => {
        const [first, ...others] = field.acroField
          .getWidgets()
          .map((widget) => read(field, widget));
        for (const other of others)
          assert.equal(other, first, `${field.getName()} says the same in every place`);
        return [field.getName(), first];
      }),
  );
}
