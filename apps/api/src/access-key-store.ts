import type { DatabaseSync } from "node:sqlite";
import type { Firestore } from "firebase-admin/firestore";
import type { SqliteExclusive } from "./chat.js";
import { AmsError } from "./repository.js";

/** `read` can look things up; `write` can also create and change records. */
export type AccessKeyScope = "read" | "write";
/** What the server keeps for a key. The key itself is shown once and never stored. */
export interface AccessKey {
  id: string;
  /** SHA-256 of the key. */
  hash: string;
  name: string;
  scope: AccessKeyScope;
  /** The team member the key acts as. */
  issuedBy: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  /** The key's last four characters, so people can tell their keys apart. */
  hint: string;
}
/** Most keys one agency may hold at a time, expired ones included. */
export const MAX_ACCESS_KEYS = 20;
export interface AccessKeyStore {
  list(tenant: string): Promise<AccessKey[]>;
  resolve(hash: string): Promise<{ tenant: string; key: AccessKey } | null>;
  /** Saves a key, unless the agency already holds MAX_ACCESS_KEYS. */
  issue(tenant: string, key: AccessKey): Promise<void>;
  /** Deletes a key and returns it, or null when the agency has no such key. */
  revoke(tenant: string, id: string): Promise<AccessKey | null>;
  used(tenant: string, id: string, at: string): Promise<void>;
}
function full() {
  return new AmsError(
    409,
    "access_key_limit",
    `An agency can hold ${MAX_ACCESS_KEYS} access keys. Revoke one you no longer use first.`,
  );
}
const newestFirst = (keys: AccessKey[]) =>
  keys.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const parse = (row: Record<string, unknown> | undefined) =>
  row ? (JSON.parse(String(row.value)) as AccessKey) : null;

export class SqliteAccessKeyStore implements AccessKeyStore {
  private ready: Promise<void>;
  constructor(private database: SqliteExclusive) {
    this.ready = database.exclusive((db) =>
      db.exec(
        "CREATE TABLE IF NOT EXISTS ams_access_keys(tenant TEXT NOT NULL,id TEXT NOT NULL,hash TEXT UNIQUE NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant,id))",
      ),
    );
  }
  private async run<T>(action: (db: DatabaseSync) => T) {
    await this.ready;
    return this.database.exclusive(action);
  }
  list(tenant: string) {
    return this.run((db) =>
      newestFirst(
        db
          .prepare("SELECT value FROM ams_access_keys WHERE tenant=?")
          .all(tenant)
          .map((row) => parse(row)!),
      ),
    );
  }
  resolve(hash: string) {
    return this.run((db) => {
      const row = db
        .prepare("SELECT tenant,value FROM ams_access_keys WHERE hash=?")
        .get(hash);
      return row ? { tenant: String(row.tenant), key: parse(row)! } : null;
    });
  }
  issue(tenant: string, key: AccessKey) {
    // One synchronous step on the shared connection, so the count cannot change under it.
    return this.run((db) => {
      const held = Number(
        db
          .prepare("SELECT COUNT(*) AS held FROM ams_access_keys WHERE tenant=?")
          .get(tenant)!.held,
      );
      if (held >= MAX_ACCESS_KEYS) throw full();
      db.prepare("INSERT INTO ams_access_keys VALUES(?,?,?,?)").run(
        tenant,
        key.id,
        key.hash,
        JSON.stringify(key),
      );
    });
  }
  revoke(tenant: string, id: string) {
    return this.run((db) =>
      parse(
        db
          .prepare(
            "DELETE FROM ams_access_keys WHERE tenant=? AND id=? RETURNING value",
          )
          .get(tenant, id),
      ),
    );
  }
  used(tenant: string, id: string, at: string) {
    return this.run((db) => {
      db.prepare(
        "UPDATE ams_access_keys SET value=json_set(value,'$.lastUsedAt',?) WHERE tenant=? AND id=?",
      ).run(at, tenant, id);
    });
  }
}

/** One document per key in `ams_access_keys`, named by the key's id. */
export class FirestoreAccessKeyStore implements AccessKeyStore {
  constructor(private db: Firestore) {}
  private keys() {
    return this.db.collection("ams_access_keys");
  }
  private held(tenant: string) {
    return this.keys().where("tenant", "==", tenant);
  }
  async list(tenant: string) {
    return newestFirst(
      (await this.held(tenant).get()).docs.map(
        (doc) => doc.get("key") as AccessKey,
      ),
    );
  }
  async resolve(hash: string) {
    const [doc] = (await this.keys().where("hash", "==", hash).limit(1).get())
      .docs;
    return doc
      ? { tenant: String(doc.get("tenant")), key: doc.get("key") as AccessKey }
      : null;
  }
  async issue(tenant: string, key: AccessKey) {
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(this.held(tenant))).size >= MAX_ACCESS_KEYS)
        throw full();
      tx.create(this.keys().doc(key.id), { tenant, hash: key.hash, key });
    });
  }
  async revoke(tenant: string, id: string) {
    const ref = this.keys().doc(id);
    return this.db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      if (!doc.exists || doc.get("tenant") !== tenant) return null;
      tx.delete(ref);
      return doc.get("key") as AccessKey;
    });
  }
  async used(tenant: string, id: string, at: string) {
    const ref = this.keys().doc(id);
    await this.db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      if (doc.exists && doc.get("tenant") === tenant)
        tx.update(ref, { "key.lastUsedAt": at });
    });
  }
}
