import { AmsId, AmsKindSchema } from "@openams/contracts";
import { importKinds } from "./import-csv";
import { canReviewMigration } from "./migration-model";
import type { AgencySession, Book } from "./model";

const kinds = [...importKinds, "documents"] as const;
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (k) =>
        Object.hasOwn(b, k) &&
        same(
          (a as Record<string, unknown>)[k],
          (b as Record<string, unknown>)[k],
        ),
    )
  );
}

// Use the already scoped workspace as the reference. File content can never
// select the agency, provide record navigation targets or change any records.
export function compareMigrationExport(
  book: Book,
  session: AgencySession,
  text: string,
) {
  if (!canReviewMigration(session.actor.role))
    throw new Error("Administrator or manager access required.");
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Choose a valid agency JSON export.");
  }
  if (
    data?.schemaVersion !== 1 ||
    !Array.isArray(data.records) ||
    data.records.length > 1_000_000
  )
    throw new Error("Use the versioned JSON file from Export agency records.");
  if (data.workspaceId !== session.actor.tenantId)
    throw new Error("This export belongs to a different workspace.");
  const seen = new Set<string>();
  const records = new Map<string, Map<string, { revision: number }>>();
  for (const record of data.records) {
    if (
      !AmsKindSchema.safeParse(record?.kind).success ||
      !AmsId.safeParse(record.id).success ||
      typeof record.version !== "string" ||
      !Number.isSafeInteger(record.revision) ||
      record.revision < 1 ||
      !(
        record.archivedAt === null ||
        (typeof record.archivedAt === "string" &&
          Number.isFinite(Date.parse(record.archivedAt)))
      ) ||
      !record.data ||
      typeof record.data !== "object" ||
      Array.isArray(record.data)
    )
      throw new Error("The export contains an invalid record.");
    const id = record.kind + "/" + record.id;
    if (seen.has(id))
      throw new Error("The export contains duplicate record IDs.");
    seen.add(id);
    if (
      !kinds.includes(record.kind) ||
      (record.archivedAt && record.kind !== "accounts")
    )
      continue;
    const group =
      records.get(record.kind) ?? new Map<string, { revision: number }>();
    group.set(record.id, record);
    records.set(record.kind, group);
  }
  return kinds.map((kind) => {
    if (!book[kind])
      throw new Error("Refresh the workspace to load all migration records.");
    const current =
      kind === "accounts"
        ? [...book[kind], ...(book.archivedAccounts ?? [])]
        : book[kind];
    const entries =
      records.get(kind) ?? new Map<string, { revision: number }>();
    const differences: {
      id: string;
      result: "Missing from export" | "Changed" | "Export only";
      current?: number;
      exported?: number;
    }[] = [];
    const exported = entries.size;
    let missing = 0,
      changed = 0;
    for (const row of current) {
      const prior = entries.get(row.id);
      if (!prior) {
        missing++;
        differences.push({
          id: row.id,
          result: "Missing from export",
          current: row.revision,
        });
      } else if (!same(row, prior)) {
        changed++;
        differences.push({
          id: row.id,
          result: "Changed",
          current: row.revision,
          exported: prior.revision,
        });
      }
      entries.delete(row.id);
    }
    for (const [id, prior] of entries)
      differences.push({ id, result: "Export only", exported: prior.revision });
    return {
      differences,
      kind,
      current: current.length,
      exported,
      missing,
      changed,
      extra: entries.size,
    };
  });
}

export function exportDifferenceRows(
  groups: ReturnType<typeof compareMigrationExport>,
) {
  return [
    ["Type", "Record ID", "Result", "Workspace revision", "Exported revision"],
    ...groups.flatMap((group) =>
      group.differences.map((d) => [
        group.kind,
        d.id,
        d.result,
        d.current,
        d.exported,
      ]),
    ),
  ];
}
