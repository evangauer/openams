// Turns the table of a chosen CSV into the rows an import sends, in the browser. A row
// that can't be read says why and keeps its place, so one bad cell never holds up the
// rest of a book.
import { AmsDate } from "@openams/contracts";
import {
  formatCsvRow,
  parseImportRow,
  requiredImportHeaders,
  REVIEWED_BATCH_MAX_JSON_BYTES,
  REVIEWED_BATCH_MAX_ROWS,
  utf8ByteLength,
  type ImportKind,
} from "./import-csv";
import {
  checkImportMapping,
  describeMappingIssues,
  IGNORE_COLUMN,
  importFieldLabel,
  isTemplateHeaders,
  PROBLEM_COLUMN,
  type ImportMapping,
  type ImportTable,
} from "./import-mapping";
import { sourceKey } from "./migration-model";

export interface ImportFileRow {
  /** Its row in the file, counting the header as row 1. */
  line: number;
  /** What tells it apart in the source: an external ID or a policy number. */
  identity: string;
  /** What the import sends, or null when the row can't be read. */
  values: Record<string, unknown> | null;
  /** Why the row can't be imported as it stands. */
  problem?: string;
  /** Policy terms only: the row's premium, even when something else in it is wrong. */
  premiumCents?: number;
  /** The same record as an earlier row in this file. */
  repeats?: true;
}

export type ImportDateOrder = "month_first" | "day_first";
const dateFields = [
  "effective_date",
  "expiration_date",
  "policy_effective_date",
  "due_date",
];
const moneyFields = ["premium", "tax", "fee"];
const SLASHED = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/;
/** A date column often carries a midnight nobody entered. */
const MIDNIGHT =
  /(?:T|\s+)(?:0?0:00(?::00(?:\.0+)?)?Z?|12:00(?::00)?\s*AM)$/i;

/** The template header each column supplies, or null for a column left behind. */
function columns(kind: ImportKind, table: ImportTable, mapping: ImportMapping) {
  if (isTemplateHeaders(kind, table.headers))
    return table.headers.map((header) => header.toLowerCase());
  const check = checkImportMapping(kind, table, mapping);
  if (!check.ready) throw new Error(describeMappingIssues(check).join(" "));
  return mapping.map((choice) => (choice === IGNORE_COLUMN ? null : choice));
}

function calendarDate(cell: string, order: ImportDateOrder) {
  const text = cell.replace(MIDNIGHT, "");
  const parts = SLASHED.exec(text);
  if (!parts) return AmsDate.safeParse(text).success ? text : null;
  const [first, second] = [parts[1], parts[2]].map((n) => n.padStart(2, "0"));
  const date =
    order === "month_first"
      ? `${parts[3]}-${first}-${second}`
      : `${parts[3]}-${second}-${first}`;
  return AmsDate.safeParse(date).success ? date : null;
}

/**
 * How the file writes its dates when they are like 3/14/2026, with the first of them.
 * The order is a guess for the person to confirm: only a number above 12 settles it.
 */
export function slashedDates(
  kind: ImportKind,
  table: ImportTable,
  mapping: ImportMapping,
): { order: ImportDateOrder; example: string } | null {
  const dates = supplying(kind, table, mapping, dateFields);
  let example = "";
  let dayFirst = false;
  let monthFirst = false;
  for (const row of table.rows)
    for (const index of dates) {
      const parts = SLASHED.exec((row[index] ?? "").replace(MIDNIGHT, ""));
      if (!parts) continue;
      example ||= parts[0];
      if (Number(parts[1]) > 12) dayFirst = true;
      if (Number(parts[2]) > 12) monthFirst = true;
    }
  return example
    ? { order: dayFirst && !monthFirst ? "day_first" : "month_first", example }
    : null;
}

/** The columns that supply any of these fields, whether or not the mapping is finished. */
function supplying(
  kind: ImportKind,
  table: ImportTable,
  mapping: ImportMapping,
  fields: string[],
) {
  const headers = isTemplateHeaders(kind, table.headers)
    ? table.headers.map((header) => header.toLowerCase())
    : mapping;
  return headers.flatMap((header, index) =>
    header && fields.includes(header) ? [index] : [],
  );
}

/**
 * One of the file's commission rates when every one of them is below 1. Some systems
 * store 15% as 0.15, and nothing in the file says which it is.
 */
export function smallRates(
  kind: ImportKind,
  table: ImportTable,
  mapping: ImportMapping,
): string | null {
  const [index] = supplying(kind, table, mapping, ["commission_rate"]);
  if (index === undefined) return null;
  let example: string | null = null;
  for (const row of table.rows) {
    const rate = row[index];
    if (!rate || Number(rate) === 0) continue;
    if (!/^0?\.\d+$/.test(rate)) return null;
    example ??= rate;
  }
  return example;
}
/** 0.125 as 12.5. */
const percent = (rate: string) => String(Number((Number(rate) * 100).toFixed(6)));
export const describeRate = (rate: string, fractions: boolean) =>
  `${rate} is read as ${fractions ? percent(rate) : rate.replace(/^\./, "0.")}%.`;

