import type { Firestore } from "firebase-admin/firestore";
import type { DatabaseSync } from "node:sqlite";
import type { CarrierDelivery, CarrierFeed } from "@openams/contracts";
import type { SqliteExclusive } from "./chat.js";
import { AmsError, digest } from "./repository.js";
import type { CarrierFile } from "./carrier-store.js";

export const cursorFor = (file: CarrierFile) =>
  file.receivedAt + "_" + file.sha256;

export type FeedGrant = CarrierFeed & { hash: string };
type Change = {
  row: CarrierDelivery;
  create?: CarrierFile;
  conflict?: boolean;
  replayed?: boolean;
};
export type DeliveryLookup = Pick<CarrierDelivery, "feed" | "deliveryId">;
export interface DeliveryStore {
  lookup(tenant: string, queries: DeliveryLookup[]): Promise<CarrierDelivery[]>;
  feeds(tenant: string): Promise<FeedGrant[]>;
  resolve(hash: string): Promise<{ tenant: string; grant: FeedGrant } | null>;
  issue(tenant: string, grant: FeedGrant): Promise<void>;
  revoke(tenant: string, feed: string, pairing: string): Promise<void>;
  /** Swap a feed's key in one step. The old key stops; receipts keep their feed. */
  replace(tenant: string, pairing: string, grant: FeedGrant): Promise<void>;
  record(
    tenant: string,
    grant: FeedGrant,
    row: CarrierDelivery,
    phase: "reserve" | "confirm",
  ): Promise<Change>;
  list(tenant: string, before: string): Promise<CarrierDelivery[]>;
  find(
    tenant: string,
    feed: string,
    id: string,
  ): Promise<CarrierDelivery | null>;
}
const identity = (feed: string, id: string) => digest([feed, id]);
export const deliveryCursor = (r: CarrierDelivery) =>
  r.firstSeenAt + "_" + identity(r.feed, r.deliveryId);
const exists = () =>
  new AmsError(
    409,
    "feed_exists",
    "Revoke this feed before replacing its key.",
  );
const stale = () =>
  new AmsError(409, "feed_changed", "Refresh before changing this feed's key.");
const invalid = () =>
  new AmsError(
    401,
    "invalid_feed",
    "The direct delivery key is no longer active.",
  );

// Reserve an identity before writing bytes. A failed write stays unconfirmed and
// can only resume with the same original. Confirmation and inbox insertion share
// one transaction. A later send cannot reset an existing review.
function transition(
  grant: FeedGrant,
  active: FeedGrant | null,
  prior: CarrierDelivery | null,
  input: CarrierDelivery,
  phase: "reserve" | "confirm",
  original: CarrierFile | null,
): Change {
  if (
    !active ||
    active.hash !== grant.hash ||
    active.feed !== input.feed ||
    !(Date.parse(active.expiresAt) > Date.now())
  )
    throw invalid();
  const now = new Date().toISOString();
  if (
    prior &&
    (prior.sha256 !== input.sha256 ||
      prior.name !== input.name ||
      prior.bytes !== input.bytes ||
      prior.expectedCount !== input.expectedCount)
  )
    return { row: { ...prior, conflictAt: now }, conflict: true };
  if (prior?.receivedAt) return { row: prior, replayed: true };
  if (phase === "reserve") return { row: prior ?? input };
  if (!prior)
    throw new AmsError(409, "missing_delivery", "Retry the original delivery.");
  const row = {
    ...prior,
    receivedAt: now,
    receivedBy: grant.issuedBy,
    pairing: grant.pairing,
    originalName: original?.name ?? prior.name,
    reusedOriginal: !!original,
  };
  return original
    ? { row }
    : {
        row,
        create: {
          name: row.name,
          sha256: row.sha256,
          bytes: row.bytes,
          receivedAt: now,
          receivedBy: row.receivedBy,
          source: "direct",
          feed: row.feed,
          reviewedAt: null,
          reviewedBy: null,
        },
      };
}
const parse = <T>(row: Record<string, unknown> | undefined): T | null =>
  row ? JSON.parse(String(row.value)) : null;
