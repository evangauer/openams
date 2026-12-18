// Guided CSV migration: match the columns of an arbitrary legacy export to one of the six
// OpenAMS import templates, entirely in the browser. Nothing here sends data anywhere; the
// mapped rows go through the same parseImportCsv as a template file, and only an explicit
// "Validate" sends them to the dry run.
import {
  formatCsvRow,
  importHeaders,
  requiredImportHeaders,
  REVIEWED_BATCH_MAX_ROWS,
  parseImportCsv,
  readCsvRows,
  type ImportKind,
} from "./import-csv";

/** A source column the agency has chosen to leave behind. */
export const IGNORE_COLUMN = "__ignore__";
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

export { requiredImportHeaders };

const fieldLabels: Record<string, string> = {
  external_id: "Source record ID",
  account_external_id: "Account source ID",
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
const accountId = ["clientid", "customerid", "accountid", "insuredid", "clientnumber", "customernumber", "accountnumber", "clientcode", "accountcode", "insuredcode"];
const sharedAliases: Record<string, string[]> = {
  external_id: ["id", "recordid", "sourceid", "legacyid", "externalid", "uniqueid"],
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
    name: ["accountname", "clientname", "customername", "insured", "insuredname", "businessname", "namedinsured"],
    legal_name: ["legalentity", "legalentityname", "entityname"],
    dba: ["doingbusinessas", "tradename"],
    status: ["accountstatus", "clientstatus"],
    industry: ["sector", "businesstype"],
    naics: ["naicscode"],
  },
  policies: {
    account_external_id: accountId,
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
    external_id: ["noteid", "activityid"],
    body: ["note", "notes", "notetext", "text", "comment", "comments", "activity"],
    category: ["type", "activitytype", "notetype"],
    occurred_at: ["date", "activitydate", "notedate", "occurredon", "occurred"],
  },
  tasks: {
    account_external_id: accountId,
    external_id: ["taskid", "activityid", "suspenseid"],
    title: ["subject", "task", "summary"],
    description: ["details", "notes", "note"],
    due_date: ["due", "dueon", "followupdate", "suspensedate"],
    priority: ["importance"],
  },
};

/** The template header a legacy column name most likely means for this kind, if any. */
export function suggestImportField(kind: ImportKind, sourceHeader: string): string | null {
  const key = normalize(sourceHeader);
  if (!key) return null;
  const allowed = importHeaders[kind];
  const exact = allowed.find((header) => normalize(header) === key);
  if (exact) return exact;
  const aliases = kindAliases[kind];
  for (const header of allowed)
    if (aliases[header]?.includes(key)) return header;
  for (const header of allowed)
    if (!aliases[header] && sharedAliases[header]?.includes(key)) return header;
  return null;
}

/**
 * Suggest a mapping: each column whose name is recognized gets its field, the first
 * claim wins so nothing is mapped twice, and everything else waits for a person.
 */
export function suggestImportMapping(kind: ImportKind, sourceHeaders: readonly string[]): ImportMapping {
  const claimed = new Set<string>();
  return sourceHeaders.map((header) => {
    const target = suggestImportField(kind, header);
    if (!target || claimed.has(target)) return null;
    claimed.add(target);
    return target;
  });
}

/** True when the file already uses the template headers, so no mapping step is needed. */
export function isTemplateHeaders(kind: ImportKind, sourceHeaders: readonly string[]): boolean {
  const headers = sourceHeaders.map((header) => header.toLowerCase());
  const allowed = importHeaders[kind];
  return (
    headers.length > 0 &&
    new Set(headers).size === headers.length &&
    headers.every((header) => allowed.includes(header)) &&
    requiredImportHeaders[kind].every((header) => headers.includes(header))
  );
}

export interface ImportTable {
  headers: string[];
  rows: string[][];
}

/** Read a legacy export locally: a header row and same-width data rows. */
export function readImportTable(text: string): ImportTable {
  const all = readCsvRows(text);
  const headers = all.shift();
  if (!headers || !headers.some(Boolean)) throw new Error("The CSV has no header row.");
  if (!all.length) throw new Error("The CSV has headers but no data rows.");
  if (all.length > REVIEWED_BATCH_MAX_ROWS)
    throw new Error("Use up to 250 rows per batch. Split larger files with the offline import checker.");
  all.forEach((values, index) => {
    if (values.length !== headers.length)
      throw new Error(`Row ${index + 2} has ${values.length} fields; expected ${headers.length}.`);
  });
  return { headers, rows: all };
}

