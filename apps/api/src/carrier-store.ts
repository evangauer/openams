import {
  SqliteDeliveryStore,
  FirestoreDeliveryStore,
  cursorFor,
  type DeliveryStore,
} from "./carrier-deliveries.js";
import type { DatabaseSync } from "node:sqlite";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import type { SqliteExclusive } from "./chat.js";
import type { Al3Layout, DocumentFacts } from "@openams/contracts";
import { AmsError } from "./repository.js";

export type Grant = { hash: string; issuedBy: string; expiresAt: string };
export type CarrierFile = {
  sha256: string;
  name: string;
  bytes: number;
  receivedAt: string;
  receivedBy: string;
  /** "reader" marks a change file OpenAMS wrote from a layout reading. */
  source: "connector" | "manual" | "direct" | "reader";
  feed?: string;
  /** For a reader file: the download it was read from. */
  origin?: string;
  /** Reader parts made after checking for repeats across the entire input. */
  checkedTogether?: true;
  /** What reading this download on arrival produced. */
  reading?: ArrivalReading;
  /** For a change file or a document. One received before this was kept has none. */
  pending?: PendingWork;
  /** Transactions or rows that need the original, until the file is marked reviewed. */
  unread?: number;
  /** For a document: what it says about the policy it belongs to. */
  found?: DocumentFacts;
  /** For a document: the policies it was filed to. */
  filed?: { policyId: string; documentId: string; at: string; by: string }[];
  reviewedAt: string | null;
  reviewedBy: string | null;
};
/**
 * What a change file still waits for: a person to check it, OpenAMS to check it, or
 * OpenAMS to record what the agency's rules allow. A document waits for a person to
 * file it to its policy.
 */
export type PendingWork = "manager" | "check" | "rules" | "file" | "done";
const OPEN_WORK: PendingWork[] = ["manager", "check", "rules", "file"];
export type ArrivalReading = {
  at: string;
  /** The name of the layout used. Empty for a change file, which needs none. */
  layout: string;
  /** A change file that was too long for one check, kept as shorter ones. */
  split?: true;
  /** Transactions that read completely and were saved for review. */
  changes: number;
  /** Transactions that yielded no change and need the original. */
  unread: number;
  /** The change files written, in order. */
  files: string[];
  /** How many of those files have been checked against the policies. */
  checked?: number;
  /** Why the file as a whole could not be read. */
  problem?: string;
};
/** The agency's own description of where facts sit in its download files. */
export type StoredLayout = {
  layout: Al3Layout;
  savedAt: string;
  savedBy: string;
  /** Read and check each download with this layout when it arrives. Off unless set. */
  onArrival?: boolean;
};
export { cursorFor };
export interface CarrierStore {
  layout(tenant: string): Promise<StoredLayout | null>;
  /** Null removes the layout. */
  saveLayout(tenant: string, value: StoredLayout | null): Promise<void>;
  readonly direct: DeliveryStore;
  grant(tenant: string): Promise<Grant | null>;
  resolve(hash: string): Promise<{ tenant: string; grant: Grant } | null>;
  issue(tenant: string, grant: Grant): Promise<void>;
  revoke(tenant: string): Promise<void>;
  put(tenant: string, file: CarrierFile): Promise<void>;
  get(tenant: string, hash: string): Promise<CarrierFile | null>;
  list(tenant: string, before: string): Promise<CarrierFile[]>;
  review(tenant: string, hash: string, user: string): Promise<void>;
  /** Records the arrival reading once. A later call leaves the first. */
  annotate(tenant: string, hash: string, reading: ArrivalReading): Promise<void>;
  /** Every file with work left or parts nobody has looked at, oldest first. */
  open(tenant: string): Promise<CarrierFile[]>;
  mark(tenant: string, hash: string, state: FileState): Promise<void>;
}
export type FileState = Pick<CarrierFile, "pending" | "unread" | "found" | "filed">;
const oldestFirst = (files: CarrierFile[]) =>
  files.sort((a, b) => cursorFor(a).localeCompare(cursorFor(b)));
function conflict() {
  return new AmsError(
    409,
    "connector_exists",
    "Revoke the existing connector before pairing another.",
  );
}
const parse = <T>(row: Record<string, unknown> | undefined) =>
  row ? (JSON.parse(String(row.value)) as T) : null;
