import { createHash } from "node:crypto";
import {
  AMS_HISTORY_KINDS,
  AMS_KINDS,
  AmsAccountSchema,
  AmsCertificateSchema,
  AmsPolicySchema,
  AmsTaskSchema,
  searchWords,
  type AmsAudit,
  type AmsDocumentTextInfo,
  type AmsKind,
  type AmsPage,
  type AmsRecord,
} from "@openams/contracts";
import {
  FieldPath,
  Filter,
  type CollectionReference,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Query,
  type Transaction,
} from "firebase-admin/firestore";
import {
  accountOf,
  AmsError,
  auditMatchesAccount,
  decodeCursor,
  encodeCursor,
  IN_LIMIT,
  inQueries,
  listFingerprint,
  matches,
  recentAt,
  revisionKey,
  searchLookup,
  searchTokens,
  statusKey,
  type AmsQuery,
  type AmsReceipt,
  type AmsRepository,
  type AmsTransaction,
  type CursorPosition,
  type LinkedKind,
  type RecordLink,
  recordLinks,
  wordTokens,
} from "../repository.js";
import {
  documentTextInfo,
  isReadable,
  type DocumentText,
} from "../document-text.js";

/*
 * Firestore layout (all documents live under one tenant document):
 *
 *   {root}/{tenantId}/kinds/{kind}/records/i_{id}   { id, kind, queueKey, value,
 *                                                     accountId, recentAt, status, words, links }
 *                                                   documents also: { textState, textQueue, textAttempts,
 *                                                     scanning, scanQueue, scanAttempts, textWords }
 *   {root}/{tenantId}/document_text/i_{id}         { text, value }      (what was read inside a file)
 *   {root}/{tenantId}/revisions/{kind}_{id}_{rev}   { value }            (create-only)
 *   {root}/{tenantId}/receipts/{i_<id> | h_<sha>}   { id, value }        (create-only)
 *   {root}/{tenantId}/audit/{sequence:016}          { sequence, value, accounts, records }  (create-only)
 *   {root}/{tenantId}/keys/{sha256(key)}            { key, recordId }    (create-only)
 *   {root}/{tenantId}/epochs/{i_<id> | h_<sha>}     { id, epoch }
 *   {root}/{tenantId}/meta/counters                 { auditSequence }
 *   {root}/{tenantId}/meta/record-index             { version }
 *
 * `value` is the exact JSON the SQLite adapter stores, so records round-trip
 * byte-for-byte (no Timestamp/undefined/integer coercion by Firestore).
 * Record documents use one collection per kind so list() is a single-field
 * document-id range scan and dueReminders() a single-field queueKey range scan;
 * neither needs a composite index.
 *
 * accountId, recentAt, status, words and links (and an audit entry's accounts and records)
 * only narrow a query; `value` stays the record.
 * The text fields come from the stored file (document-text.ts), not from the record, so
 * saving a document keeps them: textQueue is when to read it, null once it was read.
 * scanQueue is when to recognize pages that are pictures, null when none are left.
 * Records written before these fields existed lack them, and a query would silently
 * leave those out. So indexed queries run only once meta/record-index says every record
 * of the agency has them: from the first write of a new agency, or after
 * reindex() for an existing one. Until then list() scans, which is slower but complete.
 */

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const RESERVED_ID = /^__.*__$/;
const KINDS = new Set<string>(AMS_KINDS);
const MAX_SEQUENCE_DIGITS = 16; // Number.MAX_SAFE_INTEGER has 16 digits.

function hydrate<K extends AmsKind>(value: string): AmsRecord<K> {
  const record = JSON.parse(value) as AmsRecord<K>;
  if (record.kind === "certificates")
    record.data = AmsCertificateSchema.parse(
      record.data,
    ) as AmsRecord<K>["data"];
  if (record.kind === "accounts")
    record.data = AmsAccountSchema.parse(record.data) as AmsRecord<K>["data"];
  if (record.kind === "policies")
    record.data = AmsPolicySchema.parse(record.data) as AmsRecord<K>["data"];
  if (record.kind === "tasks")
    record.data = AmsTaskSchema.parse(record.data) as AmsRecord<K>["data"];
  return record;
}
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function assertTenant(tenantId: string) {
  if (
    typeof tenantId !== "string" ||
    !SAFE_ID.test(tenantId) ||
    RESERVED_ID.test(tenantId)
  )
    throw new AmsError(400, "invalid_tenant", "Invalid agency identifier.");
}
function assertKind(kind: string): asserts kind is AmsKind {
  if (!KINDS.has(kind))
    throw new AmsError(400, "invalid_kind", "Unknown record kind.");
}
/** Record document ids keep id ordering (common prefix) and avoid `__x__` reserved ids. */
const recordDocId = (id: string) => `i_${id}`;
/** Opaque ids: safe ones stay readable; anything else is hashed (distinct prefix, so no collisions). */
const opaqueDocId = (id: string) =>
  typeof id === "string" && SAFE_ID.test(id)
    ? `i_${id}`
    : `h_${sha256(String(id))}`;
