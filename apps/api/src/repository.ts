import { createHash } from "node:crypto";
import { accountImportNames, importNameReadings } from "@openams/contracts/import-csv";
import {
  policyNumberKey,
  SEARCH_PREFIX_MIN,
  searchTerms,
  searchWords,
} from "@openams/contracts";
import {
  foldedText,
  textHas,
  type DocumentText,
  type DocumentToRead,
  type ScanToRead,
} from "./document-text.js";
import type {
  AmsAudit,
  AmsCommandResult,
  AmsData,
  AmsKind,
  AmsList,
  AmsPage,
  AmsRecord,
  PortalRequest,
} from "@openams/contracts";

export class AmsError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export interface AmsReceipt {
  actorId: string;
  hash: string;
  result: AmsCommandResult;
}
export type AmsQuery = AmsList & { accountIds?: string[] };
export interface AmsTransaction {
  /** Read the same tenant's conversation in the transaction that records a staff handoff. */
  portalRequest?(id: string): Promise<PortalRequest | null>;
  consumeFormPromotion?(attempt: string, submissionId: string): Promise<void>;
  /** Last change to the tenant's account directory, including new names. */
  directoryEpoch(): Promise<number>;
  accountEpoch(id: string): Promise<number>;
  advanceAccountEpoch(id: string): Promise<number>;
  get<K extends AmsKind>(kind: K, id: string): Promise<AmsRecord<K> | null>;
  revision(
    kind: AmsKind,
    id: string,
    revision: number,
  ): Promise<AmsRecord | null>;
  put(record: AmsRecord): void;
  receipt(id: string): Promise<AmsReceipt | null>;
  saveReceipt(id: string, value: AmsReceipt): void;
  nextSequence(): Promise<number>;
  keyOwner(key: string): Promise<string | null>;
  unique(key: string, recordId: string): Promise<void>;
  /** Give a key back when this record holds it. Never in the command that claims it. */
  release(key: string, recordId: string): Promise<void>;
  releaseDraftDownload(
    key: `carrier-download:${string}`,
    policyId: string,
  ): Promise<void>;
  audit(value: AmsAudit): void;
}
export interface AmsRepository {
  dueReminders(
    tenantId: string,
    date: string,
    limit?: number,
  ): Promise<AmsRecord<"reminders">[]>;
  get<K extends AmsKind>(
    tenantId: string,
    kind: K,
    id: string,
  ): Promise<AmsRecord<K> | null>;
  list<K extends AmsKind>(
    tenantId: string,
    kind: K,
    options: AmsQuery,
  ): Promise<AmsPage<AmsRecord<K>>>;
  history(
    tenantId: string,
    accountId?: string | string[],
    before?: number,
    limit?: number,
  ): Promise<AmsPage<AmsAudit>>;
  revision(
    tenantId: string,
    kind: AmsKind,
    id: string,
    revision: number,
  ): Promise<AmsRecord | null>;
  /**
   * Every record of a kind holding one of these links, archived ones included. Never
   * a part of them: it reads the whole kind when the links aren't indexed yet.
   */
  linked<K extends LinkedKind>(
    tenantId: string,
    kind: K,
    links: RecordLink[],
  ): Promise<AmsRecord<K>[]>;
  /** Every change-log entry that saved this record, oldest first. */
  recordHistory(
    tenantId: string,
    kind: AmsKind,
    id: string,
  ): Promise<AmsAudit[]>;
  transact<T>(
    tenantId: string,
    action: (transaction: AmsTransaction) => Promise<T>,
  ): Promise<T>;
  /** PDFs whose text nobody has read yet and that are due, oldest first. */
  documentsToRead(
    tenantId: string,
    now: string,
    limit: number,
  ): Promise<DocumentToRead[]>;
  /** Keeps a file's text for search, or when to try again. The record doesn't change. */
  saveDocumentText(
    tenantId: string,
    documentId: string,
    value: DocumentText | { attempts: number; retryAt: string },
  ): Promise<void>;
  /** Files with pages to recognize from their picture that are due, longest waiting first. */
  scansToRead(tenantId: string, now: string, limit: number): Promise<ScanToRead[]>;
  /** Keeps what was recognized so far. `next` applies while pages are left. */
  saveScanText(
    tenantId: string,
    documentId: string,
    text: DocumentText,
    next: { attempts: number; retryAt: string },
  ): Promise<void>;
}
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stable(item)]),
    );
  return value;
}
export function digest(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(stable(value)))
    .digest("hex");
}
/** The same command identifier for the same work, so repeating it replays the first save. */
export function repeatableId(value: unknown) {
  const hex = digest(value);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
/** The unique key an account holds for its id in the system it came from. */
export const accountKey = (account: { source: string; externalId: string }) =>
  `account:${account.source.toLowerCase()}:${account.externalId}`;
/** The unique key an imported record holds, so the same source row is never saved twice. */
export const importKey = (
  kind: AmsKind,
  origin: { source: string; externalId: string },
) =>
  `import:${kind}:${digest([origin.source.toLowerCase(), origin.externalId])}`;
export function versioned<K extends AmsKind>(
  record: Omit<AmsRecord<K>, "version">,
): AmsRecord<K> {
  return { ...record, version: digest(record) };
}
export function accountOf(record: AmsRecord): string | null {
  return record.kind === "accounts"
    ? record.id
    : "accountId" in record.data
      ? record.data.accountId
      : null;
}
/** Kinds found by what they point to, however large the book is. */
export type LinkedKind = "accounts" | "policies" | "policychanges";
export type RecordLink =
  | `name:${string}`
  | `number:${string}`
  | `previous:${string}`
  | `expires:${string}`
  | `policy:${string}`;
/** A normalized name can expand beyond Firestore's indexed value limit. */
export const nameLink = (reading: string): RecordLink => `name:${digest(reading)}`;
/** Check names against live agency records for both import and bulk acceptance.
 * The caller reads the directory epoch before lookup and verifies it at write time. */
export async function importNameCheck(repository: AmsRepository, tenant: string, names: string[]) {
  const byName = new Map<string, Set<string>>();
  if (names.length) {
    const keys = names.flatMap(importNameReadings).map(nameLink);
    for (const account of await repository.linked(tenant, "accounts", keys)) {
      const root = account.data.consolidation?.targetId ?? account.id;
      for (const key of accountImportNames(account.data).flatMap(importNameReadings))
        byName.set(key, (byName.get(key) ?? new Set()).add(root));
    }
  }
  return (name: string, account: AmsRecord<"accounts">, suppliedId: boolean) => {
    const roots = new Set(importNameReadings(name).flatMap((key) => [...(byName.get(key) ?? [])]));
    return (suppliedId || roots.size === 1) && roots.has(account.data.consolidation?.targetId ?? account.id);
  };
}

export const numberLink = (number: string): RecordLink =>
  `number:${policyNumberKey(number)}`;
/** What a record can be found by with `linked`. */
export function recordLinks(record: AmsRecord): RecordLink[] {
  if (record.kind === "accounts") {
    const names = accountImportNames((record as AmsRecord<"accounts">).data);
    return [...new Set(names.flatMap(importNameReadings).map(nameLink))];
  }
  if (record.kind === "policies") {
    const { number, previousPolicyId, expirationDate } = (
      record as AmsRecord<"policies">
    ).data;
    return [
      numberLink(number),
      `expires:${expirationDate}`,
      ...(previousPolicyId ? [`previous:${previousPolicyId}` as const] : []),
    ];
  }
  if (record.kind === "policychanges")
    return [`policy:${(record as AmsRecord<"policychanges">).data.policyId}`];
  return [];
}
export function listFingerprint(
  tenantId: string,
  kind: AmsKind,
  options: AmsQuery,
) {
  const { cursor: _cursor, ...filters } = options;
  return digest({ tenantId, kind, filters });
}
/** Where a page ended: the last id and, for newest-first lists, its recentAt. */
export interface CursorPosition {
  id: string;
  at?: string;
}
export function decodeCursor(
  cursor: string | undefined,
  fingerprint: string,
): CursorPosition | null {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      value.fingerprint !== fingerprint ||
      typeof value.id !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(value.id) ||
      (value.at !== undefined && typeof value.at !== "string")
    )
      throw new Error();
    return { id: value.id, ...(value.at === undefined ? {} : { at: value.at }) };
  } catch {
    throw new AmsError(
      400,
      "invalid_cursor",
      "Restart this search; the page cursor no longer matches the filters.",
    );
  }
}
export function encodeCursor(position: CursorPosition, fingerprint: string) {
  return Buffer.from(JSON.stringify({ ...position, fingerprint })).toString(
    "base64url",
  );
}
/** The text a person would search for, by kind. Other kinds have no word search index. */
export const SEARCH_FIELDS: Partial<Record<AmsKind, readonly string[]>> = {
  notes: ["body", "category"],
  correspondence: ["subject", "from", "to", "cc", "body"],
  documents: ["name", "description", "category"],
  reminders: ["title", "detail"],
  marketactivities: ["carrier"],
};
function recordText(record: AmsRecord): string {
  const data = record.data as Record<string, unknown>;
  const fields = SEARCH_FIELDS[record.kind];
  return (
    fields
      ? fields.map((field) => String(data[field] ?? ""))
      : Object.values(data).filter((value) => typeof value === "string")
  ).join("\n");
}
/** The longest word beginning kept in the index. */
const PREFIX_MAX = 8;
/** Index entries for a record's words: each word's beginnings, or the whole short word. */
export function searchTokens(record: AmsRecord): string[] {
  return SEARCH_FIELDS[record.kind] ? wordTokens(searchWords(recordText(record))) : [];
}
export function wordTokens(words: string[]): string[] {
  const tokens = new Set<string>();
  for (const word of words) {
    const letters = [...word];
    if (letters.length < SEARCH_PREFIX_MIN) tokens.add(word);
    for (let n = SEARCH_PREFIX_MIN; n <= Math.min(letters.length, PREFIX_MAX); n++)
      tokens.add(letters.slice(0, n).join(""));
  }
  return [...tokens];
}
const longest = (words: string[]) =>
  words.reduce((most, word) => ([...word].length > [...most].length ? word : most));
