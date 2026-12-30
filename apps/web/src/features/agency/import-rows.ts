// Turns the table of a chosen CSV into the rows an import sends, in the browser. A row
// that can't be read says why and keeps its place, so one bad cell never holds up the
// rest of a book.
import { AmsDate } from "@openams/contracts";
import {
  clientWord,
  earlierRows,
  isTotal,
  madeId,
  underNames,
  type ClientField,
  type SourceClients,
} from "./import-clients";
import {
  formatCsvRow,
  parseImportRow,
  REVIEWED_BATCH_MAX_JSON_BYTES,
  REVIEWED_BATCH_MAX_ROWS,
  utf8ByteLength,
  type ImportKind,
} from "./import-csv";
import {
  checkImportMapping,
  CLIENT_NAME,
  clientFields,
  describeMappingIssues,
  IGNORE_COLUMN,
  importFieldLabel,
  isTemplateHeaders,
  nameField,
  neededFields,
  PROBLEM_COLUMN,
  suppliedBy,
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
  /** Accounts only: the client's name, even when something in the row is wrong. */
  name?: string;
  /** The same record as an earlier row in this file. */
  repeats?: true;
  /** Taken for a client the agency has by name, who has another phone and email. */
  unsure?: true;
  /** An existing client keeps their original ID when a later file supplies one. */
  suppliedId?: string;
}
/** What a person adds to a list that doesn't say it, and the clients it can name. */
export interface ImportAnswers extends Partial<Record<ClientField, string>> {
  clients?: SourceClients | null;
}

export type ImportDateOrder = "month_first" | "day_first";
const dateFields = [
  "effective_date",
  "expiration_date",
  "policy_effective_date",
  "due_date",
];
const momentFields = ["occurred_at", "source_created_at"];
const moneyFields = ["premium", "tax", "fee"];
const SLASHED = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/;
/** A date column often carries a midnight nobody entered. */
const MIDNIGHT = /^(?:0?0:00(?::00(?:\.0+)?)?Z?|12:00(?::00)?\s*AM)$/i;

/** The template header each column supplies, or null for a column left behind. */
function columns(kind: ImportKind, table: ImportTable, mapping: ImportMapping) {
  const headers = chosen(kind, table, mapping);
  const check = checkImportMapping(kind, table, headers);
  if (!check.ready) throw new Error(describeMappingIssues(check).join(" "));
  return headers.map((choice) => (choice === IGNORE_COLUMN ? null : choice));
}

/** Use the same day for date-order detection, the preview and the imported value. */
function dateParts(cell: string) {
  const [, day = cell, time] = /^(\S+?)(?:T|\s+)(\d.*)$/i.exec(cell) ?? [];
  return { day, time };
}

function orderedDay(text: string, order: ImportDateOrder) {
  const parts = SLASHED.exec(text);
  if (!parts) return AmsDate.safeParse(text).success ? text : null;
  const [first, second] = [parts[1], parts[2]].map((n) => n.padStart(2, "0"));
  const date =
    order === "month_first"
      ? `${parts[3]}-${first}-${second}`
      : `${parts[3]}-${second}-${first}`;
  return AmsDate.safeParse(date).success ? date : null;
}
function calendarDate(cell: string, order: ImportDateOrder) {
  const { day, time } = dateParts(cell);
  return time && !MIDNIGHT.test(time) ? null : orderedDay(day, order);
}

/** Zone-less times use UTC so the same note gets the same ID on every computer. */
function moment(cell: string, order: ImportDateOrder) {
  if (/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(cell)) return cell;
  const { day, time } = dateParts(cell);
  const date = orderedDay(day, order);
  if (!date) return null;
  if (!time || MIDNIGHT.test(time)) return `${date}T12:00:00Z`;
  const clock = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d)(?:\.(\d+))?)?\s*([ap]m?)?Z?$/i.exec(time);
  if (!clock) return null;
  const [, hour, minute, second = "00", fraction = "", half] = clock;
  let hours = Number(hour);
  if (half) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (half[0].toLowerCase() === "p" ? 12 : 0);
  } else if (hours > 23) return null;
  return `${date}T${String(hours).padStart(2, "0")}:${minute}:${second}.${fraction.padEnd(3, "0")}Z`;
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
  const dates = supplying(kind, table, mapping, [...dateFields, ...momentFields]);
  let example = "";
  let dayFirst = false;
  let monthFirst = false;
  for (const row of table.rows)
    for (const index of dates) {
      const parts = SLASHED.exec(dateParts(row[index] ?? "").day);
      if (!parts) continue;
      example ||= parts[0];
      if (Number(parts[1]) > 12) dayFirst = true;
      if (Number(parts[2]) > 12) monthFirst = true;
    }
  return example
    ? { order: dayFirst && !monthFirst ? "day_first" : "month_first", example }
    : null;
}