export class SqliteDeliveryStore implements DeliveryStore {
  private ready: Promise<void>;
  constructor(private db: SqliteExclusive) {
    this.ready = db.exclusive((sql) =>
      sql.exec(`
    CREATE TABLE IF NOT EXISTS ams_carrier_feed_keys(tenant TEXT NOT NULL,feed TEXT NOT NULL,hash TEXT UNIQUE NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant,feed));
    CREATE TABLE IF NOT EXISTS ams_carrier_deliveries(tenant TEXT NOT NULL,id TEXT NOT NULL,cursor TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant,id));
    CREATE INDEX IF NOT EXISTS ams_delivery_time ON ams_carrier_deliveries(tenant,cursor);
   `),
    );
  }
  private async run<T>(action: (db: DatabaseSync) => T) {
    await this.ready;
    return this.db.exclusive(action);
  }
  feeds(tenant: string) {
    return this.run((db) =>
      db
        .prepare("SELECT value FROM ams_carrier_feed_keys WHERE tenant=?")
        .all(tenant)
        .map((r) => parse<FeedGrant>(r)!),
    );
  }
  resolve(hash: string) {
    return this.run((db) => {
      const r = db
        .prepare("SELECT tenant,value FROM ams_carrier_feed_keys WHERE hash=?")
        .get(hash);
      return r
        ? { tenant: String(r.tenant), grant: parse<FeedGrant>(r)! }
        : null;
    });
  }
  issue(tenant: string, grant: FeedGrant) {
    return this.run((db) => {
      if (
        !db
          .prepare(
            "INSERT OR IGNORE INTO ams_carrier_feed_keys VALUES(?,?,?,?)",
          )
          .run(tenant, grant.feed, grant.hash, JSON.stringify(grant)).changes
      )
        throw exists();
    });
  }
  revoke(tenant: string, feed: string, pairing: string) {
    return this.run((db) => {
      if (
        !db
          .prepare(
            "DELETE FROM ams_carrier_feed_keys WHERE tenant=? AND feed=? AND json_extract(value,'$.pairing')=?",
          )
          .run(tenant, feed, pairing).changes
      )
        throw stale();
    });
  }
  replace(tenant: string, pairing: string, grant: FeedGrant) {
    return this.run((db) => {
      if (
        !db
          .prepare(
            "UPDATE ams_carrier_feed_keys SET hash=?,value=? WHERE tenant=? AND feed=? AND json_extract(value,'$.pairing')=?",
          )
          .run(grant.hash, JSON.stringify(grant), tenant, grant.feed, pairing)
          .changes
      )
        throw stale();
    });
  }
  record(
    tenant: string,
    grant: FeedGrant,
    row: CarrierDelivery,
    phase: "reserve" | "confirm",
  ) {
    return this.run((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const id = identity(row.feed, row.deliveryId);
        const active = parse<FeedGrant>(
          db
            .prepare(
              "SELECT value FROM ams_carrier_feed_keys WHERE tenant=? AND feed=?",
            )
            .get(tenant, row.feed),
        );
        const prior = parse<CarrierDelivery>(
          db
            .prepare(
              "SELECT value FROM ams_carrier_deliveries WHERE tenant=? AND id=?",
            )
            .get(tenant, id),
        );
        const file = parse<CarrierFile>(
          db
            .prepare(
              "SELECT value FROM ams_carrier_files WHERE tenant=? AND hash=?",
            )
            .get(tenant, row.sha256),
        );
        const change = transition(grant, active, prior, row, phase, file);
        if (change.create)
          db.prepare("INSERT INTO ams_carrier_files VALUES(?,?,?,?)").run(
            tenant,
            row.sha256,
            cursorFor(change.create),
            JSON.stringify(change.create),
          );
        if (change.row !== prior)
          db.prepare(
            "INSERT OR REPLACE INTO ams_carrier_deliveries VALUES(?,?,?,?)",
          ).run(
            tenant,
            id,
            deliveryCursor(change.row),
            JSON.stringify(change.row),
          );
        db.exec("COMMIT");
        return change;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    });
  }
  list(tenant: string, before: string) {
    return this.run((db) =>
      db
        .prepare(
          "SELECT value FROM ams_carrier_deliveries WHERE tenant=? AND cursor<? ORDER BY cursor DESC LIMIT 51",
        )
        .all(tenant, before)
        .map((r) => parse<CarrierDelivery>(r)!),
    );
  }
  lookup(tenant: string, queries: DeliveryLookup[]) {
    return this.run((db) => {
      const get = db.prepare(
        "SELECT value FROM ams_carrier_deliveries WHERE tenant=? AND id=?",
      );
      return queries.flatMap(
        ({ feed, deliveryId }) =>
          parse<CarrierDelivery>(get.get(tenant, identity(feed, deliveryId))) ??
          [],
      );
    });
  }
  async find(
    tenant: string,
    feed: string,
    deliveryId: string,
  ): Promise<CarrierDelivery | null> {
    return (await this.lookup(tenant, [{ feed, deliveryId }]))[0] ?? null;
  }
}

