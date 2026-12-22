// Small Office files made from their XML.
import { strToU8, zipSync } from "fflate";

export const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const EXCEL = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const office = (parts) =>
  Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, typeof text === "string" ? strToU8(text) : text])), { level: 1 }));
export const links = (...targets) =>
  `<Relationships>${targets.map(([type, target], n) => `<Relationship Id="r${n}" Type="http://example.test/${type}" Target="${target}"/>`).join("")}</Relationships>`;
export function workbook(sheets, extra = {}, book = "") {
  const names = Object.keys(sheets);
  return office({
    "_rels/.rels": links(["officeDocument", "xl/workbook.xml"]),
    "xl/workbook.xml": `<workbook>${book}<sheets>${names.map((name, n) => `<sheet name="${name}" r:id="r${n}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": links(...names.map((_, n) => ["worksheet", `worksheets/s${n}.xml`]), ["sharedStrings", "/xl/sharedStrings.xml"], ["styles", "styles.xml"]),
    ...Object.fromEntries(names.map((name, n) => [`xl/worksheets/s${n}.xml`, `<worksheet><sheetData>${sheets[name]}</sheetData></worksheet>`])),
    ...extra,
  });
}
