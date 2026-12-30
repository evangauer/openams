/**
 * A certificate of insurance OpenAMS draws itself, for agencies without a licensed form
 * of their own. The layout and wording are original: it is not an ACORD form and doesn't
 * stand in for one where a state or a certificate holder asks for one by name.
 *
 * The bytes are the same every time, so an agency's approval covers exactly this edition.
 * Change anything that prints and the edition has to change with it.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { AMS_STANDARD_CERTIFICATE, type AmsData } from "@openams/contracts";
import { processCertificatePdf } from "./certificate-renderer.js";

type Field = AmsData<"certificatetemplates">["fields"][number];
interface Box {
  key: string;
  label: string;
  section: string;
  /** What fills it. Nothing: a person does. */
  source?: string;
  /** From the left and top edges of the page. */
  at: [x: number, y: number, width: number, height: number];
  lines?: boolean;
  tick?: boolean;
}

const [W, H] = [612, 792];
const M = 30;
const INK = rgb(0.09, 0.1, 0.13);
const MUTED = rgb(0.34, 0.37, 0.43);
const RULE = rgb(0.68, 0.71, 0.76);
const SHADE = rgb(0.945, 0.953, 0.965);
const ROWS = 6;
/** The table's columns: their left edge and width. */
const TYPE = [M, 158] as const;
const NUMBER = [M + 158, 98] as const;
const FROM = [M + 256, 54] as const;
const TO = [M + 310, 54] as const;
const LIMITS = [M + 364, 188] as const;
const TOP = { boxes: 104, table: 196, rows: 212, row: 56 };
const AFTER = TOP.rows + ROWS * TOP.row;
const DETAILS = AFTER + 10;
const FOOT = DETAILS + 94;

const policyBoxes = (index: number): Box[] => {
  const top = TOP.rows + index * TOP.row;
  const name = `Policy ${index + 1}`;
  const from = (fact: string) => `policy.${index + 1}.${fact}`;
  const box = (
    key: string,
    label: string,
    [x, width]: readonly [number, number],
    [y, height]: [number, number],
    source?: string,
    more?: Partial<Box>,
  ): Box => ({
    key: `${name} ${key}`,
    label,
    section: name,
    at: [x + 3, top + y, width - 6, height],
    ...(source && { source: from(source) }),
    ...more,
  });
  return [
    box("type", "Type of insurance", TYPE, [4, 13], "line"),
    box("insurer", "Insurer", TYPE, [18, 22], "carrier", { lines: true }),
    box("NAIC", "Insurer’s NAIC number", [TYPE[0] + 24, 60], [41, 12], "naic"),
    box("number", "Policy number", NUMBER, [4, 22], "number", { lines: true }),
    box("effective", "Effective date", FROM, [4, 13], "effective"),
    box("expires", "Expiration date", TO, [4, 13], "expires"),
    box("limits", "Coverages and limits", LIMITS, [2, 52], "coverages", {
      lines: true,
    }),
    box("additional insured", "Additional insured", NUMBER, [40, 9], undefined, {
      tick: true,
      at: [NUMBER[0] + 5, top + 40, 9, 9],
    }),
    box("waiver", "Waiver of subrogation", NUMBER, [40, 9], undefined, {
      tick: true,
      at: [NUMBER[0] + 97, top + 40, 9, 9],
    }),
  ];
};
const BOXES: Box[] = [
  {
    key: "Date",
    label: "Date",
    section: "Certificate",
    source: "cert.date",
    at: [W - M - 78, 40, 76, 14],
  },
  {
    key: "Agency",
    label: "Agency",
    section: "Agency and insured",
    source: "agency.block",
    at: [M + 3, TOP.boxes + 12, 266, 50],
    lines: true,
  },
  {
    key: "Agency phone",
    label: "Agency phone",
    section: "Agency and insured",
    source: "agencyPhone",
    at: [M + 32, TOP.boxes + 63, 84, 13],
  },
  {
    key: "Agency email",
    label: "Agency email",
    section: "Agency and insured",
    source: "agencyEmail",
    at: [M + 142, TOP.boxes + 63, 128, 13],
  },
  {
    key: "Insured",
    label: "Insured",
    section: "Agency and insured",
    source: "insured",
    at: [M + 283, TOP.boxes + 12, 266, 64],
    lines: true,
  },
  ...Array.from({ length: ROWS }, (_, index) => policyBoxes(index)).flat(),
  {
    key: "Description",
    label: "Description of operations, locations and vehicles",
    section: "Certificate",
    source: "cert.description",
    at: [M + 3, DETAILS + 12, W - 2 * M - 6, 70],
    lines: true,
  },
  {
    key: "Certificate holder",
    label: "Certificate holder",
    section: "Certificate",
    source: "cert.holder",
    at: [M + 3, FOOT + 12, 266, 64],
    lines: true,
  },
  {
    key: "Authorized representative",
    label: "Authorized representative",
    section: "Certificate",
    at: [M + 287, FOOT + 44, 258, 16],
  },
];

const STATEMENT =
  "For information only. This certificate summarizes the policies listed below as of its date. It is not a policy or a contract, and it does not add to, change or extend what any policy covers. It gives the certificate holder no rights under the policies. Coverage is subject to every term, exclusion and condition of each policy, and claims already paid may have reduced the limits shown.";
/** Text broken into lines no wider than the page. */
function wrapped(value: string, font: PDFFont, size: number, width: number) {
  const rows = [""];
  for (const word of value.split(" ")) {
    const next = [rows.at(-1), word].filter(Boolean).join(" ");
    if (font.widthOfTextAtSize(next, size) > width) rows.push(word);
    else rows[rows.length - 1] = next;
  }
  return rows;
}

