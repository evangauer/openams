import { deflateSync } from "node:zlib";

/** A small PDF without a page that unpacks to this text and as many blanks. */
export function heavyPdf(text, blanks = 0) {
  const part = deflateSync(Buffer.concat([Buffer.from(`9 0 ${text}`), Buffer.alloc(blanks, " ")]));
  return Buffer.concat([
    Buffer.from(`%PDF-1.7
1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj
2 0 obj <</Type/Pages/Kids[]/Count 0>> endobj
4 0 obj <</Type/ObjStm/N 1/First 4/Filter/FlateDecode/Length ${part.length}>> stream\n`),
    part,
    Buffer.from("\nendstream endobj trailer <</Root 1 0 R/Size 10>>\n%%EOF\n"),
  ]);
}
/** One that needs more memory than a form may have: a list of millions of numbers. */
export const endlessPdf = () => heavyPdf(`[${"0 ".repeat(8_000_000)}]`);