/** Cover every possible start of the word containing one chosen part of the number. */
function phraseLookup(phrase: string): string[] {
  const parts = phrase.split("-");
  // Prefer a long, unbroken part. When every character can be separated, choose
  // a part far enough from the end to form an indexed prefix even if the last
  // word continues past the search. Limit the starts, never truncate the results.
  const main = longest(parts.slice(0, PREFIX_MAX));
  const pivot = [...main].length >= SEARCH_PREFIX_MIN
    ? parts.indexOf(main)
    : Math.max(0, Math.min(PREFIX_MAX - 1, parts.length - SEARCH_PREFIX_MIN));
  const found: string[] = [];
  for (let start = 0; start <= pivot; start++) {
    // Short words are indexed whole. Include each possible ending until we
    // have enough letters for a prefix, which covers all longer endings too.
    let word = parts.slice(start, pivot).join("");
    for (let end = pivot; end < parts.length; end++) {
      word += parts[end];
      const prefix = [...word].slice(0, PREFIX_MAX);
      found.push(prefix.join(""));
      if (prefix.length >= SEARCH_PREFIX_MIN) break;
    }
  }
  // At most eight starts and three short endings, plus one ordinary word.
  // A file looks up those keys twice (name and text) within IN_LIMIT.
  return found;
}
/** The index entries to look up for a search, any of which will do: those of the longest thing typed. */
export function searchLookup(search: string): string[] {
  const entries = searchTerms(search).map((ways) =>
    ways.flatMap((way) => phraseLookup(longest(way))),
  );
  const shortest = (words: string[]) => Math.min(...words.map((word) => [...word].length));
  entries.sort((a, b) => shortest(b) - shortest(a));
  return [...new Set(entries[0])];
}
/** `text` is what was read inside the record's file, if it has one. */
export function matchesSearch(record: AmsRecord, search: string, text = ""): boolean {
  const terms = searchTerms(search);
  const own = foldedText(recordText(record).normalize("NFC"));
  const inside = foldedText(text);
  const has = (phrase: string) => textHas(own, phrase) || textHas(inside, phrase);
  return terms.length > 0 && terms.every((ways) => ways.some((way) => way.every(has)));
}
/**
 * When a record happened, for newest-first lists: a call when it was made and an email
 * when it was sent, so imported history doesn't all land on the day of the import.
 */