/** The index and the query share these words, so a long history is never scanned. */
const IS_OPEN = `(json_extract(value,'$.pending') IN (${OPEN_WORK.map((work) => `'${work}'`)}) OR json_extract(value,'$.unread')>0)`;
export class SqliteCarrierStore implements CarrierStore {
  readonly direct: DeliveryStore;
  private ready: Promise<void>;
  constructor(private database: SqliteExclusive) {
    this.direct = new SqliteDeliveryStore(database);
    this.ready = database.exclusive((db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS ams_carrier_keys(tenant TEXT PRIMARY KEY,hash TEXT UNIQUE NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ams_carrier_files(tenant TEXT NOT NULL,hash TEXT NOT NULL,cursor TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant,hash));
      CREATE INDEX IF NOT EXISTS ams_carrier_time ON ams_carrier_files(tenant,cursor);
      CREATE INDEX IF NOT EXISTS ams_carrier_open ON ams_carrier_files(tenant,cursor) WHERE ${IS_OPEN};
      CREATE TABLE IF NOT EXISTS ams_carrier_layouts(tenant TEXT PRIMARY KEY,value TEXT NOT NULL);`),
    );
  }
  private async run<T>(action: (db: DatabaseSync) => T) {
    await this.ready;
    return this.database.exclusive(action);
  }
  layout(tenant: string) {
    return this.run((db) =>
      parse<StoredLayout>(
        db
          .prepare("SELECT value FROM ams_carrier_layouts WHERE tenant=?")
          .get(tenant),
      ),
    );
  }
  saveLayout(tenant: string, value: StoredLayout | null) {
    return this.run((db) => {
      if (value)
        db.prepare(
          "INSERT INTO ams_carrier_layouts VALUES(?,?) ON CONFLICT(tenant) DO UPDATE SET value=excluded.value",
        ).run(tenant, JSON.stringify(value));
      else
        db.prepare("DELETE FROM ams_carrier_layouts WHERE tenant=?").run(
          tenant,
        );
    });
  }
  grant(tenant: string) {
    return this.run((db) =>
      parse<Grant>(
        db
          .prepare("SELECT value FROM ams_carrier_keys WHERE tenant=?")
          .get(tenant),
      ),
    );
  }
  resolve(hash: string) {
    return this.run((db) => {
      const row = db
        .prepare("SELECT tenant,value FROM ams_carrier_keys WHERE hash=?")
        .get(hash);
      return row
        ? { tenant: String(row.tenant), grant: parse<Grant>(row)! }
        : null;
    });
  }
  issue(tenant: string, grant: Grant) {
    return this.run((db) => {
      if (
        !db
          .prepare("INSERT OR IGNORE INTO ams_carrier_keys VALUES(?,?,?)")
          .run(tenant, grant.hash, JSON.stringify(grant)).changes
      )
        throw conflict();
    });
  }
  revoke(tenant: string) {
    return this.run((db) => {
      db.prepare("DELETE FROM ams_carrier_keys WHERE tenant=?").run(tenant);
    });
  }
  put(tenant: string, file: CarrierFile) {
    return this.run((db) => {
      db.prepare("INSERT OR IGNORE INTO ams_carrier_files VALUES(?,?,?,?)").run(
        tenant,
        file.sha256,
        cursorFor(file),
        JSON.stringify(file),
      );
    });
  }
  get(tenant: string, hash: string) {
    return this.run((db) =>
      parse<CarrierFile>(
        db
          .prepare(
            "SELECT value FROM ams_carrier_files WHERE tenant=? AND hash=?",
          )
          .get(tenant, hash),
      ),
    );
  }
  list(tenant: string, before: string) {
    return this.run((db) =>
      db
        .prepare(
          "SELECT value FROM ams_carrier_files WHERE tenant=? AND cursor<? ORDER BY cursor DESC LIMIT 51",
        )
        .all(tenant, before)
        .map((row) => parse<CarrierFile>(row)!),
    );
  }
  review(tenant: string, hash: string, user: string) {
    return this.run((db) => {
      db.prepare(
        "UPDATE ams_carrier_files SET value=json_remove(json_set(value,'$.reviewedAt',?,'$.reviewedBy',?),'$.unread') WHERE tenant=? AND hash=? AND json_extract(value,'$.reviewedAt') IS NULL",
      ).run(new Date().toISOString(), user, tenant, hash);
    });
  }
  annotate(tenant: string, hash: string, reading: ArrivalReading) {
    return this.run((db) => {
      db.prepare(
        "UPDATE ams_carrier_files SET value=json_set(value,'$.reading',json(?)) WHERE tenant=? AND hash=? AND json_extract(value,'$.reading') IS NULL",
      ).run(JSON.stringify(reading), tenant, hash);
    });
  }
  open(tenant: string) {
    return this.run((db) =>
      db
        .prepare(
          `SELECT value FROM ams_carrier_files WHERE tenant=? AND ${IS_OPEN} ORDER BY cursor`,
        )
        .all(tenant)
        .map((row) => parse<CarrierFile>(row)!),
    );
  }
  mark(tenant: string, hash: string, state: FileState) {
    return this.run((db) => {
      for (const [key, value] of Object.entries(state))
        db.prepare(
          `UPDATE ams_carrier_files SET value=json_set(value,'$.${key}',json(?)) WHERE tenant=? AND hash=?`,
        ).run(JSON.stringify(value), tenant, hash);
    });
  }
}

export class FirestoreCarrierStore implements CarrierStore {
  readonly direct: DeliveryStore;
  constructor(private db: Firestore) {
    this.direct = new FirestoreDeliveryStore(db);
  }
  private keys() {
    return this.db.collection("ams_carrier_keys");
  }
  private files(tenant: string) {
    return this.db
      .collection("tenants")
      .doc(tenant)
      .collection("carrier_files");
  }
  // Stored as text: a layout's code tables use arbitrary keys.
  private layoutRef(tenant: string) {
    return this.db
      .collection("tenants")
      .doc(tenant)
      .collection("carrier_settings")
      .doc("layout");
  }
  async layout(tenant: string) {
    const value = (await this.layoutRef(tenant).get()).get("value");
    return typeof value === "string"
      ? (JSON.parse(value) as StoredLayout)
      : null;
  }
  async saveLayout(tenant: string, value: StoredLayout | null) {
    if (value)
      await this.layoutRef(tenant).set({ value: JSON.stringify(value) });
    else await this.layoutRef(tenant).delete();
  }
  async grant(tenant: string) {
    return (
      ((await this.keys().doc(tenant).get()).data() as Grant | undefined) ??
      null
    );
  }
  async resolve(hash: string) {
    const [doc] = (await this.keys().where("hash", "==", hash).limit(1).get())
      .docs;
    return doc ? { tenant: doc.id, grant: doc.data() as Grant } : null;
  }
  async issue(tenant: string, grant: Grant) {
    const ref = this.keys().doc(tenant);
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) throw conflict();
      tx.create(ref, grant);
    });
  }
  async revoke(tenant: string) {
    await this.keys().doc(tenant).delete();
  }
  async put(tenant: string, file: CarrierFile) {
    const ref = this.files(tenant).doc(file.sha256);
    await this.db.runTransaction(async (tx) => {
      if (!(await tx.get(ref)).exists)
        tx.create(ref, { cursor: cursorFor(file), value: file });
    });
  }
  async get(tenant: string, hash: string) {
    return (
      ((await this.files(tenant).doc(hash).get()).get("value") as
        | CarrierFile
        | undefined) ?? null
    );
  }
  async list(tenant: string, before: string) {
    const page = await this.files(tenant)
      .orderBy("cursor", "desc")
      .startAfter(before)
      .limit(51)
      .get();
    return page.docs.map((doc) => doc.get("value") as CarrierFile);
  }
  async review(tenant: string, hash: string, user: string) {
    const ref = this.files(tenant).doc(hash);
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).get("value.reviewedAt") === null)
        tx.update(ref, {
          "value.reviewedAt": new Date().toISOString(),
          "value.reviewedBy": user,
          "value.unread": FieldValue.delete(),
        });
    });
  }
  async annotate(tenant: string, hash: string, reading: ArrivalReading) {
    const ref = this.files(tenant).doc(hash);
    await this.db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      if (doc.exists && doc.get("value.reading") === undefined)
        tx.update(ref, { "value.reading": reading });
    });
  }
  async open(tenant: string) {
    const files = this.files(tenant);
    const pages = await Promise.all([
      files.where("value.pending", "in", OPEN_WORK).get(),
      files.where("value.unread", ">", 0).get(),
    ]);
    return oldestFirst([
      ...new Map(
        pages
          .flatMap((page) => page.docs)
          .map((doc) => [doc.id, doc.get("value") as CarrierFile]),
      ).values(),
    ]);
  }
  async mark(tenant: string, hash: string, state: FileState) {
    await this.files(tenant)
      .doc(hash)
      .update(
        Object.fromEntries(
          Object.entries(state).map(([key, value]) => ["value." + key, value]),
        ),
      );
  }
}
