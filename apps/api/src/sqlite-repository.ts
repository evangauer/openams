import { DatabaseSync } from "node:sqlite";
import {
  documentTextInfo,
  isReadable,
  READABLE,
  type DocumentText,
} from "./document-text.js";
import {
  AmsAccountSchema,
  AmsCertificateSchema,
  AmsPolicySchema,
  AmsTaskSchema,
  POLICY_NUMBER_SEPARATORS,
  searchTerms,
  type AmsAudit,
  type AmsDocumentTextInfo,
  type AmsKind,
  type AmsPage,
  type AmsRecord,
} from "@openams/contracts";
import {
  AmsError,
  auditMatchesAccount,
  type AmsQuery,
  decodeCursor,
  encodeCursor,
  listFingerprint,
  matches,
  recentAt,
  recordLinks,
  revisionKey,
  SEARCH_FIELDS,
  type AmsReceipt,
  type AmsRepository,
  type AmsTransaction,
  type LinkedKind,
  type RecordLink,
} from "./repository.js";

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
const ACCOUNT = "json_extract(value,'$.data.accountId')";
/** recentAt() in SQL. */
const RECENT =
  "coalesce(CASE kind WHEN 'notes' THEN json_extract(value,'$.data.occurredAt') WHEN 'correspondence' THEN json_extract(value,'$.data.messageAt') END,json_extract(value,'$.createdAt'))";
const ARCHIVED = "json_extract(value,'$.archivedAt')";
const STATUS = `CASE WHEN ${ARCHIVED} IS NOT NULL THEN 'archived' ELSE coalesce(json_extract(value,'$.data.status'),json_extract(value,'$.data.stage'),'') END`;
/** What a search reads in a record, in SQL. */
const searchText = (kind: AmsKind) =>
  SEARCH_FIELDS[kind]
    ?.map((field) => `coalesce(json_extract(value,'$.data.${field}'),'')`)
    .join("||' '||") ?? "value";
