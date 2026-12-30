import { formatCsvRow, readCsvRows, utf8ByteLength } from "./csv.js";

/** The browser matcher and the saved account index must read a name the same way. */
export function importNameKey(text: string) {
  return text
    .normalize("NFKD")
    .replace(/[\p{M}'’]/gu, "")
    .replaceAll("&", " and ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
export function importNameReadings(name: string) {
  const forms = [name, name.replace(/^([^,]+),([^,]+)$/, "$2 $1")];
  return [...new Set(forms.map(importNameKey).filter(Boolean))];
}
export function accountImportNames(account: {
  name: string;
  legalName: string;
  dba: string;
  generatedFromName?: string;
}) {
  return [account.name, account.legalName, account.dba, account.generatedFromName ?? ""]
    .filter(Boolean);
}

export const importKinds = [
  "accounts",
  "policies",
  "contacts",
  "exposures",
  "notes",
  "tasks",
] as const;
export type ImportKind = (typeof importKinds)[number];

export const OFFLINE_IMPORT_MAX_ROWS = 50_000;
export const OFFLINE_IMPORT_MAX_BYTES = 50 * 1024 * 1024;
export const REVIEWED_BATCH_MAX_ROWS = 250;
export const REVIEWED_BATCH_MAX_BYTES = 200_000;
/** Leaves headroom below the 300 KiB JSON API request limit for `{ input, fingerprint }`. */
export const REVIEWED_BATCH_MAX_JSON_BYTES = 280_000;

/** Resolve an untrusted string or DOM value to a known import kind. */
export function importKindFromValue(value: unknown): ImportKind | null {
  return importKinds.find((kind) => kind === value) ?? null;
}

const attributionHeaders = [
  "external_id",
  "account_external_id",
  "source_created_at",
  "source_author",
];
const addressHeaders = ["address", "city", "state", "zip"];
const policyLinkHeaders = [
  "policy_number",
  "policy_carrier",
  "policy_effective_date",
];
const contactHeaders = [
  ...attributionHeaders,
  "name",
  "title",
  "email",
  "phone",
  "mobile",
  "primary",
  ...addressHeaders,
  "notes",
];
const exposureHeaders = [
  ...attributionHeaders,
  "kind",
  "name",
  ...addressHeaders,
  "description",
  "values_json",
];
const noteHeaders = [
  ...attributionHeaders,
  ...policyLinkHeaders,
  "body",
  "category",
  "occurred_at",
];
const taskHeaders = [
  ...attributionHeaders,
  ...policyLinkHeaders,
  "title",
  "description",
  "due_date",
  "priority",
];
const accountHeaders = [
  "external_id",
  "name",
  "legal_name",
  "dba",
  // Optional: person or business. Blank means business.
  "type",
  "status",
  "industry",
  "naics",
  "email",
  "phone",
  "website",
  "address",
  "city",
  "state",
  "zip",
  // Optional. The OpenAMS sign-in emails of the account's team.
  "service_owner_email",
  "producer_email",
];
const policyHeaders = [
  "account_external_id",
  "policy_number",
  "line",
  "carrier",
  "effective_date",
  "expiration_date",
  "billing",
  "premium",
  "tax",
  "fee",
  "commission_rate",
  // Optional. The OpenAMS sign-in email of the term's producer.
  "producer_email",
];

export const importHeaders: Record<ImportKind, readonly string[]> = {
  accounts: accountHeaders,
  policies: policyHeaders,
  contacts: contactHeaders,
  exposures: exposureHeaders,
  notes: noteHeaders,
  tasks: taskHeaders,
};

export const requiredImportHeaders: Record<ImportKind, readonly string[]> = {
  accounts: ["external_id", "name"],
  policies: [
    "account_external_id",
    "policy_number",
    "line",
    "carrier",
    "effective_date",
    "expiration_date",
    "premium",
  ],
  contacts: ["external_id", "account_external_id", "name"],
  exposures: ["external_id", "account_external_id", "kind", "name"],
  notes: ["external_id", "account_external_id", "body", "occurred_at"],
  tasks: ["external_id", "account_external_id", "title", "due_date"],
};

export const importTemplates: Record<ImportKind, string> = {
  accounts:
    accountHeaders.join(",") +
    "\nexample-001,Example Manufacturing,Example Manufacturing LLC,,business,active,Manufacturing,332710,office@example.test,555-0100,,100 Example Way,Columbus,OH,43215,,\n",
  policies:
    policyHeaders.join(",") +
    "\nexample-001,EXAMPLE-GL-001,General liability,Example Mutual,2026-01-01,2027-01-01,direct,12500,0,0,15,\n",
  contacts:
    contactHeaders.join(",") +
    "\ncontact-001,example-001,2025-01-10T15:00:00Z,Previous team,Jordan Example,Office manager,jordan@example.test,555-0101,,true,100 Example Way,Columbus,OH,43215,Primary renewal contact\n",
  exposures:
    exposureHeaders.join(",") +
    '\nlocation-001,example-001,2025-01-10T15:00:00Z,Previous team,location,Main workshop,100 Example Way,Columbus,OH,43215,Manufacturing operations,"{""squareFeet"":5000}"\n',
  notes:
    noteHeaders.join(",") +
    "\nnote-001,example-001,2025-01-10T15:00:00Z,Previous team,,,,Discussed renewal exposures,call,2025-01-10T15:00:00Z\n",
  tasks:
    taskHeaders.join(",") +
    "\ntask-001,example-001,2026-11-01T15:00:00Z,Previous team,,,,Request updated payroll,Confirm figures with office manager,2026-12-01,normal\n",
};

/**
 * One data row as the import receives it, from its cells by template header. Throws the
 * rule a cell breaks, never the cell.
 */
export function parseImportRow(
  kind: ImportKind,
  r: Readonly<Record<string, string>>,
): Record<string, unknown> {
  if (kind === "accounts")
    return {
      externalId: r.external_id,
      name: r.name,
      legalName: r.legal_name || "",
      dba: r.dba || "",
      status: r.status || "prospect",
      industry: r.industry || "",
      naics: r.naics || "",
      email: r.email || "",
      phone: r.phone || "",
      website: r.website || "",
      address: {
        line1: r.address || "",
        city: r.city || "",
        state: r.state || "",
        postalCode: r.zip || "",
        country: "US",
      },
      // Only when supplied, so a file without these columns reads as before.
      ...(r.type && { type: r.type }),
      ...(r.service_owner_email && {
        serviceOwnerEmail: r.service_owner_email,
      }),
      ...(r.producer_email && { producerEmail: r.producer_email }),
    };
  if (kind !== "policies") {
    const common = {
      externalId: r.external_id,
      accountExternalId: r.account_external_id,
      sourceCreatedAt: r.source_created_at || null,
      sourceAuthor: r.source_author || "",
    };
    const address = {
      line1: r.address || "",
      city: r.city || "",
      state: r.state || "",
      postalCode: r.zip || "",
      country: "US",
    };
    const policy = {
      policyNumber: r.policy_number || "",
      policyCarrier: r.policy_carrier || "",
      policyEffectiveDate: r.policy_effective_date || "",
    };
    if (kind === "contacts") {
      if (r.primary && !["true", "false"].includes(r.primary.toLowerCase()))
        throw new Error("primary must be true or false.");
      return {
        ...common,
        name: r.name,
        title: r.title || "",
        email: r.email || "",
        phone: r.phone || "",
        mobile: r.mobile || "",
        primary: r.primary?.toLowerCase() === "true",
        address,
        notes: r.notes || "",
      };
    }
    if (kind === "exposures") {
      let values: unknown;
      try {
        values = JSON.parse(r.values_json || "{}");
      } catch {
        throw new Error("values_json must contain a valid JSON object.");
      }
      if (!values || typeof values !== "object" || Array.isArray(values))
        throw new Error("values_json must contain a JSON object.");
      return {
        ...common,
        kind: r.kind,
        name: r.name,
        address,
        description: r.description || "",
        values,
      };
    }
    if (kind === "notes")
      return {
        ...common,
        ...policy,
        body: r.body,
        category: r.category || "note",
        occurredAt: r.occurred_at,
      };
    return {
      ...common,
      ...policy,
      title: r.title,
      description: r.description || "",
      dueDate: r.due_date,
      priority: r.priority || "normal",
    };
  }
  const decimal = (key: string) => {
    if (key === "premium" && !r[key])
      throw new Error(
        "premium is required. Enter 0 only for a zero-premium term.",
      );
    const raw = r[key] || "0";
    if (!/^-?\d+(\.\d{1,2})?$/.test(raw))
      throw new Error(
        `${key} must be a plain number with at most two decimal places, without currency symbols.`,
      );
    return Math.round(Number(raw) * 100);
  };
  return {
    accountExternalId: r.account_external_id,
    number: r.policy_number,
    line: r.line,
    carrier: r.carrier,
    effectiveDate: r.effective_date,
    expirationDate: r.expiration_date,
    billing: r.billing || "direct",
    premiumCents: decimal("premium"),
    taxCents: decimal("tax"),
    feeCents: decimal("fee"),
    commissionBps: decimal("commission_rate"),
    ...(r.producer_email && { producerEmail: r.producer_email }),
  };
}

export function parseImportCsv(
  text: string,
  kind: ImportKind,
  options?: { maxRows?: number; maxBytes?: number },
): Record<string, unknown>[] {
  const rows = readCsvRows(
    text,
    options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : undefined,
  );
  const headers = rows.shift()?.map((value) => value.toLowerCase());
  const allowed = importHeaders[kind];
  const required = requiredImportHeaders[kind];
  if (
    !headers ||
    new Set(headers).size !== headers.length ||
    headers.some((header) => !allowed.includes(header)) ||
    required.some((header) => !headers.includes(header))
  )
    throw new Error(
      `Use the ${kind} template headers. Required: ${required.join(", ")}.`,
    );
  const maxRows = options?.maxRows ?? REVIEWED_BATCH_MAX_ROWS;
  if (!rows.length)
    throw new Error(
      options?.maxRows === undefined
        ? "Use between 1 and 250 records per import."
        : "The CSV has headers but no data rows.",
    );
  if (rows.length > maxRows)
    throw new Error(
      options?.maxRows === undefined
        ? "Use between 1 and 250 records per import."
        : `Use at most ${maxRows} records per offline check.`,
    );
  return rows.map((values, index) => {
    if (values.length !== headers.length)
      throw new Error(
        `Row ${index + 2} has ${values.length} fields; expected ${headers.length}.`,
      );
    try {
      return parseImportRow(
        kind,
        Object.fromEntries(headers.map((header, i) => [header, values[i]])),
      );
    } catch (error) {
      throw new Error(`Row ${index + 2}: ${(error as Error).message}`);
    }
  });
}

/**
 * Split a valid multi-hundred-row CSV into reviewed batches that each respect
 * OpenAMS's 250-row and 200,000 UTF-8-byte file limits plus the 300 KiB JSON API limit.
 */
export function splitImportCsvBatches(
  text: string,
  kind: ImportKind,
  options?: {
    maxRowsPerBatch?: number;
    maxBytesPerBatch?: number;
    maxJsonBytesPerBatch?: number;
  },
): string[] {
  const maxRowsPerBatch = options?.maxRowsPerBatch ?? REVIEWED_BATCH_MAX_ROWS;
  const maxBytesPerBatch =
    options?.maxBytesPerBatch ?? REVIEWED_BATCH_MAX_BYTES;
  const maxJsonBytesPerBatch =
    options?.maxJsonBytesPerBatch ?? REVIEWED_BATCH_MAX_JSON_BYTES;
  const parsedRows = parseImportCsv(text, kind, {
    maxRows: OFFLINE_IMPORT_MAX_ROWS,
    maxBytes: OFFLINE_IMPORT_MAX_BYTES,
  });
  const raw = readCsvRows(text, { maxBytes: OFFLINE_IMPORT_MAX_BYTES });
  const headerLine = formatCsvRow(raw[0].map((value) => value.toLowerCase()));
  const headerBytes = utf8ByteLength(headerLine) + 1;
  const batches: string[] = [];
  let lines = [headerLine];
  let csvBytes = headerBytes;
  let jsonBytes = 2; // "[]"
  let count = 0;
  for (let i = 1; i < raw.length; i++) {
    const rowLine = formatCsvRow(raw[i]);
    const rowCsvBytes = utf8ByteLength(rowLine) + 1;
    const rowJsonBytes = utf8ByteLength(JSON.stringify(parsedRows[i - 1])) + 1;
    if (
      headerBytes + rowCsvBytes > maxBytesPerBatch ||
      2 + rowJsonBytes > maxJsonBytesPerBatch
    )
      throw new Error(
        `Row ${i + 1} exceeds the ${Math.round(maxBytesPerBatch / 1000)} KB single-batch limit.`,
      );
    if (
      count >= maxRowsPerBatch ||
      csvBytes + rowCsvBytes > maxBytesPerBatch ||
      jsonBytes + rowJsonBytes > maxJsonBytesPerBatch
    ) {
      batches.push(lines.join("\n") + "\n");
      lines = [headerLine];
      csvBytes = headerBytes;
      jsonBytes = 2;
      count = 0;
    }
    lines.push(rowLine);
    csvBytes += rowCsvBytes;
    jsonBytes += rowJsonBytes;
    count++;
  }
  if (count > 0) batches.push(lines.join("\n") + "\n");
  return batches;
}