/** One date as the chosen order reads it, in words. */
export function describeDate(cell: string, order: ImportDateOrder) {
  const date = calendarDate(cell, order);
  if (!date) return `${cell} is not a real date read this way.`;
  const words = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  return `${cell} is read as ${words}.`;
}

/** $1,250.00 and 1250.0000 are 1250.00. Anything unusual stays for the import to refuse. */
function amount(cell: string) {
  const parts =
    /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:(\.\d{1,2})0*)?$/.exec(cell);
  return parts ? parts[1].replaceAll(",", "") + (parts[2] ?? "") : cell;
}

function plainCells(
  cells: Record<string, string>,
  order: ImportDateOrder,
  fractions: boolean,
  problems: string[],
) {
  for (const field of moneyFields)
    if (cells[field]) cells[field] = amount(cells[field]);
  if (cells.commission_rate)
    cells.commission_rate =
      fractions && /^0?\.\d+$/.test(cells.commission_rate)
        ? percent(cells.commission_rate)
        : amount(cells.commission_rate.replace(/\s*%$/, ""));
  for (const field of dateFields)
    if (cells[field]) {
      const date = calendarDate(cells[field], order);
      if (date) cells[field] = date;
      else problems.push(`${importFieldLabel(field)} is not a real date.`);
    }
  if (cells.status) cells.status = cells.status.toLowerCase();
  const billing = /^(direct|agency)(?:[ -]?bill(?:ed)?)?$/i.exec(
    cells.billing ?? "",
  );
  if (billing) cells.billing = billing[1].toLowerCase();
}

/** Every data row of the file, in order, each with what it sends or why it can't. */
export function readImportRows(
  kind: ImportKind,
  table: ImportTable,
  mapping: ImportMapping,
  order: ImportDateOrder,
  /** Whether a commission rate of 0.15 means 15%. */
  fractions = false,
): ImportFileRow[] {
  const headers = columns(kind, table, mapping);
  const seen = new Map<string, number>();
  return table.rows.map((row, index) => {
    const line = index + 2;
    if (row.length !== table.headers.length)
      return {
        line,
        identity: "",
        values: null,
        problem: `This row has ${row.length} columns and the header has ${table.headers.length}.`,
      };
    const cells: Record<string, string> = {};
    headers.forEach((header, i) => {
      if (header) cells[header] = row[i];
    });
    if (!Object.values(cells).some(Boolean))
      return {
        line,
        identity: "",
        values: null,
        problem: "The matched columns are blank in this row.",
      };
    const problems: string[] = [];
    // A blank premium has its own rule, because zero is allowed.
    const blank = requiredImportHeaders[kind].filter(
      (header) => header !== "premium" && !cells[header],
    );
    if (blank.length)
      problems.push(
        `${blank.map(importFieldLabel).join(" and ")} ${blank.length === 1 ? "is" : "are"} blank.`,
      );
    plainCells(cells, order, fractions, problems);
    const identity = cells.external_id || cells.policy_number || "";
    const read: ImportFileRow = { line, identity, values: null };
    if (kind === "policies" && /^-?\d+(\.\d{1,2})?$/.test(cells.premium ?? ""))
      read.premiumCents = Math.round(Number(cells.premium) * 100);
    try {
      const values = parseImportRow(kind, cells);
      if (utf8ByteLength(JSON.stringify(values)) > REVIEWED_BATCH_MAX_JSON_BYTES)
        problems.push("This row is too long to import.");
      else if (!problems.length) read.values = values;
    } catch (error) {
      const message = (error as Error).message;
      problems.push(message.charAt(0).toUpperCase() + message.slice(1));
    }
    if (read.values) {
      const key = sourceKey(kind, read.values);
      const earlier = seen.get(key);
      if (earlier) {
        read.repeats = true;
        problems.push(`This is the same record as row ${earlier}.`);
      } else seen.set(key, line);
    }
    if (problems.length) read.problem = problems.join(" ");
    return read;
  });
}

/** The rows in parts one request can hold. */
export function importParts(rows: ImportFileRow[]): ImportFileRow[][] {
  const parts: ImportFileRow[][] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = utf8ByteLength(JSON.stringify(row.values)) + 1;
    const last = parts.at(-1);
    if (
      last &&
      last.length < REVIEWED_BATCH_MAX_ROWS &&
      bytes + size <= REVIEWED_BATCH_MAX_JSON_BYTES
    ) {
      last.push(row);
      bytes += size;
    } else {
      parts.push([row]);
      bytes = 2 + size;
    }
  }
  return parts;
}

/** The rows that need attention, as they were in the file, each with what is wrong. */
export function problemCsv(
  table: ImportTable,
  problems: { line: number; message: string }[],
) {
  // Fixing a file made this way replaces its earlier notes.
  const keep = table.headers.flatMap((header, index) =>
    header === PROBLEM_COLUMN ? [] : [index],
  );
  const cells = (row: string[]) =>
    row.length === table.headers.length ? keep.map((index) => row[index]) : row;
  return (
    [
      [...cells(table.headers), PROBLEM_COLUMN],
      ...problems.map(({ line, message }) => [
        ...cells(table.rows[line - 2]),
        message,
      ]),
    ]
      .map(formatCsvRow)
      .join("\n") + "\n"
  );
}
