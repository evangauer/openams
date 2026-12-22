import {
  importKinds,
  parseImportCsv,
  readCsvRows,
  OFFLINE_IMPORT_MAX_BYTES,
  OFFLINE_IMPORT_MAX_ROWS,
} from "./import-csv";

export const migrationKinds = [...importKinds, "owners", "documents"] as const;
export type MigrationKind = (typeof migrationKinds)[number];
export interface MigrationFile {
  kind: MigrationKind;
  name: string;
  rows: Record<string, unknown>[];
  /** Each row's number in the file, when some rows were left out. */
  lines?: number[];
}
export const inventoryHeaders = {
  owners: ["account_external_id", "service_owner_email", "producer_email"],
  documents: [
    "account_external_id",
    "name",
    "bytes",
    "sha256",
    "policy_number",
    "policy_carrier",
    "policy_effective_date",
  ],
};

function inventory(kind: "owners" | "documents", text: string) {
  const rows = readCsvRows(text, { maxBytes: OFFLINE_IMPORT_MAX_BYTES });
  const headers = rows.shift()?.map((h) => h.toLowerCase());
  const fields = inventoryHeaders[kind];
  if (
    !headers ||
    headers.join(",") !== fields.join(",") ||
    headers.length !== fields.length
  )
    throw new Error(
      "Use the " + kind + " inventory template headers in order.",
    );
  if (!rows.length) throw new Error("No inventory rows found.");
  return rows.map((cells, i) => {
    const [accountExternalId, ...values] = cells;
    if (!accountExternalId || cells.length !== fields.length)
      throw new Error(`Row ${i + 2} needs an account ID and all columns.`);
    if (kind === "owners") {
      const [serviceOwner, producer] = values.map((s) => s.toLowerCase());
      if (
        !serviceOwner ||
        [serviceOwner, producer].some(
          (email) => email && !/^[^\s@]+@[^\s@]+$/.test(email),
        )
      )
        throw new Error(
          `Row ${i + 2} needs a service owner email and an optional producer email.`,
        );
      return { accountExternalId, serviceOwner, producer };
    }
    const [name, size, hash, policyNumber, policyCarrier, policyEffectiveDate] =
      values;
    const links = [policyNumber, policyCarrier, policyEffectiveDate].filter(
      Boolean,
    ).length;
    if (
      !name ||
      !/^[1-9]\d*$/.test(size) ||
      !Number.isSafeInteger(Number(size)) ||
      !/^[a-f0-9]{64}$/i.test(hash) ||
      (links !== 0 && links !== 3)
    )
      throw new Error(
        `Row ${i + 2} needs a name, positive byte count, SHA-256 and either all or none of the policy fields.`,
      );
    return {
      accountExternalId,
      name,
      bytes: Number(size),
      sha256: hash.toLowerCase(),
      policyNumber,
      policyCarrier,
      policyEffectiveDate,
    };
  });
}

export function migrationFile(name: string, text: string): MigrationFile {
  const base = name.toLowerCase().replace(/(?:\.batch-\d+)?\.csv$/, "");
  const kind = migrationKinds.find((k) => k === base);
  if (!kind || !/\.csv$/i.test(name))
    throw new Error(
      "Use a template filename such as accounts.csv or policies.batch-001.csv.",
    );
  const rows =
    kind === "owners" || kind === "documents"
      ? inventory(kind, text)
      : parseImportCsv(text, kind, {
          maxBytes: OFFLINE_IMPORT_MAX_BYTES,
          maxRows: OFFLINE_IMPORT_MAX_ROWS,
        });
  if (kind === "policies")
    rows.forEach((raw, i) => {
      const amount = Number((raw as Record<string, unknown>).premiumCents);
      if (
        !Number.isSafeInteger(amount) ||
        amount < 0 ||
        amount > 100_000_000_000
      )
        throw new Error(`Row ${i + 2} needs a valid premium.`);
    });
  return { name, kind, rows };
}

export async function readMigrationFiles(files: File[]) {
  if (
    !files.length ||
    files.reduce((n, f) => n + f.size, 0) > OFFLINE_IMPORT_MAX_BYTES
  )
    throw new Error("Select CSV files totaling at most 50 MB.");
  const result: MigrationFile[] = [];
  let count = 0;
  const names = new Set<string>();
  for (const file of files) {
    if (names.has(file.name.toLowerCase()))
      throw new Error("Each file must have a distinct name.");
    names.add(file.name.toLowerCase());
    let batch;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      batch = migrationFile(file.name, text);
    } catch (e) {
      throw new Error(
        file.name +
          " · " +
          (e instanceof Error ? e.message : "Use a readable UTF-8 CSV."),
      );
    }
    count += batch.rows.length;
    if (count > OFFLINE_IMPORT_MAX_ROWS)
      throw new Error("Select at most 50,000 source rows per comparison.");
    result.push(batch);
  }
  return result;
}