async function draw() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const edition = new Date("2026-12-01T00:00:00Z");
  pdf.setTitle(AMS_STANDARD_CERTIFICATE.name);
  pdf.setSubject(AMS_STANDARD_CERTIFICATE.edition);
  pdf.setCreator("OpenAMS");
  pdf.setProducer("OpenAMS");
  pdf.setCreationDate(edition);
  pdf.setModificationDate(edition);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([W, H]);
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    font: PDFFont = regular,
    color = INK,
  ) => page.drawText(value, { x, y: H - y, size, font, color });
  const caption = (value: string, x: number, y: number) =>
    text(value.toUpperCase(), x, y, 6.2, bold, MUTED);
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    page.drawLine({
      start: { x: x1, y: H - y1 },
      end: { x: x2, y: H - y2 },
      thickness: 0.6,
      color: RULE,
    });
  const frame = (x: number, y: number, width: number, height: number) =>
    page.drawRectangle({
      x,
      y: H - y - height,
      width,
      height,
      borderColor: RULE,
      borderWidth: 0.6,
    });

  text("Certificate of insurance", M, 53, 19, bold);
  caption("Date", W - M - 77, 37);
  line(W - M - 78, 55, W - M, 55);
  wrapped(STATEMENT, regular, 7.8, W - 2 * M).forEach((row, index) =>
    text(row, M, 72 + index * 9.6, 7.8, regular, MUTED),
  );

  for (const [x, name] of [
    [M, "Agency"],
    [M + 280, "Insured"],
  ] as const) {
    frame(x, TOP.boxes, 272, 80);
    caption(name, x + 5, TOP.boxes + 9);
  }
  text("Phone", M + 5, TOP.boxes + 72, 6.6, regular, MUTED);
  text("Email", M + 121, TOP.boxes + 72, 6.6, regular, MUTED);

  const width = W - 2 * M;
  page.drawRectangle({
    x: M,
    y: H - TOP.rows,
    width,
    height: TOP.rows - TOP.table,
    color: SHADE,
  });
  frame(M, TOP.table, width, AFTER - TOP.table);
  for (const [[x], name] of [
    [TYPE, "Type of insurance and insurer"],
    [NUMBER, "Policy number"],
    [FROM, "Effective"],
    [TO, "Expires"],
    [LIMITS, "Coverages and limits"],
  ] as const) {
    caption(name, x + 5, TOP.table + 10.5);
    if (x > M) line(x, TOP.table, x, name === "Effective" || name === "Expires" ? TOP.rows : AFTER);
  }
  for (let index = 0; index < ROWS; index++) {
    const top = TOP.rows + index * TOP.row;
    line(M, top, W - M, top);
    text("NAIC", TYPE[0] + 5, top + 49.5, 6.2, regular, MUTED);
    text("Additional insured", NUMBER[0] + 18, top + 47, 7, regular, MUTED);
    text("Waiver of subrogation", NUMBER[0] + 110, top + 47, 7, regular, MUTED);
  }

  frame(M, DETAILS, width, 86);
  caption(
    "Description of operations, locations and vehicles",
    M + 5,
    DETAILS + 9,
  );
  frame(M, FOOT, 272, 80);
  caption("Certificate holder", M + 5, FOOT + 9);
  frame(M + 280, FOOT, 272, 80);
  caption("Authorized representative", M + 285, FOOT + 9);
  line(M + 287, FOOT + 61, W - M - 7, FOOT + 61);
  text(
    "Signed for the agency named above",
    M + 287,
    FOOT + 70,
    6.6,
    regular,
    MUTED,
  );
  text(
    "A ticked box reports what the policy already provides. If a policy is cancelled early, the insurer gives notice only as that policy requires.",
    M,
    FOOT + 92,
    6.8,
    regular,
    MUTED,
  );
  const mark = `Edition ${AMS_STANDARD_CERTIFICATE.edition}`;
  text(mark, W - M - regular.widthOfTextAtSize(mark, 6.4), FOOT + 92, 6.4, regular, MUTED);

  const form = pdf.getForm();
  for (const { key, at, tick, lines } of BOXES) {
    const [x, y, boxWidth, height] = at;
    const place = { x, y: H - y - height, width: boxWidth, height };
    if (tick)
      form.createCheckBox(key).addToPage(page, {
        ...place,
        borderColor: MUTED,
        borderWidth: 0.7,
        backgroundColor: undefined,
        textColor: INK,
      });
    else {
      const field = form.createTextField(key);
      if (lines) field.enableMultiline();
      field.addToPage(page, {
        ...place,
        font: regular,
        borderWidth: 0,
        borderColor: undefined,
        backgroundColor: undefined,
        textColor: INK,
      });
    }
  }
  return Buffer.from(await pdf.save());
}

/** The blank form, and what fills each of its fields. */
export async function standardCertificate() {
  const bytes = await draw();
  const { fields: found } = await processCertificatePdf(bytes);
  const boxes = new Map(BOXES.map((box) => [box.key, box]));
  const fields = found.map((field): Field => {
    const { label, section } = boxes.get(field.pdfKey)!;
    return { ...field, label, section };
  });
  return {
    ...AMS_STANDARD_CERTIFICATE,
    bytes,
    fields,
    mapping: fields.map(({ pdfKey }) => boxes.get(pdfKey)!.source ?? "manual"),
  };
}