export function recentAt(record: AmsRecord): string {
  const data = record.data as Record<string, unknown>;
  const happened =
    record.kind === "notes"
      ? data.occurredAt
      : record.kind === "correspondence"
        ? data.messageAt
        : null;
  return typeof happened === "string" ? happened : record.createdAt;
}
/** The single status a list can be narrowed to in an index. */
export const statusKey = (record: AmsRecord) => {
  const data = record.data as Record<string, unknown>;
  return record.archivedAt
    ? "archived"
    : String(data.status ?? data.stage ?? "");
};
export function matches(record: AmsRecord, options: AmsQuery, text = ""): boolean {
  if (record.archivedAt && options.includeArchived === "false") return false;
  if (!record.archivedAt && options.includeArchived === "only") return false;
  const data = record.data as AmsData & Record<string, unknown>;
  if (options.accountIds) {
    if (!options.accountIds.includes(accountOf(record) || "")) return false;
  } else if (options.accountId && accountOf(record) !== options.accountId)
    return false;
  if (options.status && (data.status ?? data.stage) !== options.status)
    return false;
  if (
    options.ownerId &&
    (data.ownerId ?? data.serviceOwnerId ?? data.producerId) !== options.ownerId
  )
    return false;
  if (options.search && !matchesSearch(record, options.search, text))
    return false;
  if (
    options.query &&
    !JSON.stringify(data)
      .toLocaleLowerCase("en-US")
      .includes(options.query.toLocaleLowerCase("en-US"))
  )
    return false;
  return true;
}
export const revisionKey = (
  record: Pick<AmsRecord, "kind" | "id" | "revision">,
) => `${record.kind}_${record.id}_${record.revision}`;