const READ = `json_extract(value,'$.data.mediaType') IN (${READABLE.map((type) => `'${type}'`).join(",")})`;
/** policyNumberKey() in SQL. */
const NUMBER_KEY = [...POLICY_NUMBER_SEPARATORS].reduce(
  (sql, char) => `replace(${sql},'${char}','')`,
  "upper(json_extract(value,'$.data.number'))",
);
/** recordLinks() in SQL: the kind each link is on, and the indexed value to look up. */
const LINKS = {
  number: { kind: "policies", value: NUMBER_KEY },
  previous: {
    kind: "policies",
    value: "json_extract(value,'$.data.previousPolicyId')",
  },
  expires: {
    kind: "policies",
    value: "json_extract(value,'$.data.expirationDate')",
  },
  policy: {
    kind: "policychanges",
    value: "json_extract(value,'$.data.policyId')",
  },
} as const;
/** Most records one list request checks before returning a cursor. */
const LIST_SCAN_LIMIT = 1000;
/** Durable isolated-development adapter. Never selected by production's repository factory. */
export class SqliteAmsRepository implements AmsRepository {
  private db: DatabaseSync;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS ams_records(tenant TEXT NOT NULL,kind TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant,kind,id));
      CREATE TABLE IF NOT EXISTS ams_receipts(tenant TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant,id));
      CREATE TABLE IF NOT EXISTS ams_audit(tenant TEXT NOT NULL,sequence INTEGER NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant,sequence));
      CREATE TABLE IF NOT EXISTS ams_revisions(tenant TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant,id));`);
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS ams_reminders_due ON ams_records(tenant, json_extract(value,'$.data.queueKey')) WHERE kind='reminders'",
    );
    // Expression indexes: SQLite builds them from the stored records when an existing
    // file is opened, so there is nothing to backfill.
    this.db.exec(`CREATE INDEX IF NOT EXISTS ams_records_account ON ams_records(tenant,kind,${ACCOUNT},id);
      CREATE INDEX IF NOT EXISTS ams_records_recent ON ams_records(tenant,kind,${RECENT},id);
      CREATE INDEX IF NOT EXISTS ams_records_status ON ams_records(tenant,kind,${STATUS},${RECENT},id);
      CREATE INDEX IF NOT EXISTS ams_audit_account ON ams_audit(tenant,json_extract(value,'$.accountId'),sequence);
      CREATE INDEX IF NOT EXISTS ams_audit_accounts ON ams_audit(tenant,sequence) WHERE json_extract(value,'$.accountIds') IS NOT NULL;`);
    for (const [name, { kind, value }] of Object.entries(LINKS))
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS ams_link_${name} ON ams_records(tenant,${value}) WHERE kind='${kind}'`,
      );
    this.indexAuditRecords();
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS ams_account_changes ON ams_audit_records(tenant,sequence) WHERE record GLOB 'accounts/*'",
    );
    this.indexAccountNames();
    // Read from the files themselves (document-text.ts). A PDF or picture
    // without a row is waiting.
    // `value` is the DocumentText without its text. An earlier layout is read again.
    const layout = this.db.prepare("PRAGMA table_info(ams_document_text)").all();
    if (layout.length && !layout.some((column) => column.name === "scan_at"))
      this.db.exec("DROP TABLE ams_document_text");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS ams_document_text(tenant TEXT NOT NULL,id TEXT NOT NULL,state TEXT NOT NULL,value TEXT NOT NULL,text TEXT NOT NULL,attempts INTEGER NOT NULL,retry_at TEXT,scan_at TEXT,PRIMARY KEY(tenant,id))",
    );
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS ams_document_scans ON ams_document_text(tenant,scan_at) WHERE scan_at IS NOT NULL",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS ams_account_epochs(tenant TEXT NOT NULL,id TEXT NOT NULL,epoch INTEGER NOT NULL,PRIMARY KEY(tenant,id))",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS ams_keys(tenant TEXT NOT NULL,key TEXT NOT NULL,record_id TEXT NOT NULL,PRIMARY KEY(tenant,key))",
    );
  }
  /** One account can have several name readings, so they need their own rows. */
  private indexAccountNames() {
    if (
      this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='ams_account_names_add'")
        .get()
    )
      return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // A writer from before name indexing leaves a blank link. Current writers
      // replace it with the real links in the same transaction.
      const mark = `WHEN NEW.kind='accounts' BEGIN
        INSERT INTO ams_account_names VALUES(NEW.tenant,NEW.id,'') ON CONFLICT DO NOTHING;
      END`;
      this.db.exec(`CREATE TABLE IF NOT EXISTS ams_account_names(tenant TEXT NOT NULL,id TEXT NOT NULL,link TEXT NOT NULL,PRIMARY KEY(tenant,id,link)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS ams_link_name ON ams_account_names(tenant,link);
        CREATE TRIGGER IF NOT EXISTS ams_account_names_add AFTER INSERT ON ams_records ${mark};
        CREATE TRIGGER IF NOT EXISTS ams_account_names_change AFTER UPDATE ON ams_records ${mark};`);
      for (const row of this.db
        .prepare("SELECT tenant,value FROM ams_records WHERE kind='accounts'")
        .iterate())
        this.saveAccountNames(String(row.tenant), hydrate<"accounts">(String(row.value)));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private saveAccountNames(tenant: string, record: AmsRecord) {
    this.db
      .prepare("DELETE FROM ams_account_names WHERE tenant=? AND id=?")
      .run(tenant, record.id);
    const add = this.db.prepare("INSERT INTO ams_account_names VALUES(?,?,?)");
    for (const link of recordLinks(record)) add.run(tenant, record.id, link);
  }
  /** Which change-log entries saved a record. The trigger keeps it once it exists. */
  private indexAuditRecords() {
    if (
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='ams_audit_records_add'",
        )
        .get()
    )
      return;
    const rows = (audit: string, from = "") =>
      `INSERT OR IGNORE INTO ams_audit_records SELECT ${audit}.tenant,json_extract(r.value,'$.kind')||'/'||json_extract(r.value,'$.id'),${audit}.sequence FROM ${from}json_each(${audit}.value,'$.records') r`;
    this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS ams_audit_records(tenant TEXT NOT NULL,record TEXT NOT NULL,sequence INTEGER NOT NULL,PRIMARY KEY(tenant,record,sequence)) WITHOUT ROWID;
      ${rows("ams_audit", "ams_audit,")};
      CREATE TRIGGER IF NOT EXISTS ams_audit_records_add AFTER INSERT ON ams_audit BEGIN ${rows("NEW")}; END;
      COMMIT;`);
  }
  linked<K extends LinkedKind>(tenant: string, kind: K, links: RecordLink[]) {
    return this.serial(() => {
      if (kind === "accounts") {
        const wanted = new Set(links);
        return this.db
          .prepare(`SELECT value FROM ams_records WHERE tenant=? AND kind='accounts' AND id IN (
            SELECT id FROM ams_account_names WHERE tenant=? AND link IN (SELECT value FROM json_each(?))
          )`)
          .all(tenant, tenant, JSON.stringify([...wanted, ""]))
          .map((row) => hydrate<K>(String(row.value)))
          .filter((record) => recordLinks(record).some((link) => wanted.has(link)));
      }
      const found = new Map<string, AmsRecord<K>>();
      for (const link of new Set(links)) {
        const at = link.indexOf(":");
        const field = LINKS[link.slice(0, at) as keyof typeof LINKS];
        if (field?.kind !== kind) continue;
        for (const row of this.db
          .prepare(
            `SELECT value FROM ams_records WHERE tenant=? AND kind='${field.kind}' AND ${field.value}=?`,
          )
          .iterate(tenant, link.slice(at + 1))) {
          const record: AmsRecord<K> = hydrate<K>(String(row.value));
          found.set(record.id, record);
        }
      }
      return [...found.values()];
    });
  }
  recordHistory(tenant: string, kind: AmsKind, id: string) {
    return this.serial(() =>
      this.db
        .prepare(
          "SELECT a.value FROM ams_audit_records r JOIN ams_audit a ON a.tenant=r.tenant AND a.sequence=r.sequence WHERE r.tenant=? AND r.record=? ORDER BY r.sequence",
        )
        .all(tenant, `${kind}/${id}`)
        .map((row) => JSON.parse(String(row.value)) as AmsAudit),
    );
  }
  async dueReminders(tenant: string, date: string, limit = 100) {
    return this.serial(() =>
      this.db
        .prepare(
          "SELECT value FROM ams_records WHERE tenant=? AND kind='reminders' AND json_extract(value,'$.data.queueKey') >= '0000' AND json_extract(value,'$.data.queueKey') <= ? ORDER BY json_extract(value,'$.data.queueKey') LIMIT ?",
        )
        .all(tenant, `${date}:~`, limit)
        .map((row) => hydrate<"reminders">(String(row.value))),
    );
  }
  private serial<T>(run: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
  private read<K extends AmsKind>(
    tenant: string,
    kind: K,
    id: string,
  ): AmsRecord<K> | null {
    const row = this.db
      .prepare(
        "SELECT value FROM ams_records WHERE tenant=? AND kind=? AND id=?",
      )
      .get(tenant, kind, id);
    return row ? hydrate<K>(String(row.value)) : null;
  }
  get<K extends AmsKind>(tenant: string, kind: K, id: string) {
    return this.serial(() => this.read(tenant, kind, id));
  }
  list<K extends AmsKind>(
    tenant: string,
    kind: K,
    options: AmsQuery,
  ): Promise<AmsPage<AmsRecord<K>>> {
    return this.serial(() => {
      const fingerprint = listFingerprint(tenant, kind, options);
      const after = decodeCursor(options.cursor, fingerprint);
      const recent = options.order === "recent";
      const inside = kind === "documents" && options.search ? options.search : null;
      // SQL narrows to candidates through an index; matches() below decides.
      const where = ["tenant=?", "kind=?"];
      const values: (string | number)[] = [tenant, kind];
      const accounts =
        options.accountIds ?? (options.accountId ? [options.accountId] : null);
      if (accounts) {
        where.push(
          `${kind === "accounts" ? "id" : ACCOUNT} IN (${accounts.map(() => "?").join(",") || "NULL"})`,
        );
        values.push(...accounts);
      }
            if (options.includeArchived === "only") where.push(`${STATUS}='archived'`);
      else if (options.status && options.includeArchived === "false") {
        where.push(`${STATUS}=?`);
        values.push(options.status);
      } else if (options.includeArchived === "false")
        where.push(`${ARCHIVED} IS NULL`);
      const unsearched =
        inside && !after ? this.unsearched(where, values) : undefined;
      const has = inside
        ? `(${searchText(kind)} LIKE ? OR EXISTS(SELECT 1 FROM ams_document_text t WHERE t.tenant=ams_records.tenant AND t.id=ams_records.id AND t.text LIKE ?))`
        : `${searchText(kind)} LIKE ?`;
      for (const ways of searchTerms(options.search ?? "")) {
        // LIKE ignores case for ASCII only; other words are left to matches().
        const likes = ways.map((way) => way.filter((phrase) => /^[a-z0-9-]+$/.test(phrase)));
        if (!likes.every((way) => way.length)) continue;
        where.push(`(${likes.map((way) => way.map(() => has).join(" AND ")).join(" OR ")})`);
        for (const phrase of likes.flat())
          values.push(...Array(inside ? 2 : 1).fill(`%${phrase.replaceAll("-", "%")}%`));
      }
      if (after && recent) {
        where.push(`(${RECENT},id) < (?,?)`);
        values.push(after.at ?? "", after.id);
      } else if (after) {
        where.push("id>?");
        values.push(after.id);
      }
      const rows = this.db
        .prepare(
          `SELECT id,value FROM ams_records WHERE ${where.join(" AND ")} ORDER BY ${recent ? `${RECENT} DESC,id DESC` : "id"} LIMIT ${LIST_SCAN_LIMIT + 1}`,
        )
        .iterate(...values);
      const items: AmsRecord<K>[] = [];
      let last: AmsRecord<K> | null = null;
      const texts: Record<string, AmsDocumentTextInfo> = {};
      let scanned = 0;
      const page = (nextCursor: string | null): AmsPage<AmsRecord<K>> => ({
        items,
        nextCursor,
        ...(inside ? { texts } : {}),
        ...(unsearched ? { unsearched } : {}),
      });
      const next = () =>
        last &&
        encodeCursor(
          { id: last.id, ...(recent ? { at: recentAt(last) } : {}) },
          fingerprint,
        );
      for (const row of rows) {
        // Another row exists past a full page or a finished scan.
        if (items.length === options.limit || scanned === LIST_SCAN_LIMIT)
          return page(next());
        scanned += 1;
        const record: AmsRecord<K> = hydrate<K>(String(row.value));
        last = record;
        const text = inside && isReadable(record) ? this.text(tenant, record.id) : null;
        if (!matches(record, options, text?.text)) continue;
        items.push(record);
        if (inside && isReadable(record))
          texts[record.id] = documentTextInfo(text, inside);
      }
      return page(null);
    });
  }
  private text(tenant: string, id: string) {
    const row = this.db
      .prepare(
        "SELECT value,text FROM ams_document_text WHERE tenant=? AND id=? AND state<>'waiting'",
      )
      .get(tenant, id);
    return row
      ? ({ ...JSON.parse(String(row.value)), text: String(row.text) } as DocumentText)
      : null;
  }
  /** How many of the files a search covers it can't look inside, or not fully. */
  private unsearched(where: string[], values: (string | number)[]) {
    const counts = { waiting: 0, scans: 0, pictures: 0, incomplete: 0 };
    for (const row of this.db
      .prepare(
        `SELECT coalesce((SELECT CASE WHEN scan_at IS NULL THEN state ELSE 'scan' END FROM ams_document_text t WHERE t.tenant=ams_records.tenant AND t.id=ams_records.id),'waiting') AS state,count(*) AS n FROM ams_records WHERE ${where.join(" AND ")} AND ${READ} GROUP BY 1`,
      )
      .all(...values))
      if (row.state === "waiting") counts.waiting += Number(row.n);
      else if (row.state === "scan") counts.scans += Number(row.n);
      else if (row.state === "no_words") counts.pictures += Number(row.n);
      else if (row.state !== "read") counts.incomplete += Number(row.n);
    return counts;
  }
  documentsToRead(tenant: string, now: string, limit: number) {
    return this.serial(() =>
      this.db
        .prepare(
          `SELECT value,(SELECT attempts FROM ams_document_text t WHERE t.tenant=ams_records.tenant AND t.id=ams_records.id) AS attempts FROM ams_records WHERE tenant=? AND kind='documents' AND NOT EXISTS(SELECT 1 FROM ams_document_text t WHERE t.tenant=ams_records.tenant AND t.id=ams_records.id AND (t.retry_at IS NULL OR t.retry_at>?)) AND ${READ} ORDER BY ${RECENT},id LIMIT ?`,
        )
        .all(tenant, now, limit)
        .map((row) => ({
          document: hydrate<"documents">(String(row.value)),
          attempts: Number(row.attempts ?? 0),
        })),
    );
  }
  saveDocumentText(
    tenant: string,
    id: string,
    value: DocumentText | { attempts: number; retryAt: string },
  ) {
    return "retryAt" in value
      ? this.keepText(tenant, id, ["waiting", "{}", "", value.attempts, value.retryAt, null])
      : this.saveScanText(tenant, id, value, {
          attempts: 0,
          retryAt: new Date().toISOString(),
        });
  }
  saveScanText(
    tenant: string,
    id: string,
    { text, ...value }: DocumentText,
    next: { attempts: number; retryAt: string },
  ) {
    const scanAt = value.scan.pending.length ? next.retryAt : null;
    return this.keepText(tenant, id, [
      value.state,
      JSON.stringify(value),
      text,
      scanAt ? next.attempts : 0,
      null,
      scanAt,
    ]);
  }
  scansToRead(tenant: string, now: string, limit: number) {
    return this.serial(() =>
      this.db
        .prepare(
          "SELECT id,attempts FROM ams_document_text WHERE tenant=? AND scan_at<=? ORDER BY scan_at,id LIMIT ?",
        )
        .all(tenant, now, limit)
        .flatMap((row) => {
          const document = this.read(tenant, "documents", String(row.id));
          const text = this.text(tenant, String(row.id));
          return document && text
            ? [{ document, text, attempts: Number(row.attempts) }]
            : [];
        }),
    );
  }
  private keepText(tenant: string, id: string, row: (string | number | null)[]) {
    return this.serial(() => {
      // Only beside a record that still exists: a demo agency may be gone by now.
      this.db
        .prepare(
          "INSERT OR REPLACE INTO ams_document_text SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM ams_records WHERE tenant=? AND kind='documents' AND id=?)",
        )
        .run(tenant, id, ...row, tenant, id);
    });
  }
  history(
    tenant: string,
    accountId?: string | string[],
    before = Number.MAX_SAFE_INTEGER,
    limit = 50,
  ): Promise<AmsPage<AmsAudit>> {
    return this.serial(() => {
      const scope = accountId === undefined ? [] : [accountId].flat();
      const rows = this.db
        .prepare(
          `SELECT sequence,value FROM ams_audit WHERE tenant=? AND sequence<? ${
            scope.length
              ? // Entries about several accounts are few; auditMatchesAccount checks them.
                `AND sequence IN (SELECT sequence FROM ams_audit WHERE tenant=? AND json_extract(value,'$.accountId') IN (${scope.map(() => "?").join(",")}) UNION ALL SELECT sequence FROM ams_audit WHERE tenant=? AND json_extract(value,'$.accountIds') IS NOT NULL)`
              : ""
          } ORDER BY sequence DESC LIMIT 501`,
        )
        .all(
          tenant,
          before,
          ...(scope.length ? [tenant, ...scope, tenant] : []),
        );
      const items: AmsAudit[] = [];
      let last: number | null = null;
      for (const row of rows.slice(0, 500)) {
        const audit = JSON.parse(String(row.value)) as AmsAudit;
        last = audit.sequence;
        if (auditMatchesAccount(audit, accountId)) items.push(audit);
        if (items.length === limit) break;
      }
      return {
        items,
        nextCursor:
          last && (rows.length > 500 || items.length === limit)
            ? String(last)
            : null,
      };
    });
  }
  revision(tenant: string, kind: AmsKind, id: string, revision: number) {
    return this.serial(() => {
      const row = this.db
        .prepare("SELECT value FROM ams_revisions WHERE tenant=? AND id=?")
        .get(tenant, revisionKey({ kind, id, revision }));
      return row ? hydrate(String(row.value)) : null;
    });
  }
  transact<T>(
    tenant: string,
    action: (transaction: AmsTransaction) => Promise<T>,
  ): Promise<T> {
    return this.serial(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const epoch = (id: string) =>
          Number(
            this.db
              .prepare(
                "SELECT epoch FROM ams_account_epochs WHERE tenant=? AND id=?",
              )
              .get(tenant, id)?.epoch ?? 0,
          );
        const result = await action({
          portalRequest: async (id) => {
            const row = this.db
              .prepare("SELECT value FROM ams_portal WHERE tenant=? AND bucket='requests' AND id=?")
              .get(tenant, id);
            return row ? JSON.parse(String(row.value)) : null;
          },
          directoryEpoch: async () =>
            Number(
              this.db
                .prepare(
                  "SELECT MAX(sequence) AS latest FROM ams_audit_records WHERE tenant=? AND record GLOB 'accounts/*'",
                )
                .get(tenant)?.latest ?? 0,
            ),
          accountEpoch: async (id) => epoch(id),
          advanceAccountEpoch: async (id) => {
            const next = epoch(id) + 1;
            this.db
              .prepare(
                "INSERT INTO ams_account_epochs VALUES(?,?,?) ON CONFLICT(tenant,id) DO UPDATE SET epoch=excluded.epoch",
              )
              .run(tenant, id, next);
            return next;
          },
          get: async <K extends AmsKind>(kind: K, id: string) =>
            this.read(tenant, kind, id),
          revision: async (kind, id, revision) => {
            const row = this.db
              .prepare(
                "SELECT value FROM ams_revisions WHERE tenant=? AND id=?",
              )
              .get(tenant, revisionKey({ kind, id, revision }));
            return row ? hydrate(String(row.value)) : null;
          },
          put: (record) => {
            const encoded = JSON.stringify(record);
            this.db
              .prepare(
                "INSERT INTO ams_records VALUES(?,?,?,?) ON CONFLICT(tenant,kind,id) DO UPDATE SET value=excluded.value",
              )
              .run(tenant, record.kind, record.id, encoded);
            if (record.kind === "accounts") this.saveAccountNames(tenant, record);
            this.db
              .prepare("INSERT INTO ams_revisions VALUES(?,?,?)")
              .run(tenant, revisionKey(record), encoded);
          },
          receipt: async (id) => {
            const row = this.db
              .prepare("SELECT value FROM ams_receipts WHERE tenant=? AND id=?")
              .get(tenant, id);
            return row ? (JSON.parse(String(row.value)) as AmsReceipt) : null;
          },
          saveReceipt: (id, value) => {
            this.db
              .prepare("INSERT INTO ams_receipts VALUES(?,?,?)")
              .run(tenant, id, JSON.stringify(value));
          },
          nextSequence: async () =>
            Number(
              this.db
                .prepare(
                  "SELECT COALESCE(MAX(sequence),0)+1 AS next FROM ams_audit WHERE tenant=?",
                )
                .get(tenant)!.next,
            ),
          keyOwner: async (key) => {
            const row = this.db
              .prepare("SELECT record_id FROM ams_keys WHERE tenant=? AND key=?")
              .get(tenant, key);
            return row ? String(row.record_id) : null;
          },
          unique: async (key, recordId) => {
            const row = this.db
              .prepare(
                "SELECT record_id FROM ams_keys WHERE tenant=? AND key=?",
              )
              .get(tenant, key);
            if (row && row.record_id !== recordId)
              throw new AmsError(
                409,
                "duplicate_record",
                "A record with this policy term, invoice number, or external identity already exists.",
              );
            this.db
              .prepare(
                "INSERT INTO ams_keys VALUES(?,?,?) ON CONFLICT(tenant,key) DO NOTHING",
              )
              .run(tenant, key, recordId);
          },
          release: async (key, recordId) => {
            this.db
              .prepare(
                "DELETE FROM ams_keys WHERE tenant=? AND key=? AND record_id=?",
              )
              .run(tenant, key, recordId);
          },
          releaseDraftDownload: async (key, policyId) => {
            const { changes } = this.db
              .prepare(
                "DELETE FROM ams_keys WHERE tenant=? AND key=? AND record_id=?",
              )
              .run(tenant, key, policyId);
            if (changes !== 1)
              throw new AmsError(
                409,
                "download_state",
                "The original is no longer reserved for this draft.",
              );
          },
          audit: (audit) => {
            this.db
              .prepare("INSERT INTO ams_audit VALUES(?,?,?)")
              .run(tenant, audit.sequence, JSON.stringify(audit));
          },
        });
        this.db.exec("COMMIT");
        return result;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    });
  }
  /**
   * Deletes everything one tenant stored in this file, in every table that has a
   * `tenant` column (records, history, chat, mailbox review). Only for demo sandboxes.
   */
  deleteTenant(tenant: string) {
    if (!/^local_demo_[a-f0-9]{24}$/.test(tenant))
      throw new Error("Only a demo tenant can be deleted.");
    return this.exclusive((db) => {
      const tables = (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all() as { name: string }[]
      )
        .map((row) => row.name)
        .filter((name) => /^ams_[a-z_]+$/.test(name))
        .filter((name) =>
          (
            db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]
          ).some((column) => column.name === "tenant"),
        );
      db.exec("BEGIN");
      try {
        for (const name of tables)
          db.prepare(`DELETE FROM ${name} WHERE tenant=?`).run(tenant);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }
  /** Runs work on this connection between transactions; the chat store shares it. */
  exclusive<T>(run: (db: DatabaseSync) => T): Promise<T> {
    return this.serial(() => run(this.db));
  }
  close() {
    this.db.close();
  }
}
