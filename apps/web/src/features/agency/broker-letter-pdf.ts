// Loaded on demand. The editor and preview never upload the letter.
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import type { BrokerLetter } from "./broker-letter-model";

const ink = rgb(0.1, 0.16, 0.23);
const muted = rgb(0.3, 0.36, 0.42);
const accent = rgb(0.08, 0.34, 0.31);
const line = rgb(0.78, 0.82, 0.84);
const overflow =
  "The letter needs more than one page. Shorten the text before exporting.";

function lines(text: string, font: PDFFont, width: number) {
  const result: string[] = [];
  try {
    for (const paragraph of text.split(/\r?\n/)) {
      let current = "";
      for (const word of paragraph.trim().split(/\s+/)) {
        const next = current ? current + " " + word : word;
        if (font.widthOfTextAtSize(next, 11) <= width) current = next;
        else {
          if (current) result.push(current);
          current = word;
          if (font.widthOfTextAtSize(word, 11) > width) throw new RangeError();
        }
      }
      result.push(current);
    }
  } catch (error) {
    if (error instanceof RangeError)
      throw new Error("A word or policy number is too long to fit the page.");
    throw new Error(
      "The PDF font cannot display a character in the letter. Check names and symbols.",
    );
  }
  return result;
}

async function loadFont() {
  const response = await fetch("/fonts/noto-sans-regular.ttf");
  if (!response.ok) throw new Error("Could not load the PDF font. Try again.");
  return new Uint8Array(await response.arrayBuffer());
}

export async function brokerPdf(letter: BrokerLetter, readFont = loadFont) {
  const pdf = await PDFDocument.create();
  pdf.setTitle("Broker of record letter");
  const [body, bold, display] = await Promise.all([
    pdf.embedFont(StandardFonts.Helvetica),
    pdf.embedFont(StandardFonts.HelveticaBold),
    pdf.embedFont(StandardFonts.TimesRoman),
  ]);
  // Keep ordinary letters small. Load the local Unicode font only for fields
  // that need it, then embed only the glyphs used by this letter.
  const standard = new Set(body.getCharacterSet());
  const supported = (text: string, chars: Set<number>) =>
    [...text.normalize("NFC")].every(
      (c) => /\s/.test(c) || chars.has(c.codePointAt(0)!),
    );
  const values = [
    ...letter.rows.map(([, v]) => v),
    letter.request,
    letter.signer,
  ];
  let unicode: PDFFont | undefined;
  if (values.some((v) => !supported(v, standard))) {
    const [kit, bytes] = await Promise.all([
      import("@pdf-lib/fontkit"),
      readFont(),
    ]);
    pdf.registerFontkit(kit.default);
    unicode = await pdf.embedFont(bytes, {
      subset: true,
      features: { liga: false, clig: false },
    });
    const available = new Set(unicode.getCharacterSet());
    if (values.some((v) => !supported(v, standard) && !supported(v, available)))
      throw new Error(
        "The PDF font cannot display a character in the letter. Check names and symbols.",
      );
  }
  const fontFor = (value: string, normal: PDFFont) =>
    unicode && !supported(value, standard) ? unicode : normal;
  const page = pdf.addPage([612, 792]);
  function write(
    text: string,
    x: number,
    y: number,
    font = body,
    size = 11,
    color = ink,
  ) {
    page.drawText(text, { x, y, size, font, color });
  }
  function rule(y: number, from = 54, to = 558, color = line) {
    page.drawLine({
      start: { x: from, y },
      end: { x: to, y },
      thickness: 0.8,
      color,
    });
  }
  write("BROKER APPOINTMENT", 54, 730, bold, 9, accent);
  write(letter.issued, 558 - body.widthOfTextAtSize(letter.issued, 11), 730);
  write("Broker of record letter", 54, 686, display, 28);
  rule(664, 54, 558, accent);
  let y = 636;
  for (const [label, value] of letter.rows) {
    write(label, 54, y, body, 10, muted);
    const font = fontFor(value, bold);
    for (const row of lines(value.normalize("NFC"), font, 348)) {
      write(row, 210, y, font);
      y -= 16;
    }
    rule(y + 4);
    y -= 17;
  }
  y -= 12;
  const messageFont = fontFor(letter.request, body);
  const signerFont = fontFor(letter.signer, body);
  const message = lines(letter.request.normalize("NFC"), messageFont, 504);
  const signer = lines(letter.signer.normalize("NFC"), signerFont, 504);
  if (y - 17 * (message.length + signer.length) < 180)
    throw new Error(overflow);
  for (const row of message) {
    write(row, 54, y, messageFont);
    y -= 17;
  }
  y -= 53;
  rule(y, 54, 364, muted);
  rule(y, 402, 558, muted);
  write("Authorized signature", 54, y - 15, body, 10, muted);
  write("Date signed", 402, y - 15, body, 10, muted);
  y -= 52;
  for (const row of signer) {
    write(row, 54, y, signerFont);
    y -= 17;
  }
  rule(y + 11, 54, 558, muted);
  write("Printed name and title", 54, y - 4, body, 10, muted);
  return new Blob([new Uint8Array(await pdf.save())], {
    type: "application/pdf",
  });
}
