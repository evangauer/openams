/**
 * An auto insurance identification card, drawn from the agency's own policy record:
 * one card per listed vehicle, two to a row on a letter page. The agency decides which
 * policies offer cards; nothing here is sourced from or sent to a carrier.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";

export interface IdCardInput {
  agency: { name: string; phone: string };
  carrier: string;
  naic: string;
  policyNumber: string;
  /** Calendar dates, YYYY-MM-DD. */
  effectiveDate: string;
  expirationDate: string;
  insured: { name: string; address: string[] };
  vehicles: { description: string; vin: string }[];
  /** The agency's calendar date when the card was produced. */
  producedDate: string;
}

const INK = rgb(0.09, 0.09, 0.11);
const MUTED = rgb(0.36, 0.38, 0.44);
const RULE = rgb(0.72, 0.73, 0.76);
const us = (date: string) =>
  `${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(0, 4)}`;

/** Standard PDF fonts cover Latin text only; anything else would fail to draw. */
const plain = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7e]/g, "")
    .trim();
/** A value too long to print in full on a card, even at the smallest size. */
export class IdCardTooLong extends Error {}
/**
 * The text and size to draw: smaller before shorter. What identifies the policy, the
 * vehicle or the insured is never cut; the card is refused instead.
 */
function fit(
  text: string,
  font: PDFFont,
  size: number,
  width: number,
  whole: boolean,
) {
  let value = plain(text);
  let drawn = size;
  while (drawn > 5 && font.widthOfTextAtSize(value, drawn) > width)
    drawn -= 0.25;
  if (font.widthOfTextAtSize(value, drawn) <= width)
    return { value, size: drawn };
  if (whole) throw new IdCardTooLong(text);
  while (value.length > 1 && font.widthOfTextAtSize(value, drawn) > width)
    value = `${value.slice(0, -2).trimEnd()}.`;
  return { value, size: drawn };
}

export async function renderIdCards(input: IdCardInput): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Insurance identification card ${plain(input.policyNumber)}`);
  pdf.setAuthor(plain(input.agency.name));
  pdf.setCreator("OpenAMS");
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const [W, H] = [612, 792];
  const [cardW, cardH, gapX, gapY] = [258, 190, 24, 22];
  const left = (W - cardW * 2 - gapX) / 2;
  const perPage = 6;
  input.vehicles.forEach((vehicle, index) => {
    if (index % perPage === 0) pdf.addPage([W, H]);
    const page = pdf.getPage(pdf.getPageCount() - 1);
    const slot = index % perPage;
    const x = left + (slot % 2) * (cardW + gapX);
    const top = H - 54 - Math.floor(slot / 2) * (cardH + gapY);
    const y = top - cardH;
    page.drawRectangle({
      x,
      y,
      width: cardW,
      height: cardH,
      borderColor: RULE,
      borderWidth: 0.8,
      borderDashArray: [3, 3],
    });
    const pad = 12;
    const inner = cardW - pad * 2;
    let line = top - 17;
    const text = (
      value: string,
      size: number,
      {
        font = regular,
        color = INK,
        offset = 0,
        width = inner,
        whole = false,
      } = {},
    ) => {
      const fitted = fit(value, font, size, width, whole);
      page.drawText(fitted.value, {
        x: x + pad + offset,
        y: line,
        size: fitted.size,
        font,
        color,
      });
    };
    const label = { color: MUTED };
    text("INSURANCE IDENTIFICATION CARD", 8.2, { font: bold });
    line -= 5;
    page.drawLine({
      start: { x: x + pad, y: line },
      end: { x: x + cardW - pad, y: line },
      thickness: 0.6,
      color: RULE,
    });
    const half = inner / 2;
    const pair = (a: [string, string], b: [string, string]) => {
      line -= 11;
      text(a[0], 5.6, { ...label, width: half - 6 });
      text(b[0], 5.6, { ...label, offset: half, width: half });
      line -= 9.5;
      text(a[1] || "-", 8.2, { width: half - 6, whole: true });
      text(b[1] || "-", 8.2, { offset: half, width: half, whole: true });
    };
    line -= 11;
    text(input.naic ? `COMPANY (NAIC ${input.naic})` : "COMPANY", 5.6, {
      ...label,
      whole: true,
    });
    line -= 9.5;
    text(input.carrier, 9, { font: bold, whole: true });
    pair(
      ["POLICY NUMBER", input.policyNumber],
      [
        "EFFECTIVE - EXPIRATION",
        `${us(input.effectiveDate)} - ${us(input.expirationDate)}`,
      ],
    );
    pair(
      ["YEAR / MAKE / MODEL", vehicle.description],
      ["VEHICLE IDENTIFICATION NUMBER", vehicle.vin],
    );
    line -= 11;
    text("INSURED", 5.6, label);
    line -= 9.5;
    text(input.insured.name, 8.2, { whole: true });
    line -= 9.5;
    text(input.insured.address.join(", "), 7.4);
    line -= 11;
    text("AGENCY", 5.6, label);
    line -= 9.5;
    text(
      [input.agency.name, input.agency.phone].filter(Boolean).join("   "),
      8.2,
    );
    line = y + 9;
    text(
      `Issued by ${input.agency.name} from its policy record on ${us(input.producedDate)}. Keep this card in the vehicle.`,
      5.2,
      label,
    );
  });
  return Buffer.from(await pdf.save());
}
