// Writes fictional downloads for the fictional sample layout in docs/examples. The
// positions are invented: this is not a carrier export or a standard.
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";

export const sampleLayout = JSON.parse(
  await readFile(new URL("../../../../docs/examples/Sample-download.layout.json", import.meta.url), "utf8"),
);
const compact = (date) => date.replaceAll("-", "");
const cents = (amount, width) => String(Math.abs(amount)).padStart(width, "0");

/** One transaction: `type` is the code the layout maps, such as REN, END or CAN. */
export function transaction({ type, number, date, reference, line = "CPROP", delta, end, premium, prior }) {
  const trailer = [
    "2TRG212".padEnd(30), type.padEnd(4), compact(date).padEnd(9), reference.padEnd(21), line.padEnd(6),
    delta === undefined ? "?".repeat(12) : cents(delta, 11) + (delta < 0 ? "-" : "+"),
  ].join("").padEnd(212);
  const policy = [
    "5BPI285   F100015BISB10001".padEnd(30), number.padEnd(25),
    end ? compact(end) + cents(premium, 11) + (prior ?? "").padEnd(25, prior ? " " : "?") : "",
  ].join("").padEnd(285, "?");
  return `${trailer}\r\n${policy}\r\n`;
}
export const download = (transactions) =>
  Buffer.from(
    "1MHG176".padEnd(30) + "EVGFX FICTIONAL EXERCISE ONLY".padEnd(146) + "\r\n" +
      transactions.map((item) => (typeof item === "string" ? item : transaction(item))).join("") +
      "3MTG060".padEnd(60) + "\r\n",
    "latin1",
  );
/** A fictional carrier document with these lines of text. No lines make it a scan. */
export async function carrierPdf(lines) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  lines.forEach((text, n) => page.drawText(text, { x: 40, y: 740 - n * 18, size: 11 }));
  return Buffer.from(await pdf.save());
}
