import type { AmsRecord } from "@openams/contracts";
import { AmsError, type AmsRepository } from "./repository.js";

const unsupported = () =>
  new AmsError(
    422,
    "unsupported_al3",
    "This file is incomplete or uses an unsupported AL3 layout. Review the original separately.",
  );

type Transaction = {
  message: number;
  transaction: number;
  number: string | null;
  issue: string | null;
};

// Pilot profile only. Read by byte count, never by searching the payload for
// group names. Expose no address, free text, or message header credentials.
function policyHint(group: string): string | null {
  if (
    group.length !== 285 ||
    !/^5BPI285[ 0-9]{3}F1[0-9]{4}5BISB1[0-9]{4} {4}/.test(group)
  )
    return null;
  const number = group.slice(30, 55).trim();
  return /^[A-Za-z0-9][A-Za-z0-9 ./_-]*$/.test(number) ? number : null;
}

export function readTransactions(bytes: Buffer): Transaction[] {
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw unsupported();
  const rows: Transaction[] = [];
  let message = 0,
    transaction = 0,
    groups = 0;
  let inside = false,
    hasPolicy = false;
  let current: Transaction | undefined;
  for (let offset = 0; offset < bytes.length;) {
    if (++groups > 50000) throw unsupported();
    const header = bytes.toString("latin1", offset, offset + 7);
    if (!/^[0-9][A-Z0-9]{3}[0-9]{3}$/.test(header)) throw unsupported();
    const code = header.slice(0, 4);
    const size = Number(header.slice(4));
    if (size < 10 || offset + size > bytes.length) throw unsupported();
    const group = bytes.toString("latin1", offset, offset + size);
    if (/[^\x20-\x7e]/.test(group)) throw unsupported();
    offset += size;
    if (bytes[offset] === 13) offset++;
    if (bytes[offset] === 10) offset++;
    if (code === "1MHG") {
      if (inside) throw unsupported();
      inside = true;
      message++;
      transaction = 0;
    } else if (!inside) {
      throw unsupported();
    } else if (code === "2TRG") {
      if (rows.length >= 250) throw unsupported();
      current = {
        message,
        transaction: ++transaction,
        number: null,
        issue: "No policy group",
      };
      rows.push(current);
      hasPolicy = false;
    } else if (code === "3MTG") {
      if (!current) throw unsupported();
      inside = false;
      current = undefined;
    } else if (code === "5BPI") {
      if (!current) throw unsupported();
      current.number = hasPolicy ? null : policyHint(group);
      current.issue = hasPolicy
        ? "Multiple policy groups"
        : current.number
          ? null
          : "Unsupported policy layout or number";
      hasPolicy = true;
    }
  }
  if (inside || !rows.length) throw unsupported();
  return rows;
}

// Match conservatively. A repeated number can belong to multiple terms or
// carriers. Never choose the first result or claim uniqueness on a partial scan.
export async function previewAl3(
  bytes: Buffer,
  repo: AmsRepository,
  tenant: string,
) {
  const rows = readTransactions(bytes);
  const candidates = new Map<string, AmsRecord<"policies"> | null>();
  const wanted = new Set(
    rows.flatMap((row) => (row.number ? [row.number] : [])),
  );
  let cursor: string | undefined;
  if (wanted.size) {
    for (let page = 0; page < 10; page++) {
      const result = await repo.list(tenant, "policies", {
        limit: 100,
        includeArchived: "false",
        cursor,
      });
      for (const record of result.items) {
        const number = record.data.number;
        if (!record.archivedAt && wanted.has(number))
          candidates.set(number, candidates.has(number) ? null : record);
      }
      cursor = result.nextCursor ?? undefined;
      if (!cursor) break;
    }
  }
  return {
    rows: rows.map((row) => {
      const match = row.number && candidates.get(row.number);
      if (!row.number || cursor || !match) {
        const issue =
          row.issue ??
          (cursor
            ? "Policy search incomplete"
            : match === null
              ? "Multiple policy terms"
              : "No matching policy number");
        return { ...row, issue, candidate: null };
      }
      const { carrier, effectiveDate, expirationDate, status } = match.data;
      return {
        ...row,
        candidate: { carrier, effectiveDate, expirationDate, status },
      };
    }),
  };
}