/** What a person sees for a column: its header, or its position when the header is blank. */
export function sourceColumnName(table: ImportTable, index: number): string {
  return table.headers[index] || `Column ${index + 1}`;
}

export interface ImportMappingCheck {
  /** Required template fields no column supplies. */
  missing: string[];
  /** Fields more than one column claims, with those column names. */
  duplicates: { target: string; columns: string[] }[];
  /** Columns nobody has mapped or explicitly ignored. */
  undecided: string[];
  mapped: number;
  ignored: number;
  ready: boolean;
}

export function checkImportMapping(
  kind: ImportKind,
  table: ImportTable,
  mapping: ImportMapping,
): ImportMappingCheck {
  const allowed = importHeaders[kind];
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
  const missing = requiredImportHeaders[kind].filter((header) => !byTarget.has(header));
  const duplicates = [...byTarget]
    .filter(([, columns]) => columns.length > 1)
    .map(([target, columns]) => ({ target, columns }));
  return {
    missing,
    duplicates,
    undecided,
    mapped: [...byTarget.values()].reduce((sum, columns) => sum + columns.length, 0),
    ignored,
    ready: !missing.length && !duplicates.length && !undecided.length,
  };
}

/** Plain sentences for what still blocks the mapping, in the order to fix them. */
export function describeMappingIssues(check: ImportMappingCheck): string[] {
  const issues: string[] = [];
  if (check.missing.length)
    issues.push(`Map a column to each required field: ${check.missing.map(importFieldLabel).join(", ")}.`);
  for (const { target, columns } of check.duplicates)
    issues.push(`${importFieldLabel(target)} is chosen for ${columns.join(" and ")}; keep one.`);
  if (check.undecided.length)
    issues.push(`Choose a field or "Ignore" for ${check.undecided.join(", ")}.`);
  return issues;
}

/** Rewrite the mapped columns as a template CSV (ignored columns are dropped). */
export function mappedTemplateCsv(table: ImportTable, mapping: ImportMapping): string {
  const keep = table.headers.flatMap((_, index) => {
    const choice = mapping[index];
    return choice && choice !== IGNORE_COLUMN ? [index] : [];
  });
  return [
    formatCsvRow(keep.map((index) => mapping[index] as string)),
    ...table.rows.map((row, i) => {
      const cells = keep.map((index) => row[index] ?? "");
      if (!cells.some(Boolean))
        throw new Error(`Row ${i + 2} has no data in the mapped columns. Review the ignored fields.`);
      return formatCsvRow(cells);
    }),
  ].join("\n") + "\n";
}

/**
 * The rows the dry run receives. A file in template form is parsed exactly as before;
 * anything else must have a complete mapping first.
 */
export function importRowsFromTable(
  kind: ImportKind,
  text: string,
  table: ImportTable,
  mapping: ImportMapping,
): Record<string, unknown>[] {
  if (isTemplateHeaders(kind, table.headers)) return parseImportCsv(text, kind);
  const check = checkImportMapping(kind, table, mapping);
  if (!check.ready) throw new Error(describeMappingIssues(check).join(" "));
  return parseImportCsv(mappedTemplateCsv(table, mapping), kind);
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
  rows: readonly Record<string, unknown>[],
  plan: ImportPlanSummary,
): ImportReconciliation {
  const seen = new Map<number, string>();
  let invalid = 0;
  for (const row of plan.rows) {
    const index = row.line - 2;
    if (!Number.isInteger(index) || index < 0 || index >= rows.length || seen.has(row.line)) invalid++;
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
    rows.forEach((row, index) => {
      const value = cents(row.premiumCents);
      totals.source += value;
      const status = seen.get(index + 2);
      if (status === "ready") totals.ready += value;
      else if (status === "existing") totals.existing += value;
      else if (status === "error") totals.errors += value;
      else totals.unaccounted += value;
    });
    const reported = cents(plan.premiumCents);
    premium = {
      ...totals,
      reported,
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