/** The field each column is for so far, whether or not the mapping is finished. */
const chosen = (kind: ImportKind, table: ImportTable, mapping: ImportMapping) =>
  !mapping.length && isTemplateHeaders(kind, table.headers, table.rows)
    ? table.headers.map((header) => header.toLowerCase())
    : mapping;
/** The columns that supply any of these fields. */
const supplying = (
  kind: ImportKind,
  table: ImportTable,
  mapping: ImportMapping,
  fields: string[],
) =>
  chosen(kind, table, mapping).flatMap((header, index) =>
    header && fields.includes(header) ? [index] : [],
  );
/** A row's cells by field. A name can be in two columns. */
function cellsOf(kind: ImportKind, headers: (string | null)[], row: string[]) {
  const cells: Record<string, string> = {};
  headers.forEach((header, i) => {
    if (header) cells[header] = row[i] ?? "";
  });
  // A list of people and businesses can have the name of the business in a third column.
  cells[nameField(kind)] ||= [cells.first_name, cells.last_name].filter(Boolean).join(" ");
  return cells;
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
/**
 * How many clients in the list have no word on this, and whether that is all of them. A row
 * without a name is not a client, and neither is the sum under a list.
 */
export function unsaid(
  kind: ImportKind,
  table: ImportTable | null,
  mapping: ImportMapping,
  field: ClientField,
) {
  if (!table || kind !== "accounts") return { rows: 0, all: false };
  const headers = chosen(kind, table, mapping);
  const clients = table.rows
    .map((row) => cellsOf(kind, headers, row))
    .filter((cells) => cells.name && !isTotal(cells));
  const rows = clients.filter((cells) => !cells[field]).length;
  return { rows, all: rows === clients.length };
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

const sayWhich: Record<ClientField, string> = {
  status: "Client or prospect must say Active, Inactive or Prospect.",
  type: "Person or business must say Person or Business.",
};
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
  for (const field of momentFields)
    if (cells[field]) {
      const at = moment(cells[field], order);
      if (at) cells[field] = at;
      else problems.push(`${importFieldLabel(field)} is not a real date.`);
    }
  // A spreadsheet drops the zero in front of 02139.
  if (/^\d{3,4}(-\d{4})?$/.test(cells.zip ?? ""))
    cells.zip = cells.zip.padStart(cells.zip.includes("-") ? 10 : 5, "0");
  for (const field of ["status", "type"] as const)
    if (cells[field]) {
      const word = clientWord(field, cells[field]);
      if (word) cells[field] = word;
      else problems.push(sayWhich[field]);
    }
  const billing = /^(direct|agency)(?:[ -]?bill(?:ed)?)?$/i.exec(
    cells.billing ?? "",
  );
  if (billing) cells.billing = billing[1].toLowerCase();
}

/** Says who has this ID when it isn't who the row names. Two systems can both have a 1001. */
function checkName(clients: SourceClients, id: string, name: string) {
  const other = name && clients.otherwise(id, name);
  return other
    ? `The client with this ID is called ${other} here. If this list is from another system, change “Where this list is from”. If the ID is right, correct the name.`
    : undefined;
}
const byHand =
  "give the row the right one's external record ID (see Edit account), or add this one by hand.";
const twoNamed = `More than one client has this name. If they're the same, join them under Details on the client's page. If not, ${byHand} Don't rename one of them instead: the other would get every policy with this name.`;
const oneArchived = `Two clients have this name, and one of them is archived. If they're the same, restore that one from Accounts and join the two under Details on the client's page. If not, ${byHand}`;
const archived = (what: string) =>
  `The client with this ${what} is archived here. Restore them from Accounts first, or leave the row out.`;
/** Gives a row the ID of the client it names, or says why it can't. */
function findClient(
  cells: Record<string, string>,
  clients: SourceClients | null | undefined,
  /** How many IDs that nobody has here the list gives for a name. */
  newIds: (name: string) => number,
): string | undefined {
  const { [CLIENT_NAME]: name = "", account_external_id: id } = cells;
  delete cells[CLIENT_NAME];
  if (!clients || !(id || name)) return;
  if (id && clients.has(id))
    return clients.archived(id) ? archived("ID") : checkName(clients, id, name);
  // An ID nobody has can be for a client whose own was made from the name, because the list
  // they came from had none. Someone the source has given another ID is somebody else.
  const fits = (theirs: string) => !id || clients.generated(theirs);
  const own = clients.named(name);
  const closed = clients.gone(name);
  const [found, gone] = [own, closed].map((ids) => ids.filter(fits));
  const anyone = clients.anyone(name);
  /** Those with the name who came from another source, or were added by hand. */
  const others = anyone.length - own.length;
  const othersGone = clients.formerly(name).length - closed.length;
  if (found.length && (own.length > 1 || others)) return twoNamed;
  if (found.length && (closed.length || othersGone)) return oneArchived;
  if (gone.length) return archived("name");
  if (others && !own.length) {
    const { source } = anyone[0].data;
    return `The client with this name ${source ? `came from “${source}”. If this list did too, change “Where this list is from”. If not, import` : "was added by hand. Import"} them from this source too, then join the two under Details on the client's page.`;
  }
  if (!found.length)
    return id
      ? `No client from this source has this ID. Import the client first, or ${name ? "correct the ID" : "add a column with the client's name"}.`
      : "No client from this source has this name. Import the client first, or use the name they have here.";
  if (id && newIds(name) > 1)
    return "This list has more than one ID for this name, and you have one client with it. If they're different clients, import the other one first. If not, use one ID for them.";
  cells.account_external_id = found[0];
}
/**
 * Gives a client the ID they already have, or else one made from their name and ZIP. Tells
 * whether they were found by name alone, although their phone and email are others.
 */
function identify(
  cells: Record<string, string>,
  clients: SourceClients | null | undefined,
  problems: string[],
  /** The list's own ID for each client whose ID here was made. */
  owners: Map<string, string>,
) {
  const { external_id: own, name, zip } = cells;
  if (isTotal(cells)) problems.push("This looks like a total or a page number, not a client.");
  if (own && clients?.has(own)) {
    const other = checkName(clients, own, name);
    if (other) problems.push(other);
    return false;
  }
  const made = madeId("accounts", cells);
  // The list may have had no IDs the last time. Whoever doesn't fit is someone new: the ID
  // tells them apart, and the screen names them.
  const fits = (id: string) =>
    !own ||
    (clients!.generated(id) &&
      !clients!.reachedOtherwise(id, cells) &&
      (owners.get(id) ?? own) === own);
  const here = clients?.named(name, zip) ?? [];
  let found = here.filter(fits);
  // The archived are clients the agency has, so a list doesn't bring them back.
  if (!found.length) found = clients?.gone(name, zip).filter(fits) ?? [];
  const [same, another] = found;
  const taken = same && !another ? same : "";
  if (own) {
    cells.external_id = taken || own;
    if (taken) owners.set(taken, own);
    return false;
  }
  if (another)
    problems.push("More than one client already has this name. Add this one by hand if it is new.");
  if (!taken && clients?.has(made))
    problems.push("Another client already has the ID made from this name and ZIP. Supply the correct external record ID.");
  cells.external_id = taken || made;
  return !!taken && clients!.reachedOtherwise(taken, cells);
}

/** Every data row of the file, in order, each with what it sends or why it can't. */
export function readImportRows(
  kind: ImportKind,
  table: ImportTable,
  mapping: ImportMapping,
  order: ImportDateOrder,
  /** Whether a commission rate of 0.15 means 15%. */
  fractions = false,
  { clients, ...answers }: ImportAnswers = {},
): ImportFileRow[] {
  const headers = columns(kind, table, mapping);
  const seen = new Map<string, number>();
  const earlier = earlierRows();
  const owners = new Map<string, string>();
  const newIds = underNames();
  if (kind !== "accounts" && clients)
    for (const row of table.rows) {
      const { [CLIENT_NAME]: name, account_external_id: id } = cellsOf(kind, headers, row);
      if (name && id && !clients.has(id)) newIds.add(name, id);
    }
  const makesIds = kind !== "policies" && !headers.includes("external_id");
  const whose = clientFields(kind).filter(suppliedBy(kind, headers));
  // Collect the original IDs before splitting a large file into requests. Even
  // the first occurrence must be held if a later row identifies another client.
  const byId = new Map<string, { clients: Set<string>; rows: ImportFileRow[] }>();
  const rows = table.rows.map((row, index): ImportFileRow => {
    const line = index + 2;
    const cells = cellsOf(kind, headers, row);
    if (row.length !== table.headers.length)
      return {
        line,
        // What comes before a missing or an extra comma is still right.
        identity: cells.external_id ?? "",
        values: null,
        ...(kind === "accounts" && { name: cells.name }),
        problem: `This row has ${row.length} columns and the header has ${table.headers.length}.`,
      };
    if (!Object.values(cells).some(Boolean))
      return {
        line,
        identity: "",
        values: null,
        problem: "The matched columns are blank in this row.",
      };
    const own = cells.external_id;
    const supplied = kind === "accounts" ? own : cells.account_external_id;
    const name = cells[CLIENT_NAME];
    const byName = kind !== "accounts" && name && !clients?.has(supplied);
    const problems: string[] = [];
    const blank = [
      ...(kind !== "policies" && !makesIds && !cells.external_id ? ["external_id"] : []),
      ...(whose.length && !whose.some((field) => cells[field]) ? [whose[0]] : []),
      // A blank premium has its own rule, because zero is allowed.
      ...neededFields(kind).filter((header) => header !== "premium" && !cells[header]),
    ];
    if (blank.length)
      problems.push(
        `${blank.map(importFieldLabel).join(" and ")} ${blank.length === 1 ? "is" : "are"} blank.`,
      );
    plainCells(cells, order, fractions, problems);
    const unsure =
      kind === "accounts" && cells.name && (makesIds || own)
        ? identify(cells, clients, problems, owners)
        : false;
    if (kind === "accounts") {
      for (const field of ["status", "type"] as const)
        if (!cells[field] && answers[field]) cells[field] = answers[field];
    } else {
      const lost = findClient(cells, clients, newIds.count);
      if (lost) problems.push(lost);
      if (makesIds) cells.external_id = madeId(kind, cells);
    }
    const identity = cells.external_id || cells.policy_number || "";
    const read: ImportFileRow = { line, identity, values: null, ...(unsure && { unsure }) };
    if (kind === "accounts" && cells.name) {
      read.name = cells.name;
      if (own && own !== identity) read.suppliedId = own;
    }
    if (supplied && clients && !clients.has(supplied)) {
      const group = byId.get(supplied) ?? { clients: new Set<string>(), rows: [] as ImportFileRow[] };
      const id = kind === "accounts" ? identity : cells.account_external_id;
      group.clients.add(clients.canonical(id) ?? `new:${id}`);
      group.rows.push(read);
      byId.set(supplied, group);
    }
    if (kind === "policies" && /^-?\d+(\.\d{1,2})?$/.test(cells.premium ?? ""))
      read.premiumCents = Math.round(Number(cells.premium) * 100);
    try {
      const values = parseImportRow(kind, cells);
      if (kind === "accounts" && makesIds && !clients?.has(identity))
        values.generatedFromName = cells.name;
      if (byName) {
        values.matchedAccountName = name;
        if (supplied) values.suppliedAccountId = supplied;
      }
      if (utf8ByteLength(JSON.stringify(values)) > REVIEWED_BATCH_MAX_JSON_BYTES)
        problems.push("This row is too long to import.");
      else if (!problems.length) read.values = values;
    } catch (error) {
      const message = (error as Error).message;
      problems.push(message.charAt(0).toUpperCase() + message.slice(1));
    }
    if (read.values) {
      const key = sourceKey(kind, read.values);
      const named = kind === "accounts" && !own ? earlier(line, cells) : undefined;
      // Two with one phone are still two when the agency has them both.
      const same = seen.get(key) ?? (clients?.has(cells.external_id) ? undefined : named);
      if (same) {
        read.repeats = true;
        problems.push(
          kind === "accounts" && !own
            ? `This looks like the same client as row ${same}. If it's someone else, add them by hand before you import policies, or theirs go to that client.`
            : `This is the same record as row ${same}.`,
        );
      } else seen.set(key, line);
    }
    if (problems.length) read.problem = problems.join(" ");
    return read;
  });
  for (const group of byId.values()) {
    if (group.clients.size < 2) continue;
    for (const row of group.rows) {
      row.values = null;
      row.problem = "This list gives the same ID to different clients. Check every row with this ID and supply the correct client IDs.";
    }
  }
  return rows;
}

/** Which clients of a checked list to point out before it is imported, by name. */
export function clientNotes(
  rows: ImportFileRow[],
  checked: { line: number; status: string }[],
  clients: SourceClients,
) {
  const status = new Map(checked.map((row) => [row.line, row.status]));
  const added = rows.filter(({ line }) => status.get(line) === "ready");
  const coming = underNames();
  for (const { name, identity } of added) if (name) coming.add(name, identity);
  const names = (some: ImportFileRow[]) => some.flatMap(({ name }) => name ?? []);
  return {
    retained: rows.filter((row) => row.suppliedId && status.get(row.line) === "existing"),
    /** New, although the agency has someone who may be the same. */
    doubles: added.flatMap(({ name, values }) => (name && clients.double(name, values!)) || []),
    /** Taken for one it has by name, although the phone and email are others. */
    unsure: names(rows.filter((row) => row.unsure && !row.problem)),
    /** Refused, so that a policy with only their name goes to the one client who has it. */
    mistakable: names(
      rows.filter(
        ({ line, identity, repeats, name = "" }) =>
          status.get(line) === "error" &&
          !repeats &&
          // The client with the row's ID is the same one, unless they are called something else.
          (!clients.has(identity) || clients.otherwise(identity, name)),
      ),
    ).filter(
      (name) =>
        clients.anyone(name).length + coming.count(name) === 1 && !clients.formerly(name).length,
    ),
  };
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
