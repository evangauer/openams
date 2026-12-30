// Guided CSV migration: match the columns of an arbitrary legacy export to one of the six
// OpenAMS import templates, entirely in the browser. Nothing here sends data anywhere; the
// mapped rows are read as a template file's are (import-rows.ts), and only an explicit
// "Validate" sends them to the dry run.
import { clientWord, type ClientField } from "./import-clients";
import {
  importHeaders,
  OFFLINE_IMPORT_MAX_BYTES,
  OFFLINE_IMPORT_MAX_ROWS,
  requiredImportHeaders,
  readCsvRows,
  type ImportKind,
} from "./import-csv";

/** A source column the agency has chosen to leave behind. */
export const IGNORE_COLUMN = "__ignore__";
/** The column a downloaded list of rows to fix adds. It is never imported. */
export const PROBLEM_COLUMN = "OpenAMS problem";
/**
 * One choice per source column, in source order: a template header, IGNORE_COLUMN, or
 * null while nobody has decided. Unknown columns start null and are never ignored for you.
 */
export type ImportMapping = (string | null)[];

export const importKindLabels: Record<ImportKind, string> = {
  accounts: "Accounts",
  policies: "Policy terms",
  contacts: "Contacts",
  exposures: "Exposure schedules",
  notes: "Notes and activity",
  tasks: "Open tasks",
};

/** The client's name, for a list that doesn't have the old system's ID for them. */
export const CLIENT_NAME = "account_name";
/** A name in two columns, the way lists of people often have it. */
export const NAME_PARTS = ["first_name", "last_name"];
/** The name those two make: the record's own, or the client's when it has none. */
export const nameField = (kind: ImportKind) =>
  kind === "accounts" || kind === "contacts" ? "name" : CLIENT_NAME;
/** What a column can be matched to: the template's fields, names, and the client by name. */
export const importFields = (kind: ImportKind): readonly string[] => [
  ...(kind === "accounts" ? [] : [CLIENT_NAME]),
  ...importHeaders[kind],
  ...NAME_PARTS,
];
/** What a list has to have. A missing ID is made, and a client is found by name or by ID. */
export const neededFields = (kind: ImportKind) =>
  requiredImportHeaders[kind].filter((header) => !header.endsWith("external_id"));
/** The two ways to say whose record a row is. One is enough. */
export const clientFields = (kind: ImportKind) =>
  kind === "accounts" ? [] : [CLIENT_NAME, "account_external_id"];

const fieldLabels: Record<string, string> = {
  external_id: "ID in the old system",
  account_external_id: "Client's ID in the old system",
  account_name: "Client name",
  type: "Person or business",
  status: "Client or prospect",
  source_created_at: "Created in source at",
  source_author: "Source author",
  legal_name: "Legal name",
  dba: "DBA",
  naics: "NAICS",
  zip: "ZIP",
  line: "Line of business",
  values_json: "Values (JSON object)",
  commission_rate: "Commission rate (%)",
  policy_carrier: "Policy carrier",
  policy_effective_date: "Policy effective date",
};