const sequenceDocId = (sequence: number) => {
  if (!Number.isSafeInteger(sequence) || sequence < 1)
    throw new AmsError(500, "invalid_sequence", "Invalid audit sequence.");
  return String(sequence).padStart(MAX_SEQUENCE_DIGITS, "0");
};
function revisionDocId(record: Pick<AmsRecord, "kind" | "id" | "revision">) {
  assertKind(record.kind);
  if (!SAFE_ID.test(record.id) || !Number.isSafeInteger(record.revision))
    throw new AmsError(400, "invalid_record", "Invalid record identity.");
  return revisionKey(record);
}
const duplicate = () =>
  new AmsError(
    409,
    "duplicate_record",
    "A record with this policy term, invoice number, or external identity already exists.",
  );

/**
 * What an agency's records were last indexed for. Raise RECORD_INDEX_VERSION with each
 * new field: reads that need it scan until the agency is reindexed, others keep going.
 */
const LISTS_INDEXED = 1;
const LINKS_INDEXED = 2;
const ACCOUNT_NAMES_INDEXED = 3;
const RECORD_INDEX_VERSION = ACCOUNT_NAMES_INDEXED;
const REINDEX_BATCH = 100;
/** Kinds whose text is in the word index. */
const SEARCHABLE = new Set<AmsKind>(AMS_HISTORY_KINDS);
const auditRecord = (kind: AmsKind, id: string) => `${kind}/${id}`;
/** Every account an audit entry belongs to, as auditMatchesAccount reads it, and every record it saved. */
const auditFields = (entry: AmsAudit) => ({
  records: [
    ...new Set(entry.records.map(({ kind, id }) => auditRecord(kind, id))),
  ],
  accounts: [
    ...new Set(
      [entry.accountId, ...(entry.accountIds ?? [])].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  ],
});
const indexFields = (record: AmsRecord) => ({
  accountId: accountOf(record),
  recentAt: recentAt(record),
  status: statusKey(record),
  words: searchTokens(record),
  links: recordLinks(record),
});

/** A new document's place in the reading queue. Later saves leave these fields alone. */
const textFields = (record: AmsRecord) =>
  record.kind !== "documents"
    ? {}
    : isReadable(record)
      ? { textState: "waiting", textQueue: record.createdAt, textAttempts: 0, textWords: [] }
      : { textState: null, textQueue: null, textAttempts: 0, textWords: [] };
const storedText = (doc: DocumentSnapshot): DocumentText => ({
  ...JSON.parse(String(doc.get("value"))),
  text: String(doc.get("text")),
});
/** Read to list records. The word lists only narrow the query and can be long. */
const LIST_FIELDS = ["id", "recentAt", "value", "textState"];
/** Files whose text one step of a search reads, and the most text one request reads. */
const TEXT_BATCH_SIZE = 20;
const TEXT_BYTE_BUDGET = 16 * 1024 * 1024;

/** Documents read per Firestore query while paging. */
const LIST_BATCH_SIZE = 200;
/** Most documents one list request may scan before returning a cursor. */
const LIST_SCAN_LIMIT = 1000;
/** Most stored JSON one list request may read before returning a cursor. */
const LIST_BYTE_BUDGET = 4 * 1024 * 1024;
/** Most audit entries one history request may scan before returning a cursor. */
const HISTORY_SCAN_LIMIT = 500;

/** Production adapter for Cloud Firestore. The Firestore instance is injected; this module never initializes firebase-admin. */
export class FirestoreAmsRepository implements AmsRepository {
  private root: string;
  private warned = false;
  private commitGuard?: (
    tenant: string,
    tx: Transaction,
    result: unknown,
  ) => Promise<() => void>;
  constructor(
    private db: Firestore,
    options: {
      root?: string;
      commitGuard?: (
        tenant: string,
        tx: Transaction,
        result: unknown,
      ) => Promise<() => void>;
    } = {},
  ) {
    const root = options.root ?? "tenants";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(root) || RESERVED_ID.test(root))
      throw new Error("Invalid Firestore root collection name.");
    this.root = root;
    this.commitGuard = options.commitGuard;
  }
  private tenant(tenantId: string): DocumentReference {
    assertTenant(tenantId);
    return this.db.collection(this.root).doc(tenantId);
  }
  private records(tenantId: string, kind: AmsKind): CollectionReference {
    assertKind(kind);
    return this.tenant(tenantId)
      .collection("kinds")
      .doc(kind)
      .collection("records");
  }
  private textRef(tenantId: string, id: string) {
    return this.tenant(tenantId).collection("document_text").doc(recordDocId(id));
  }
  private recordRef(tenantId: string, kind: AmsKind, id: string) {
    return this.records(tenantId, kind).doc(recordDocId(id));
  }
  private refs(tenantId: string) {
    const tenant = this.tenant(tenantId);
    return {
      tenantId,
      portalRequest: (id: string) =>
        this.db.collection("portal_agencies").doc(tenantId).collection("requests").doc(id),
      promotion: (id: string) => this.db.collection("form_promotions").doc(id),
      revision: (key: string) => tenant.collection("revisions").doc(key),
      receipt: (id: string) =>
        tenant.collection("receipts").doc(opaqueDocId(id)),
      audit: (sequence: number) =>
        tenant.collection("audit").doc(sequenceDocId(sequence)),
      key: (key: string) => tenant.collection("keys").doc(sha256(key)),
      epoch: (id: string) => tenant.collection("epochs").doc(opaqueDocId(id)),
      counters: tenant.collection("meta").doc("counters"),
      recordIndex: tenant.collection("meta").doc("record-index"),
    };
  }
  async dueReminders(tenantId: string, date: string, limit = 100) {
    const snapshot = await this.records(tenantId, "reminders")
      .where("queueKey", ">=", "0000")
      .where("queueKey", "<=", `${date}:~`)
      .orderBy("queueKey")
      .limit(limit)
      .get();
    return snapshot.docs.map((doc) =>
      hydrate<"reminders">(String(doc.get("value"))),
    );
  }
  async get<K extends AmsKind>(tenantId: string, kind: K, id: string) {
    const ref = this.records(tenantId, kind);
    if (typeof id !== "string" || !SAFE_ID.test(id)) return null;
    const [doc] = await this.db.getAll(ref.doc(recordDocId(id)), {
      fieldMask: ["value"],
    });
    return doc.exists ? hydrate<K>(String(doc.get("value"))) : null;
  }
  async list<K extends AmsKind>(
    tenantId: string,
    kind: K,
    options: AmsQuery,
  ): Promise<AmsPage<AmsRecord<K>>> {
    const narrowed = Boolean(
      options.accountIds ||
        options.accountId ||
        options.search ||
        options.status ||
        options.includeArchived === "only" ||
        options.order,
    );
    return this.withIndex(
      narrowed && (options.accountIds?.length ?? 0) <= IN_LIMIT,
      tenantId,
      (indexed) => this.listPage(tenantId, kind, options, indexed),
    );
  }
  /** Reads through the indexes when they are complete, and by scanning otherwise. */
  private async withIndex<T>(
    useful: boolean,
    tenantId: string,
    read: (indexed: boolean) => Promise<T>,
    needs = LISTS_INDEXED,
  ): Promise<T> {
    if (!useful || !(await this.recordIndexReady(tenantId, needs)))
      return read(false);
    try {
      return await read(true);
    } catch (error) {
      // FAILED_PRECONDITION: firestore.indexes.json isn't deployed, or is still building.
      if ((error as { code?: unknown })?.code !== 9) throw error;
      if (!this.warned)
        console.warn(
          "A Firestore index is missing, so lists are scanning. Deploy firestore.indexes.json.",
        );
      this.warned = true;
      return read(false);
    }
  }
  private async listPage<K extends AmsKind>(
    tenantId: string,
    kind: K,
    options: AmsQuery,
    indexed: boolean,
  ): Promise<AmsPage<AmsRecord<K>>> {
    const collection = this.records(tenantId, kind);
    const accounts =
      options.accountIds ?? (options.accountId ? [options.accountId] : null);
    const recent = indexed && options.order === "recent";
    const unordered = options.order === "recent" && !recent;
    // A cursor from one plan means nothing to the other.
    const fingerprint = listFingerprint(tenantId, kind, options) + (indexed ? "i" : "");
    const after = decodeCursor(options.cursor, fingerprint);
    if (accounts && !accounts.length) return { items: [], nextCursor: null };
    const lookup = options.search ? searchLookup(options.search) : [];
    if (options.search && !lookup.length) return { items: [], nextCursor: null };
    const inside = kind === "documents" && options.search ? options.search : null;
    let base: Query = collection;
    // One filter per query, the most selective: matches() applies the rest.
    if (indexed) {
      if (accounts) base = base.where("accountId", "in", accounts);
      else if (lookup.length && SEARCHABLE.has(kind))
        base = inside
          ? base.where(
              Filter.or(
                Filter.where("words", "array-contains-any", lookup),
                Filter.where("textWords", "array-contains-any", lookup),
              ),
            )
          : base.where("words", "array-contains-any", lookup);
      else if (options.includeArchived === "only")
        base = base.where("status", "==", "archived");
      else if (options.status && options.includeArchived === "false")
        base = base.where("status", "==", options.status);
    }
    base = recent
      ? base
          .orderBy("recentAt", "desc")
          .orderBy(FieldPath.documentId(), "desc")
      : base.orderBy(FieldPath.documentId());
    base = base.select(...LIST_FIELDS);
    const texts: Record<string, AmsDocumentTextInfo> = {};
    // Counted only when every document has its fields; "unordered" says so otherwise.
    const unsearched =
      inside && indexed && !after
        ? await this.unsearched(collection, accounts, options)
        : undefined;
    const budget = inside ? TEXT_BYTE_BUDGET : LIST_BYTE_BUDGET;
    const items: AmsRecord<K>[] = [];
    let last: CursorPosition | null = after;
    let scanned = 0;
    let bytes = 0;
    const page = (nextCursor: string | null) => ({
      items,
      nextCursor,
      ...(unordered ? { unordered: true as const } : {}),
      ...(inside ? { texts } : {}),
      ...(unsearched ? { unsearched } : {}),
    });
    // Read in small batches and stop as soon as the page is full, so a page of
    // 25 never reads 1,000 documents. Scans that filter heavily are bounded by
    // a document count and a byte budget per request.
    while (scanned < LIST_SCAN_LIMIT && bytes < budget) {
      const want = Math.min(
        inside ? TEXT_BATCH_SIZE : LIST_BATCH_SIZE,
        Math.max(options.limit - items.length + 1, 10),
        LIST_SCAN_LIMIT - scanned,
      );
      const query: Query = !last
        ? base
        : recent
          ? base.startAfter(last.at ?? "", recordDocId(last.id))
          : base.startAfter(recordDocId(last.id));
      const { docs } = await query.limit(want).get();
      const found = inside ? await this.texts(tenantId, docs) : null;
      for (const doc of docs) {
        scanned += 1;
        last = {
          id: String(doc.get("id")),
          ...(recent ? { at: String(doc.get("recentAt")) } : {}),
        };
        const value = String(doc.get("value"));
        bytes += value.length;
        const record = hydrate<K>(value);
        const text = found?.get(record.id) ?? null;
        bytes += text?.text.length ?? 0;
        if (matches(record, options, text?.text)) {
          items.push(record);
          if (inside && isReadable(record))
            texts[record.id] = documentTextInfo(text, inside);
        }
        if (items.length === options.limit)
          return page(encodeCursor(last, fingerprint));
      }
      if (docs.length < want) return page(null);
    }
    return page(last === null ? null : encodeCursor(last, fingerprint));
  }
  /** The stored text of the files among these documents that have been read. */
  private async texts(tenantId: string, docs: DocumentSnapshot[]) {
    const read = docs.filter(
      (doc) => doc.get("textState") && doc.get("textState") !== "waiting",
    );
    const stored = read.length
      ? await this.db.getAll(
          ...read.map((doc) => this.textRef(tenantId, String(doc.get("id")))),
        )
      : [];
    return new Map<string, DocumentText>(
      read.map((doc, index) => [
        String(doc.get("id")),
        storedText(stored[index]),
      ]),
    );
  }
  /** How many of the files a search covers it can't look inside, or not fully. */
  private async unsearched(
    collection: CollectionReference,
    accounts: string[] | null,
    options: AmsQuery,
  ) {
    let scope: Query = collection;
    if (accounts) scope = scope.where("accountId", "in", accounts);
    if (options.includeArchived === "only") scope = scope.where("status", "==", "archived");
    if (options.includeArchived === "false") scope = scope.where("status", "==", "");
    const count = async (query: Query) => (await query.count().get()).data().count;
    const [waiting, scans, pictures, ...rest] = await Promise.all([
      count(scope.where("textState", "==", "waiting")),
      count(scope.where("scanning", "==", true)),
      count(scope.where("textState", "==", "no_words")),
      ...["partial", "no_text", "locked", "failed"].map((state) =>
        count(scope.where("textState", "==", state)),
      ),
    ]);
    // Every file waiting for recognition is also partial or without text.
    return { waiting, scans, pictures, incomplete: rest.reduce((sum, n) => sum + n, 0) - scans };
  }
  async documentsToRead(tenantId: string, now: string, limit: number) {
    const { docs } = await this.records(tenantId, "documents")
      .where("textQueue", "<=", now)
      .orderBy("textQueue")
      .limit(limit)
      .select("value", "textAttempts")
      .get();
    return docs.map((doc) => ({
      document: hydrate<"documents">(String(doc.get("value"))),
      attempts: Number(doc.get("textAttempts") ?? 0),
    }));
  }
  async saveDocumentText(
    tenantId: string,
    documentId: string,
    value: DocumentText | { attempts: number; retryAt: string },
  ) {
    const record = this.recordRef(tenantId, "documents", documentId);
    if ("retryAt" in value) {
      await record.update({ textQueue: value.retryAt, textAttempts: value.attempts });
      return;
    }
    await this.saveScanText(tenantId, documentId, value, {
      attempts: 0,
      retryAt: new Date().toISOString(),
    });
  }
  async saveScanText(
    tenantId: string,
    documentId: string,
    { text, ...value }: DocumentText,
    next: { attempts: number; retryAt: string },
  ) {
    const scanning = value.scan.pending.length > 0;
    const batch = this.db.batch();
    batch.set(this.textRef(tenantId, documentId), { text, value: JSON.stringify(value) });
    batch.update(this.recordRef(tenantId, "documents", documentId), {
      textState: value.state,
      textQueue: null,
      scanning,
      scanQueue: scanning ? next.retryAt : null,
      scanAttempts: scanning ? next.attempts : 0,
      textWords: wordTokens(searchWords(text)),
    });
    await batch.commit();
  }
  async scansToRead(tenantId: string, now: string, limit: number) {
    const { docs } = await this.records(tenantId, "documents")
      .where("scanQueue", "<=", now)
      .orderBy("scanQueue")
      .limit(limit)
      .select("id", "value", "scanAttempts")
      .get();
    if (!docs.length) return [];
    const stored = await this.db.getAll(
      ...docs.map((doc) => this.textRef(tenantId, String(doc.get("id")))),
    );
    return docs.map((doc, index) => ({
      document: hydrate<"documents">(String(doc.get("value"))),
      text: storedText(stored[index]),
      attempts: Number(doc.get("scanAttempts") ?? 0),
    }));
  }
  private async recordIndexReady(tenantId: string, needs: number) {
    const doc = await this.refs(tenantId).recordIndex.get();
    return doc.exists && Number(doc.get("version")) >= needs;
  }
  async linked<K extends LinkedKind>(
    tenantId: string,
    kind: K,
    links: RecordLink[],
  ) {
    if (!links.length) return [];
    const wanted = new Set<string>(links);
    return this.withIndex(
      true,
      tenantId,
      async (indexed) => {
        const records = await this.withAny(
          this.records(tenantId, kind),
          "links",
          indexed ? [...wanted] : null,
          kind === "accounts",
        );
        return records
          .map((value) => hydrate<K>(value))
          .filter((record) =>
            recordLinks(record).some((link) => wanted.has(link)),
          );
      },
      kind === "accounts" ? ACCOUNT_NAMES_INDEXED : LINKS_INDEXED,
    );
  }
  async recordHistory(tenantId: string, kind: AmsKind, id: string) {
    return this.withIndex(
      true,
      tenantId,
      async (indexed) => {
        const entries = await this.withAny(
          this.tenant(tenantId).collection("audit"),
          "records",
          indexed ? [auditRecord(kind, id)] : null,
        );
        return entries
          .map((value) => JSON.parse(value) as AmsAudit)
          .filter((entry) =>
            entry.records.some((r) => r.kind === kind && r.id === id),
          )
          .sort((a, b) => a.sequence - b.sequence);
      },
      LINKS_INDEXED,
    );
  }
  /**
   * The stored value of every document whose array field holds any of these, or of
   * every document in the collection when `wanted` is null.
   */
  private async withAny(
    collection: CollectionReference,
    field: string,
    wanted: string[] | null,
    includeEmpty = false,
  ) {
    const read = async (query: Query) => {
      const found: [id: string, value: string][] = [];
      for (;;) {
        let page: Query = query.orderBy(FieldPath.documentId()).select("value");
        const after = found.at(-1);
        if (after) page = page.startAfter(after[0]);
        const { docs } = await page.limit(LIST_BATCH_SIZE).get();
        for (const doc of docs) found.push([doc.id, String(doc.get("value"))]);
        if (docs.length < LIST_BATCH_SIZE) return found;
      }
    };
    const found = wanted
      ? await inQueries(wanted, (some) =>
          read(collection.where(field, "array-contains-any", some)),
        )
      : await read(collection);
    // Older writers leave an empty links array on accounts, even after an
    // agency was indexed. Check these records against their current names too.
    if (wanted && includeEmpty)
      for (const row of await read(collection.where(field, "==", []))) found.push(row);
    // One can match more than one query.
    return [...new Map(found).values()];
  }
  /**
   * Gives every stored record of one agency its index fields, then turns indexed reads
   * on. Safe to repeat and to run while people work. Run it only once every API process
   * writes these fields: an older one would keep saving records without them.
   */
  async reindex(tenantId: string, progress?: (records: number) => void) {
    const marker = this.refs(tenantId).recordIndex;
    await marker.delete();
    let records = 0;
    const fill = async (
      collection: CollectionReference,
      fields: (value: string, doc: DocumentSnapshot) => Record<string, unknown>,
    ) => {
      let after: string | null = null;
      for (;;) {
        let query = collection.orderBy(FieldPath.documentId()).select();
        if (after !== null) query = query.startAfter(after);
        const { docs } = await query.limit(REINDEX_BATCH).get();
        if (!docs.length) return;
        await this.db.runTransaction(async (tx) => {
          const current = await tx.getAll(...docs.map((doc) => doc.ref));
          for (const doc of current)
            if (doc.exists)
              tx.update(doc.ref, fields(String(doc.get("value")), doc));
        });
        after = docs.at(-1)!.id;
        records += docs.length;
        progress?.(records);
      }
    };
    for (const kind of AMS_KINDS)
      await fill(this.records(tenantId, kind), (value, doc) => {
        const record = hydrate(value);
        return {
          ...indexFields(record),
          // Files that were already read stay read.
          ...(doc.get("textState") === undefined ? textFields(record) : {}),
        };
      });
    await fill(this.tenant(tenantId).collection("audit"), (value) =>
      auditFields(JSON.parse(value) as AmsAudit),
    );
    await marker.set({ version: RECORD_INDEX_VERSION });
    return records;
  }
  async history(
    tenantId: string,
    accountId?: string | string[],
    before = Number.MAX_SAFE_INTEGER,
    limit = 50,
  ): Promise<AmsPage<AmsAudit>> {
    const scope = accountId === undefined ? [] : [accountId].flat();
    return this.withIndex(
      scope.length > 0 && scope.length <= IN_LIMIT,
      tenantId,
      (indexed) => this.historyPage(tenantId, scope, before, limit, indexed),
    );
  }
  private async historyPage(
    tenantId: string,
    scope: string[],
    before: number,
    limit: number,
    indexed: boolean,
  ): Promise<AmsPage<AmsAudit>> {
    let audit: Query = this.tenant(tenantId).collection("audit");
    if (indexed)
      audit = audit.where("accounts", "array-contains-any", scope);
    audit = audit.orderBy("sequence", "desc");
    const items: AmsAudit[] = [];
    let last: number | null = null;
    let cursor = before;
    let scanned = 0;
    while (scanned < HISTORY_SCAN_LIMIT) {
      const want = Math.min(
        LIST_BATCH_SIZE,
        Math.max(limit - items.length + 1, 10),
        HISTORY_SCAN_LIMIT - scanned,
      );
      const { docs } = await audit
        .where("sequence", "<", cursor)
        .limit(want)
        .get();
      for (const doc of docs) {
        scanned += 1;
        const entry = JSON.parse(String(doc.get("value"))) as AmsAudit;
        last = entry.sequence;
        cursor = entry.sequence;
        if (auditMatchesAccount(entry, scope.length ? scope : undefined)) items.push(entry);
        if (items.length === limit) return { items, nextCursor: String(last) };
      }
      if (docs.length < want) return { items, nextCursor: null };
    }
    return { items, nextCursor: last === null ? null : String(last) };
  }
  async revision(
    tenantId: string,
    kind: AmsKind,
    id: string,
    revision: number,
  ) {
    const refs = this.refs(tenantId);
    assertKind(kind);
    if (
      typeof id !== "string" ||
      !SAFE_ID.test(id) ||
      !Number.isSafeInteger(revision)
    )
      return null;
    const doc = await refs.revision(revisionKey({ kind, id, revision })).get();
    return doc.exists ? hydrate(String(doc.get("value"))) : null;
  }
  async transact<T>(
    tenantId: string,
    action: (transaction: AmsTransaction) => Promise<T>,
  ): Promise<T> {
    const refs = this.refs(tenantId);
    // The SDK may run this callback more than once (contention retries), so every
    // buffer is created per attempt. Nothing reaches Firestore until the action
    // resolves; a thrown error discards the attempt with no writes.
    return this.db
      .runTransaction(async (tx) => {
        const attempt = new BufferedAttempt(tx, refs, (kind, id) =>
          this.recordRef(tenantId, kind, id),
        );
        const result = await action(attempt.api());
        // A trusted background workflow may bind its journal to the same commit.
        // The guard performs reads first and returns only its buffered writes.
        const finish = await this.commitGuard?.(tenantId, tx, result);
        await attempt.flush();
        finish?.();
        return result;
      })
      .catch((error: unknown) => {
        // A create-only document (revision, receipt, audit, unique key) already
        // existed at commit time: another writer got there first. Nothing was written.
        if ((error as { code?: unknown })?.code === 6)
          throw new AmsError(
            409,
            "write_conflict",
            "Another change was saved at the same time. Reload and try again.",
          );
        throw error;
      });
  }
}

