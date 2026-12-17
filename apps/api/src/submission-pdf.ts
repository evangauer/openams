import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import type { AmsSubmissionPreview } from "@openams/contracts";
import { AmsError } from "./repository.js";

const ink = rgb(0.09, 0.15, 0.19),
  muted = rgb(0.29, 0.36, 0.4),
  accent = rgb(0.02, 0.38, 0.36);
const line = rgb(0.82, 0.86, 0.86),
  tint = rgb(0.93, 0.96, 0.95);
const money = (cents: number) =>
  new Intl.NumberFormat("en-US", { currency: "USD", style: "currency" }).format(
    cents / 100,
  );

// Break oversized tokens in bounded chunks, including long form answers.
// Refuse unsupported glyphs rather than silently altering names or coverage.
function wrap(text: string, font: PDFFont, size: number, width: number) {
  const result: string[] = [];
  const measure = (s: string) => font.widthOfTextAtSize(s, size);
  try {
    for (const paragraph of text.normalize("NFC").split(/\r\n?|\n/)) {
      let current = "";
      for (const word of paragraph.trim().split(/\s+/)) {
        if (
          current &&
          (word.length > 150 || measure(current + " " + word) > width)
        ) {
          result.push(current);
          current = "";
        }
        if (word.length <= 150 && measure(word) <= width) {
          current += (current ? " " : "") + word;
          continue;
        }
        for (const char of word) {
          if (measure(current + char) > width) {
            result.push(current);
            current = "";
          }
          current += char;
        }
      }
      result.push(current);
    }
  } catch {
    throw new AmsError(
      422,
      "unsupported_text",
      "This PDF font cannot represent some characters. Review the spelling and symbols before preparing the document.",
    );
  }
  return result;
}

export async function renderSubmission(
  view: AmsSubmissionPreview,
  revision: number,
) {
  const pdf = await PDFDocument.create();
  const [regular, bold] = await Promise.all([
    pdf.embedFont(StandardFonts.Helvetica),
    pdf.embedFont(StandardFonts.HelveticaBold),
  ]);
  const title =
    view.type === "application" ? "Application summary" : "Quote comparison";
  pdf.setTitle(title);
  pdf.setAuthor(view.agency);
  let page: PDFPage;
  let y = 0;
  const left = 44,
    right = 568,
    floor = 88;
  function write(
    value: string,
    x: number,
    at: number,
    size = 11,
    font = regular,
    color = ink,
  ) {
    page.drawText(value, { x, y: at, size, font, color });
  }
  function alignRight(
    value: string,
    at: number,
    size: number,
    font = regular,
    color = ink,
  ) {
    write(
      value,
      right - font.widthOfTextAtSize(value, size),
      at,
      size,
      font,
      color,
    );
  }
  function rule(at: number) {
    page.drawLine({
      start: { x: left, y: at },
      end: { x: right, y: at },
      thickness: 0.7,
      color: line,
    });
  }
  function nextPage() {
    if (pdf.getPageCount() >= 36)
      throw new AmsError(
        413,
        "packet_pages",
        "Shorten this document to 36 pages or fewer.",
      );
    page = pdf.addPage([612, 792]);
    page.drawRectangle({ x: 0, y: 785, width: 612, height: 7, color: accent });
    write(title.toUpperCase(), left, 749, 10, bold, accent);
    alignRight(
      String(view.year) +
        "   /   " +
        (view.type === "application" ? "UNDERWRITING REVIEW" : "CLIENT REVIEW"),
      749,
      9,
      bold,
      muted,
    );
    rule(735);
    y = 705;
    rule(70);
    wrap(view.notice, regular, 9, right - left).forEach((text, i) =>
      write(text, left, 55 - 12 * i, 9, regular, muted),
    );
    write(`Revision ${revision}`, left, 22, 8, bold, muted);
    alignRight(`Page ${pdf.getPageCount()}`, 22, 8, bold, muted);
  }
  const room = (height: number) => {
    if (y - height < floor) nextPage();
  };
  function paragraph(value: string, size: number, font = regular, color = ink) {
    for (const row of wrap(value, font, size, right - left)) {
      room(size + 5);
      write(row, left, y, size, font, color);
      y -= size + 5;
    }
  }
  function heading(text: string) {
    room(65);
    y -= 8;
    write(text, left, y, 13, bold, accent);
    y -= 9;
    rule(y);
    y -= 18;
  }
  function field(label: string, value: string) {
    const labels = wrap(label, bold, 9.5, 147),
      values = wrap(value, regular, 10.5, 358);
    const length = Math.max(labels.length, values.length);
    room(Math.min(length, 4) * 15 + 5);
    for (let i = 0; i < length; i++) {
      room(15);
      if (labels[i]) write(labels[i], left, y, 9.5, bold, muted);
      if (values[i]) write(values[i], 210, y, 10.5);
      y -= 15;
    }
    y -= 6;
  }
  nextPage();
  paragraph(view.applicant, 22, bold);
  paragraph(view.line, 13, bold, accent);
  if (view.market) paragraph("Prepared for " + view.market, 11);
  y -= 6;
  paragraph(view.agency, 11, bold);
  if (view.contact) paragraph(view.contact, 10, regular, muted);
  y -= 10;
  for (const group of view.sections) {
    heading(group.heading);
    for (const item of group.fields) field(item.label, item.value);
  }
  if (view.attachments.length) {
    heading("Enclosed documents");
    view.attachments.forEach((item, i) => field(`File ${i + 1}`, item.name));
  }
  if (view.options.length) {
    room(116);
    if (view.currentPremiumCents !== null)
      field("Current premium", money(view.currentPremiumCents));
    view.options.forEach((option, index) => {
      const carrier = wrap(option.carrier, bold, 12, 298);
      const terms = wrap(option.terms, regular, 10.5, 496);
      const delta =
        view.currentPremiumCents === null
          ? null
          : option.premiumCents - view.currentPremiumCents;
      const height = 23 + Math.max(carrier.length, delta === null ? 1 : 2) * 16;
      room(height + Math.min(terms.length, 6) * 15 + 20);
      page.drawRectangle({
        x: left,
        y: y - height,
        width: right - left,
        height,
        color: tint,
      });
      y -= 19;
      alignRight(money(option.premiumCents) + "   ", y, 12, bold, ink);
      if (delta !== null)
        alignRight(
          (delta === 0
            ? "Same as current"
            : money(Math.abs(delta)) +
              (delta > 0 ? " above current" : " below current")) + "    ",
          y - 16,
          9,
          regular,
          muted,
        );
      write(String(index + 1).padStart(2, "0"), left + 12, y, 10, bold, accent);
      carrier.forEach((text, i) =>
        write(text, left + 39, y - i * 16, 12, bold),
      );
      y -= height - 2;
      for (const row of terms) {
        if (y - 14 < floor) {
          nextPage();
          write(`Option ${index + 1} continued`, left, y, 10, bold, accent);
          y -= 22;
        }
        write(row, left + 14, y, 10.5);
        y -= 15;
      }
      y -= 14;
    });
  }
  return Buffer.from(await pdf.save());
}