/** A readable name for a template header, e.g. policy_number → "Policy number". */
export function importFieldLabel(header: string): string {
  if (fieldLabels[header]) return fieldLabels[header];
  const words = header.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/#/g, " number ")
    .replace(/%/g, " rate ")
    .replace(/[^a-z0-9]+/g, "");

// Common legacy names. Keys are normalized; the account ID means the record itself in an
// accounts export and the parent account everywhere else.
const accountId = ["clientid", "customerid", "accountid", "insuredid", "clientnumber", "customernumber", "accountnumber", "clientcode", "accountcode", "insuredcode", "accountsourceid"];
const accountName = ["accountname", "clientname", "customername", "insuredname", "businessname", "namedinsured", "insured", "client", "customer"];
const sharedAliases: Record<string, string[]> = {
  external_id: ["id", "recordid", "sourceid", "legacyid", "externalid", "uniqueid", "sourcerecordid"],
  [CLIENT_NAME]: accountName,
  first_name: ["first", "firstname", "givenname", "insuredfirstname", "clientfirstname"],
  last_name: ["last", "lastname", "surname", "familyname", "insuredlastname", "clientlastname"],
  source_created_at: ["createdat", "created", "datecreated", "createddate", "entereddate"],
  source_author: ["author", "createdby", "enteredby", "user", "owner"],
  email: ["emailaddress", "mail"],
  phone: ["phonenumber", "telephone", "tel", "businessphone", "officephone", "workphone"],
  mobile: ["cell", "cellphone", "mobilephone"],
  website: ["url", "web", "homepage"],
  address: ["address1", "addressline1", "street", "streetaddress", "mailingaddress"],
  city: ["town"],
  state: ["st", "province", "region"],
  zip: ["zipcode", "postalcode", "postcode", "postal"],
  policy_number: ["policy", "policyno", "polnumber", "polno", "policynum"],
  policy_carrier: ["policycarrier"],
  policy_effective_date: ["policyeffective", "policyeffectivedate"],
};
const kindAliases: Record<ImportKind, Record<string, string[]>> = {
  accounts: {
    external_id: accountId,
    name: [...accountName, "company", "companyname", "fullname"],
    legal_name: ["legalentity", "legalentityname", "entityname"],
    dba: ["doingbusinessas", "tradename"],
    type: ["accounttype", "clienttype", "customertype", "entitytype", "commercialorpersonal", "personalorcommercial"],
    status: ["accountstatus", "clientstatus", "relationship"],
    industry: ["sector", "businesstype"],
    naics: ["naicscode"],
  },
  policies: {
    account_external_id: accountId,
    [CLIENT_NAME]: ["name"],
    line: ["lob", "lineofbusiness", "coverage", "coverageline", "policytype"],
    carrier: ["insurer", "company", "writingcompany", "carriername", "insurancecompany"],
    effective_date: ["effective", "effdate", "eff", "inception", "inceptiondate", "startdate", "policyeffectivedate"],
    expiration_date: ["expiration", "expdate", "exp", "expiry", "expirydate", "enddate", "policyexpirationdate"],
    billing: ["billtype", "billingtype", "billmethod", "billingmethod"],
    premium: ["writtenpremium", "premiumamount"],
    tax: ["taxes", "premiumtax", "surplustax"],
    fee: ["fees", "policyfee", "agencyfee"],
    commission_rate: ["commrate", "commissionpercent", "commissionpct", "commpct", "commissionrate"],
  },
  contacts: {
    account_external_id: accountId,
    [CLIENT_NAME]: ["company", "companyname", "organization"],
    external_id: ["contactid"],
    name: ["contactname", "fullname"],
    title: ["jobtitle", "position", "role"],
    primary: ["isprimary", "primarycontact", "main"],
    notes: ["note", "comments", "comment"],
  },
  exposures: {
    account_external_id: accountId,
    external_id: ["exposureid", "locationid", "vehicleid"],
    kind: ["type", "exposuretype", "category"],
    name: ["exposurename", "locationname", "description1"],
    description: ["details"],
    values_json: ["values", "valuesjson", "attributes"],
  },
  notes: {
    account_external_id: accountId,
    [CLIENT_NAME]: ["name"],
    external_id: ["noteid", "activityid"],
    body: ["note", "notes", "notetext", "text", "comment", "comments", "activity"],
    category: ["type", "activitytype", "notetype"],
    occurred_at: ["date", "activitydate", "notedate", "occurredon", "occurred"],
  },
  tasks: {
    account_external_id: accountId,
    [CLIENT_NAME]: ["name"],
    external_id: ["taskid", "activityid", "suspenseid"],
    title: ["subject", "task", "summary"],
    description: ["details", "notes", "note"],
    due_date: ["due", "dueon", "followupdate", "suspensedate"],
    priority: ["importance"],
  },
};

/** Fields a legacy column name may mean for this kind, the likeliest first. */
function meanings(kind: ImportKind, sourceHeader: string) {
  const key = normalize(sourceHeader);
  if (!key) return [];
  const fields = importFields(kind);
  // Of two names for one field, the likelier comes first in its list.
  return [
    (field: string) => [normalize(field), normalize(importFieldLabel(field))],
    (field: string) => kindAliases[kind][field] ?? [],
    (field: string) => sharedAliases[field] ?? [],
  ].flatMap((called, group) =>
    fields.flatMap((field) => {
      const at = called(field).indexOf(key);
      return at < 0 ? [] : [{ field, rank: group * 100 + at }];
    }),
  );
}
/** The field a legacy column name most likely means for this kind, if any. */
export const suggestImportField = (kind: ImportKind, sourceHeader: string): string | null =>
  meanings(kind, sourceHeader)[0]?.field ?? null;

/** "Type" can hold Personal and Commercial or Client and Prospect, so the words decide. */
function fieldByWords(field: ClientField, cells: string[]): ClientField | null {
  const says = (each: ClientField) => cells.some((cell) => clientWord(each, cell));
  if (says(field) || !cells.some(Boolean)) return field;
  const other = field === "type" ? "status" : "type";
  return says(other) ? other : field === "status" ? field : null;
}

/**
 * Suggest a mapping: each column whose name is recognized gets its field, the likeliest
 * claim wins so nothing is mapped twice, and everything else waits for a person.
 */
export function suggestImportMapping(
  kind: ImportKind,
  sourceHeaders: readonly string[],
  rows: readonly string[][] = [],
): ImportMapping {
  const claims = sourceHeaders.map((header, index) => {
    const [claim] = header === PROBLEM_COLUMN ? [] : meanings(kind, header);
    if (!claim || kind !== "accounts" || (claim.field !== "type" && claim.field !== "status"))
      return claim;
    // With a row for each policy, Status is the policy's.
    if (
      normalize(header) === "status" &&
      sourceHeaders.some((other) => suggestImportField("policies", other) === "policy_number")
    )
      return undefined;
    const field = fieldByWords(claim.field, rows.map((row) => row[index] ?? ""));
    // A column named Status comes before one that only reads like it.
    return field ? { field, rank: claim.rank + 1000 * Number(field !== claim.field) } : undefined;
  });
  return sourceHeaders.map((header, index) => {
    if (header === PROBLEM_COLUMN) return IGNORE_COLUMN;
    const claim = claims[index];
    const best = claims
      .filter((each) => each && each.field === claim?.field)
      .sort((a, b) => a!.rank - b!.rank)[0];
    return claim && claim === best ? claim.field : null;
  });
}

/** Skip mapping only if the file's headings and its client type/status values agree. */
export function isTemplateHeaders(
  kind: ImportKind,
  sourceHeaders: readonly string[],
  rows: readonly string[][] = [],
): boolean {
  const headers = sourceHeaders.map((header) => header.toLowerCase());
  const allowed = importHeaders[kind];
  return (
    headers.length > 0 &&
    new Set(headers).size === headers.length &&
    headers.every((header) => allowed.includes(header)) &&
    requiredImportHeaders[kind].every((header) => headers.includes(header)) &&
    headers.every((field, index) => {
      if (kind !== "accounts" || (field !== "type" && field !== "status")) return true;
      return rows.every((row) => !row[index] || clientWord(field, row[index]));
    })
  );
}

export interface ImportTable {
  headers: string[];
  rows: string[][];
}

/** Read a legacy export locally: a header row and its data rows, whatever their width. */
export function readImportTable(text: string): ImportTable {
  // Some systems put semicolons or tabs between the columns.
  const [first] = text.split("\n", 1);
  const separator = [",", ";", "\t"].find((each) => first.includes(each));
  const all = readCsvRows(text, { maxBytes: OFFLINE_IMPORT_MAX_BYTES, separator, blankRows: true });
  const written = all.filter((row) => row.some(Boolean));
  const [headers] = written;
  if (!headers) throw new Error("The CSV has no header row.");
  // Excel leaves out the empty cells at the end of 16 lines together, if all of them are.
  for (let from = 16; from < all.length; from += 16) {
    const lines = all.slice(from, from + 16).filter((line) => line.length > 1 && line.some(Boolean));
    // A lone short row can also mean a missing delimiter between two fields.
    if (lines.length > 1 && lines.every((line) => line.length === lines[0].length))
      for (const line of lines) while (line.length < headers.length) line.push("");
  }
  const rows = written.slice(1);
  if (!rows.length) throw new Error("The CSV has headers but no data rows.");
  if (rows.length > OFFLINE_IMPORT_MAX_ROWS)
    throw new Error(`Use a file with at most ${OFFLINE_IMPORT_MAX_ROWS.toLocaleString("en-US")} rows.`);
  return { headers, rows };
}

/** What a person sees for a column: its header, or its position when the header is blank. */
export function sourceColumnName(table: ImportTable, index: number): string {
  return table.headers[index] || `Column ${index + 1}`;
}

/** Whether these columns supply a field. A first and a last name together make a name. */
export const suppliedBy =
  (kind: ImportKind, columns: readonly (string | null)[]) => (field: string) =>
    columns.includes(field) ||
    (field === nameField(kind) && NAME_PARTS.some((part) => columns.includes(part)));

export interface ImportMappingCheck {
  /** Required template fields no column supplies. */
  missing: string[];
  /** Fields more than one column claims, with those column names. */
  duplicates: { target: string; columns: string[] }[];
  /** Columns nobody has mapped or explicitly ignored. */
  undecided: string[];
  mapped: number;
  ignored: number;
  /** No column gives the rows an ID, so the import makes one for each. */
  makesIds: boolean;
  ready: boolean;
}

export function checkImportMapping(
  kind: ImportKind,
  table: ImportTable,
  mapping: ImportMapping,
): ImportMappingCheck {
  const allowed = importFields(kind);
  const byTarget = new Map<string, string[]>();
  const undecided: string[] = [];
  let ignored = 0;
  table.headers.forEach((_, index) => {
    const choice = mapping[index] ?? null;
    const name = sourceColumnName(table, index);
    if (choice === IGNORE_COLUMN) ignored++;
    else if (choice === null || !allowed.includes(choice)) undecided.push(name);
    else byTarget.set(choice, [...(byTarget.get(choice) ?? []), name]);
  });
  const whose = clientFields(kind);
  const given = suppliedBy(kind, [...byTarget.keys()]);
  const missing = [
    ...(whose.length && !whose.some(given) ? [CLIENT_NAME] : []),
    ...neededFields(kind).filter((field) => !given(field)),
  ];
  const duplicates = [...byTarget]
    .filter(([, columns]) => columns.length > 1)
    .map(([target, columns]) => ({ target, columns }));
  return {
    missing,
    duplicates,
    undecided,
    mapped: [...byTarget.values()].reduce((sum, columns) => sum + columns.length, 0),
    ignored,
    makesIds: importHeaders[kind].includes("external_id") && !byTarget.has("external_id"),
    ready: !missing.length && !duplicates.length && !undecided.length,
  };
}

/** Plain sentences for what still blocks the mapping, in the order to fix them. */
export function describeMappingIssues(check: ImportMappingCheck): string[] {
  const issues: string[] = [];
  if (check.missing.length)
    issues.push(
      `Map a column to each required field: ${check.missing
        .map((field) =>
          field === CLIENT_NAME ? "Client name, or their ID in the old system" : importFieldLabel(field),
        )
        .join("; ")}.`,
    );
  for (const { target, columns } of check.duplicates)
    issues.push(`${importFieldLabel(target)} is chosen for ${columns.join(" and ")}; keep one.`);
  if (check.undecided.length)
    issues.push(`Choose a field or "Ignore" for ${check.undecided.join(", ")}.`);
  return issues;
}

export interface ImportPlanSummary {
  ready: number;
  existing: number;
  errors: number;
  premiumCents: number;
  rows: { line: number; status: string }[];
}

export interface ImportReconciliation {
  sourceRows: number;
  ready: number;
  existing: number;
  errors: number;
  /** Source rows the dry run did not account for exactly once (or rows it invented). */
  unaccounted: number;
  rowsBalanced: boolean;
  premium: {
    source: number;
    ready: number;
    existing: number;
    errors: number;
    unaccounted: number;
    /** The server's ready premium, to compare with the local sum. */
    reported: number;
    /** Rows with errors whose premium can't be read, so it is in none of these. */
    unread: number;
    balanced: boolean;
  } | null;
  balanced: boolean;
}

const cents = (value: unknown) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number) : 0;
};