export class FirestoreDeliveryStore implements DeliveryStore {
  constructor(private db: Firestore) {}
  private keys() {
    return this.db.collection("ams_carrier_feed_keys");
  }
  private key(tenant: string, feed: string) {
    return this.keys().doc(identity(tenant, feed));
  }
  private rows(tenant: string) {
    return this.db
      .collection("tenants")
      .doc(tenant)
      .collection("carrier_deliveries");
  }
  async feeds(tenant: string) {
    return (await this.keys().where("tenant", "==", tenant).get()).docs.map(
      (d) => d.get("grant") as FeedGrant,
    );
  }
  async resolve(hash: string) {
    const [d] = (
      await this.keys().where("grant.hash", "==", hash).limit(1).get()
    ).docs;
    return d
      ? { tenant: String(d.get("tenant")), grant: d.get("grant") as FeedGrant }
      : null;
  }
  async issue(tenant: string, grant: FeedGrant) {
    const ref = this.key(tenant, grant.feed);
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) throw exists();
      tx.create(ref, { tenant, grant });
    });
  }
  async revoke(tenant: string, feed: string, pairing: string) {
    const ref = this.key(tenant, feed);
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).get("grant.pairing") !== pairing) throw stale();
      tx.delete(ref);
    });
  }
  async replace(tenant: string, pairing: string, grant: FeedGrant) {
    const ref = this.key(tenant, grant.feed);
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).get("grant.pairing") !== pairing) throw stale();
      tx.set(ref, { tenant, grant });
    });
  }
  record(
    tenant: string,
    grant: FeedGrant,
    row: CarrierDelivery,
    phase: "reserve" | "confirm",
  ) {
    const key = this.key(tenant, row.feed);
    const receipt = this.rows(tenant).doc(identity(row.feed, row.deliveryId));
    const file = this.db
      .collection("tenants")
      .doc(tenant)
      .collection("carrier_files")
      .doc(row.sha256);
    return this.db.runTransaction(async (tx) => {
      const [active, prev, original] = await tx.getAll(key, receipt, file);
      const prior = prev.get("value") ?? null;
      const change = transition(
        grant,
        active.get("grant") ?? null,
        prior,
        row,
        phase,
        original.get("value") ?? null,
      );
      if (change.create)
        tx.create(file, {
          cursor: cursorFor(change.create),
          value: change.create,
        });
      if (change.row !== prior)
        tx.set(receipt, {
          cursor: deliveryCursor(change.row),
          value: change.row,
        });
      return change;
    });
  }
  async list(tenant: string, before: string) {
    const page = await this.rows(tenant)
      .orderBy("cursor", "desc")
      .startAfter(before)
      .limit(51)
      .get();
    return page.docs.map((d) => d.get("value") as CarrierDelivery);
  }
  async lookup(tenant: string, queries: DeliveryLookup[]) {
    const docs = await this.db.getAll(
      ...queries.map(({ feed, deliveryId }) =>
        this.rows(tenant).doc(identity(feed, deliveryId)),
      ),
    );
    return docs
      .filter((doc) => doc.exists)
      .map((doc) => doc.get("value") as CarrierDelivery);
  }
  async find(
    tenant: string,
    feed: string,
    deliveryId: string,
  ): Promise<CarrierDelivery | null> {
    return (await this.lookup(tenant, [{ feed, deliveryId }]))[0] ?? null;
  }
}
