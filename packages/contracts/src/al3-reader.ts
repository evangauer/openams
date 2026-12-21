export class Al3Error extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const unsupported = () =>
  new Al3Error(
    422,
    "unsupported_al3",
    "This file is incomplete or uses an unsupported AL3 layout. Review the original separately.",
  );

export type Transaction = {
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

export type Al3Group = { code: string; text: string };
/** A transaction with its own groups and those that open its message. */
export type Al3Detail = Transaction & {
  groups: Al3Group[];
  header: Al3Group[];
};

export function readTransactions(bytes: Uint8Array): Transaction[] {
  return scan(bytes, false);
}
/** The same framing checks, keeping each group's text for a layout to read. */
export function readGroups(bytes: Uint8Array): Al3Detail[] {
  return scan(bytes, true) as Al3Detail[];
}

function scan(bytes: Uint8Array, keep: boolean): Transaction[] {
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw unsupported();
  const rows: Transaction[] = [];
  let message = 0,
    transaction = 0,
    groups = 0;
  let inside = false,
    hasPolicy = false;
  let current: (Transaction & Partial<Al3Detail>) | undefined;
  let opening: Al3Group[] = [];
  for (let offset = 0; offset < bytes.length;) {
    if (++groups > 50000) throw unsupported();
    const header = String.fromCharCode(...bytes.subarray(offset, offset + 7));
    if (!/^[0-9][A-Z0-9]{3}[0-9]{3}$/.test(header)) throw unsupported();
    const code = header.slice(0, 4);
    const size = Number(header.slice(4));
    if (size < 10 || offset + size > bytes.length) throw unsupported();
    const group = bytes.subarray(offset, offset + size);
    for (const byte of group) if (byte < 32 || byte > 126) throw unsupported();
    offset += size;
    if (bytes[offset] === 13) offset++;
    if (bytes[offset] === 10) offset++;
    const kept = keep
      ? { code, text: String.fromCharCode(...group) }
      : undefined;
    if (code === "1MHG") {
      if (inside) throw unsupported();
      inside = true;
      message++;
      transaction = 0;
      opening = kept ? [kept] : [];
    } else if (!inside) {
      throw unsupported();
    } else if (code === "2TRG") {
      if (rows.length >= 250) throw unsupported();
      current = {
        message,
        transaction: ++transaction,
        number: null,
        issue: "No policy group",
        ...(kept && { groups: [kept], header: opening }),
      };
      rows.push(current);
      hasPolicy = false;
    } else if (code === "3MTG") {
      if (!current) throw unsupported();
      inside = false;
      current = undefined;
    } else if (kept && code !== "5BPI") {
      (current?.groups ?? opening).push(kept);
    } else if (code === "5BPI") {
      if (kept) current?.groups?.push(kept);
      if (!current) throw unsupported();
      current.number = hasPolicy
        ? null
        : policyHint(String.fromCharCode(...group));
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

// Keep identifiers out of the portable check's display and session state.
export function summarizeAl3(bytes: Uint8Array) {
  const rows = readTransactions(bytes);
  const hints = rows.filter((row) => row.number !== null).length;
  return {
    bytes: bytes.length,
    messages: rows[rows.length - 1].message,
    transactions: rows.length,
    hints,
    unresolved: rows.length - hints,
  };
}