/**
 * Compare what left the file with what the dry run reports: every source row must come
 * back exactly once as ready, existing or error, and for policy terms the source premium
 * must equal ready + existing + error premium, with the ready share matching the server.
 */
export function reconcileImportPlan(
  kind: ImportKind,
  rows: readonly { line: number; premiumCents?: number }[],
  plan: ImportPlanSummary,
): ImportReconciliation {
  const lines = new Set(rows.map((row) => row.line));
  const seen = new Map<number, string>();
  let invalid = 0;
  for (const row of plan.rows) {
    if (!lines.has(row.line) || seen.has(row.line)) invalid++;
    else seen.set(row.line, row.status);
  }
  const unaccounted = rows.length - seen.size + invalid;
  const rowsBalanced =
    unaccounted === 0 && plan.ready + plan.existing + plan.errors === rows.length &&
    plan.ready === plan.rows.filter((row) => row.status === "ready").length &&
    plan.existing === plan.rows.filter((row) => row.status === "existing").length &&
    plan.errors === plan.rows.filter((row) => row.status === "error").length;
  let premium: ImportReconciliation["premium"] = null;
  if (kind === "policies") {
    const totals = { source: 0, ready: 0, existing: 0, errors: 0, unaccounted: 0 };
    let unread = 0;
    rows.forEach((row) => {
      if (row.premiumCents === undefined) unread++;
      const value = cents(row.premiumCents);
      totals.source += value;
      const status = seen.get(row.line);
      if (status === "ready") totals.ready += value;
      else if (status === "existing") totals.existing += value;
      else if (status === "error") totals.errors += value;
      else totals.unaccounted += value;
    });
    const reported = cents(plan.premiumCents);
    premium = {
      ...totals,
      reported,
      unread,
      balanced:
        totals.unaccounted === 0 &&
        reported === totals.ready &&
        totals.ready + totals.existing + totals.errors === totals.source,
    };
  }
  return {
    sourceRows: rows.length,
    ready: plan.ready,
    existing: plan.existing,
    errors: plan.errors,
    unaccounted,
    rowsBalanced,
    premium,
    balanced: rowsBalanced && (premium?.balanced ?? true),
  };
}

/** The mapping as written into the downloaded reconciliation: source column → field. */
export function describeMapping(table: ImportTable, mapping: ImportMapping) {
  return table.headers.map((_, index) => ({
    column: sourceColumnName(table, index),
    field: mapping[index] === IGNORE_COLUMN ? "ignored" : (mapping[index] ?? "undecided"),
  }));
}