/** Values one Firestore `in` or `array-contains-any` filter accepts. */
export const IN_LIMIT = 30;
/** Asks for any number of values, up to that many in one query and ten queries at once. */
export async function inQueries<T, R>(
  wanted: readonly T[],
  query: (some: T[]) => Promise<R[]>,
) {
  const parts: T[][] = [];
  for (let at = 0; at < wanted.length; at += IN_LIMIT)
    parts.push(wanted.slice(at, at + IN_LIMIT));
  const found: R[] = [];
  for (let at = 0; at < parts.length; at += 10)
    for (const rows of await Promise.all(parts.slice(at, at + 10).map(query)))
      for (const row of rows) found.push(row);
  return found;
}
/** Every record of a kind on these accounts, not a page of them. */
export async function onAccounts<K extends AmsKind>(
  repository: AmsRepository,
  tenant: string,
  kind: K,
  accountIds: string[],
  includeArchived: AmsQuery["includeArchived"] = "false",
) {
  return inQueries(accountIds, async (some) => {
    const items: AmsRecord<K>[] = [];
    let cursor: string | undefined;
    do {
      const page = await repository.list(tenant, kind, {
        accountIds: some,
        limit: 500,
        cursor,
        includeArchived,
      });
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return items;
  });
}

/** Resolve one-level retained identities without erasing original foreign keys. */
export async function accountScope(
  repository: AmsRepository,
  tenantId: string,
  id: string,
) {
  let account = await repository.get(tenantId, "accounts", id);
  if (!account) throw new AmsError(404, "not_found", "Account not found.");
  if (account.data.consolidation) {
    account = await repository.get(
      tenantId,
      "accounts",
      account.data.consolidation.targetId,
    );
    if (
      !account ||
      account.data.consolidation ||
      !account.data.consolidatedAccountIds.includes(id)
    )
      throw new AmsError(
        409,
        "invalid_consolidation",
        "The account consolidation requires administrator review.",
      );
  }
  return [account.id, ...(account.data.consolidatedAccountIds || [])];
}
export function auditMatchesAccount(
  audit: AmsAudit,
  scope?: string | string[],
) {
  return (
    !scope ||
    (Array.isArray(scope) ? scope : [scope]).some(
      (id) => audit.accountId === id || audit.accountIds?.includes(id),
    )
  );
}