type Refs = ReturnType<FirestoreAmsRepository["refs"]>;
class BufferedAttempt {
  private consumedPromotion?: DocumentReference;
  private records = new Map<string, { record: AmsRecord; value: string }>();
  private revisions = new Map<string, string>();
  private receipts = new Map<string, string>();
  private audits = new Map<number, string>();
  /** Keys given back in this transaction: draft downloads and directory names. */
  private releasedDownloads = new Set<string>();
  private keys = new Map<string, string>();
  private epochs = new Map<string, number>();
  private storedEpochs = new Map<string, number>();
  private storedKeys = new Map<string, string | null>();
  private storedSequence: number | null = null;
  constructor(
    private tx: Transaction,
    private refs: Refs,
    private recordRef: (kind: AmsKind, id: string) => DocumentReference,
  ) {}
  /** What this attempt has read. Nobody else can change it before the commit. */
  private reads = new Map<string, Promise<DocumentSnapshot>>();
  private read(ref: DocumentReference): Promise<DocumentSnapshot> {
    let read = this.reads.get(ref.path);
    if (!read) this.reads.set(ref.path, (read = this.tx.get(ref)));
    return read;
  }
  private async epoch(id: string) {
    const buffered = this.epochs.get(id);
    if (buffered !== undefined) return buffered;
    let stored = this.storedEpochs.get(id);
    // An account that begins in this transaction has nothing stored yet.
    if (this.revisions.has(revisionKey({ kind: "accounts", id, revision: 1 })))
      stored = 0;
    if (stored === undefined) {
      const doc = await this.read(this.refs.epoch(id));
      stored = Number(doc.exists ? doc.get("epoch") : 0);
      this.storedEpochs.set(id, stored);
    }
    return stored;
  }
  private async keyOwner(key: string) {
    if (this.releasedDownloads.has(key)) return null;
    const existing = this.keys.get(key) ?? this.storedKeys.get(key);
    if (existing !== undefined) return existing;
    const doc = await this.read(this.refs.key(key));
    const owner = doc.exists ? String(doc.get("recordId")) : null;
    this.storedKeys.set(key, owner);
    return owner;
  }
  api(): AmsTransaction {
    return {
      portalRequest: async (id) => {
        if (!SAFE_ID.test(id) || RESERVED_ID.test(id)) return null;
        const doc = await this.read(this.refs.portalRequest(id));
        return doc.exists ? JSON.parse(String(doc.get("value"))) : null;
      },
      consumeFormPromotion: async (attempt, submissionId) => {
        const ref = this.refs.promotion(attempt);
        const entry = await this.read(ref);
        if (
          !entry.exists ||
          entry.get("recovering") ||
          entry.get("tenantId") !== this.refs.tenantId ||
          entry.get("submissionId") !== submissionId
        )
          throw new AmsError(
            409,
            "upload_expired",
            "The file reservation expired. Send the form again.",
          );
        this.consumedPromotion = ref;
      },
      revision: async (kind, id, revision) => {
        assertKind(kind);
        if (
          !SAFE_ID.test(id) ||
          !Number.isSafeInteger(revision) ||
          revision < 1
        )
          return null;
        const key = revisionKey({ kind, id, revision });
        const buffered = this.revisions.get(key);
        if (buffered) return hydrate(buffered);
        const doc = await this.read(this.refs.revision(key));
        return doc.exists ? hydrate(doc.get("value")) : null;
      },
      directoryEpoch: async () => {
        const doc = await this.read(this.refs.counters);
        return Number(doc.exists ? (doc.get("accountSequence") ?? 0) : 0);
      },
      accountEpoch: (id) => this.epoch(id),
      advanceAccountEpoch: async (id) => {
        const next = (await this.epoch(id)) + 1;
        this.epochs.set(id, next);
        return next;
      },
      get: async <K extends AmsKind>(kind: K, id: string) => {
        assertKind(kind);
        if (typeof id !== "string" || !SAFE_ID.test(id)) return null;
        const ref = this.recordRef(kind, id);
        const buffered = this.records.get(`${kind}/${id}`);
        if (buffered) return hydrate<K>(buffered.value);
        const doc = await this.read(ref);
        return doc.exists ? hydrate<K>(String(doc.get("value"))) : null;
      },
      put: (record) => {
        assertKind(record.kind);
        if (!SAFE_ID.test(record.id))
          throw new AmsError(400, "invalid_record", "Invalid record identity.");
        const key = revisionDocId(record);
        // Mirrors SQLite's revision primary key within the transaction; a clash with
        // an already-committed revision fails the commit (create precondition).
        if (this.revisions.has(key))
          throw new AmsError(
            409,
            "revision_conflict",
            "This record revision was already written.",
          );
        const value = JSON.stringify(record);
        this.records.set(`${record.kind}/${record.id}`, { record, value });
        this.revisions.set(key, value);
      },
      receipt: async (id) => {
        const buffered = this.receipts.get(id);
        if (buffered !== undefined) return JSON.parse(buffered) as AmsReceipt;
        const doc = await this.read(this.refs.receipt(id));
        return doc.exists
          ? (JSON.parse(String(doc.get("value"))) as AmsReceipt)
          : null;
      },
      saveReceipt: (id, value) => {
        if (this.receipts.has(id))
          throw new AmsError(
            409,
            "idempotency_conflict",
            "This request identifier was already used for another change.",
          );
        this.receipts.set(id, JSON.stringify(value));
      },
      nextSequence: async () => {
        if (this.storedSequence === null) {
          const doc = await this.read(this.refs.counters);
          this.storedSequence = Number(
            doc.exists ? (doc.get("auditSequence") ?? 0) : 0,
          );
        }
        return Math.max(this.storedSequence, ...this.audits.keys()) + 1;
      },
      keyOwner: (key) => this.keyOwner(key),
      unique: async (key, recordId) => {
        const existing = await this.keyOwner(key);
        if (existing !== null && existing !== recordId) throw duplicate();
        if (existing === null) this.keys.set(key, recordId);
      },
      release: async (key, recordId) => {
        const doc = await this.read(this.refs.key(key));
        if (doc.exists && doc.get("recordId") === recordId)
          this.releasedDownloads.add(key);
      },
      releaseDraftDownload: async (key, policyId) => {
        const doc = await this.read(this.refs.key(key));
        if (!doc.exists || doc.get("recordId") !== policyId)
          throw new AmsError(
            409,
            "download_state",
            "The original is no longer reserved for this draft.",
          );
        this.releasedDownloads.add(key);
      },
      audit: (audit) => {
        sequenceDocId(audit.sequence);
        if (this.audits.has(audit.sequence))
          throw new AmsError(
            409,
            "audit_conflict",
            "This audit sequence was already written.",
          );
        this.audits.set(audit.sequence, JSON.stringify(audit));
      },
    };
  }
  /**
   * Applies every buffered write to the Firestore transaction. Any read still
   * needed (the audit counter) happens first, so reads precede all writes.
   */
  async flush() {
    const { tx, refs } = this;
    if (this.audits.size && this.storedSequence === null) {
      const doc = await this.read(refs.counters);
      this.storedSequence = Number(
        doc.exists ? (doc.get("auditSequence") ?? 0) : 0,
      );
    }
    if (this.consumedPromotion) tx.delete(this.consumedPromotion);
    for (const { record, value } of this.records.values())
      tx.set(
        this.recordRef(record.kind, record.id),
        {
        id: record.id,
        kind: record.kind,
        queueKey:
          record.kind === "reminders"
            ? ((record.data as { queueKey?: string | null }).queueKey ?? null)
            : null,
        value,
        ...indexFields(record),
        ...(this.revisions.has(revisionKey({ ...record, revision: 1 }))
          ? textFields(record)
          : {}),
        },
        // What was read inside a document's file outlives a change to its record.
        { merge: record.kind === "documents" },
      );
    // An agency's first change: nothing was stored before it, so nothing lacks the fields.
    if (this.audits.size && !this.storedSequence)
      tx.set(refs.recordIndex, { version: RECORD_INDEX_VERSION });
    for (const [key, value] of this.revisions)
      tx.create(refs.revision(key), { value });
    for (const [id, value] of this.receipts)
      tx.create(refs.receipt(id), { id, value });
    for (const key of this.releasedDownloads) tx.delete(refs.key(key));
    for (const [key, recordId] of this.keys)
      tx.create(refs.key(key), { key, recordId });
    for (const [id, epoch] of this.epochs)
      tx.set(refs.epoch(id), { id, epoch });
    if (this.audits.size) {
      for (const [sequence, value] of this.audits)
        tx.create(refs.audit(sequence), {
          sequence,
          value,
          ...auditFields(JSON.parse(value) as AmsAudit),
        });
      const highest = Math.max(...this.audits.keys());
      if (highest > (this.storedSequence ?? 0))
        tx.set(
          refs.counters,
          {
            auditSequence: highest,
            ...([...this.records.values()].some(({ record }) => record.kind === "accounts") &&
              { accountSequence: highest }),
          },
          { merge: true },
        );
    }
  }
}
