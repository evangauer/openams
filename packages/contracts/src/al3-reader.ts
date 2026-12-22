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
/** The most transactions read from one file, and the highest position in one. */
export const transactionLimit = 10_000;
const GROUP_LIMIT = 1_000_000;

export type Transaction = {
  message: number;
  transaction: number;
  number: string | null;
  issue: string | null;
  /**
   * Set where the file could not be followed. What came before in this transaction
   * may be incomplete, and other transactions may be missing after it.
   */
  lost?: string;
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

export type Al3Group = {
  code: string;
  text: string;
  /** Holds a character outside plain text, so none of its values are used. */
  damaged?: true;
};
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

const ascii = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, end));
/** The group that starts here, by its own stated length. */
function groupAt(bytes: Uint8Array, offset: number) {
  const header = ascii(bytes, offset, offset + 7);
  if (!/^[0-9][A-Z0-9]{3}[0-9]{3}$/.test(header)) return null;
  const end = offset + Number(header.slice(4));
  if (end - offset < 10 || end > bytes.length) return null;
  let next = end;
  if (bytes[next] === 13) next++;
  if (bytes[next] === 10) next++;
  return { code: header.slice(0, 4), end, next };
}

const START = new Set(["1MHG", "2TRG"]);
/**
 * Where reading can go on after the file stopped making sense: the next message or
 * transaction whose groups count out exactly to the end of its message. The names
 * alone are never enough, because free text can contain them.
 */
function resume(bytes: Uint8Array, from: number, inside: boolean, dead: Set<number>) {
  for (let start = from; start + 10 <= bytes.length; start++) {
    if (bytes[start] !== 49 && !(inside && bytes[start] === 50)) continue;
    if (!START.has(ascii(bytes, start, start + 4))) continue;
    const walked: number[] = [];
    for (let at = start; ; ) {
      const group = dead.has(at) ? null : groupAt(bytes, at);
      if (!group || (group.code === "1MHG" && at !== start)) break;
      if (group.code === "3MTG") return start;
      walked.push(at);
      at = group.next;
    }
    // A path that leads nowhere is walked once, however many starts lead into it.
    for (const at of walked) dead.add(at);
  }
  return -1;
}

function scan(bytes: Uint8Array, keep: boolean): Transaction[] {
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw unsupported();
  const rows: Transaction[] = [];
  const dead = new Set<number>();
  let message = 0,
    transaction = 0,
    groups = 0;
  let inside = false,
    hasPolicy = false;
  let current: (Transaction & Partial<Al3Detail>) | undefined;
  let opening: Al3Group[] = [];
  const add = (row: Pick<Transaction, "issue" | "lost">, first?: Al3Group) => {
    if (rows.length >= transactionLimit)
      throw new Al3Error(
        422,
        "too_many_transactions",
        `This file has more than ${transactionLimit.toLocaleString("en-US")} transactions. Split it at the source or review the original separately.`,
      );
    current = {
      message,
      transaction: ++transaction,
      number: null,
      ...row,
      ...(keep && { groups: first ? [first] : [], header: opening }),
    };
    rows.push(current);
    hasPolicy = false;
  };
  /** The groups no longer count out. Says so on one row and finds where to go on. */
  const lose = (from: number, why: string) => {
    if (!inside) {
      message++;
      transaction = 0;
      opening = [];
    }
    if (!current) add({ issue: why, lost: why });
    else {
      current.lost = why;
      // A number read before that point still says which policy to look up.
      if (!current.number) current.issue = why;
    }
    current = undefined;
    return resume(bytes, from, inside, dead);
  };
  let last = 0;
  for (let offset = 0; offset < bytes.length; ) {
    if (++groups > GROUP_LIMIT) throw unsupported();
    const group = groupAt(bytes, offset);
    const code = group?.code;
    // A message holds transactions, and a policy or a message's end follows one.
    const fits =
      group &&
      (code === "1MHG"
        ? !inside
        : inside && (!!current || (code !== "5BPI" && code !== "3MTG")));
    if (!fits) {
      // The group before this one may have given the wrong length and run past others.
      const next = lose(
        last + 1,
        "The file can't be read from here. Check the original, and look for other transactions after this one.",
      );
      if (next < 0) {
        inside = false;
        break;
      }
      // Reading goes on in a new message, or in the next transaction of this one.
      if (bytes[next] === 49) inside = false;
      last = offset = next;
      continue;
    }
    last = offset;
    const text = ascii(bytes, offset, group.end);
    const damaged = /[^\x20-\x7e]/.test(text);
    offset = group.next;
    const kept: Al3Group | undefined = keep
      ? { code: group.code, text, ...(damaged && { damaged }) }
      : undefined;
    if (code === "1MHG") {
      inside = true;
      message++;
      transaction = 0;
      current = undefined;
      opening = kept ? [kept] : [];
    } else if (code === "2TRG") add({ issue: "No policy group" }, kept);
    else if (code === "3MTG") {
      inside = false;
      current = undefined;
    } else {
      if (kept) (current?.groups ?? opening).push(kept);
      if (code !== "5BPI" || !current) continue;
      current.number = hasPolicy || damaged ? null : policyHint(text);
      current.issue = hasPolicy
        ? "Multiple policy groups"
        : damaged
          ? "The policy group has a character that can't be read"
          : current.number
            ? null
            : "Unsupported policy layout or number";
      hasPolicy = true;
    }
  }
  if (inside)
    lose(
      bytes.length,
      "The file ends before this message does. Check the original, and ask for the file again if it is cut short.",
    );
  // Nothing to rely on: the file is something else, or damaged throughout.
  if (!rows.some((row) => !row.lost)) throw unsupported();
  return rows;
}

// Keep identifiers out of the portable check's display and session state. Its counts are
// for comparing deliveries, so a file that can't be followed to its end has none.
export function summarizeAl3(bytes: Uint8Array) {
  const rows = readTransactions(bytes);
  if (rows.some((row) => row.lost)) throw unsupported();
  const hints = rows.filter((row) => row.number !== null).length;
  return {
    bytes: bytes.length,
    messages: rows[rows.length - 1].message,
    transactions: rows.length,
    hints,
    unresolved: rows.length - hints,
  };
}
