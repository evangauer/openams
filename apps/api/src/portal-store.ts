import { randomBytes, randomUUID, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PortalGrant, PortalRequest } from "@openams/contracts";
import { grantRow } from "./portal-staff.js";
import { AmsError, digest } from "./repository.js";
import type { SqliteAmsRepository } from "./sqlite-repository.js";
import {
  addClientFile,
  portalActivityKey,
  portalAttachments,
  type PortalAccess,
  type PortalClientFile,
  type PortalListOptions,
  type PortalPersistence,
  type PortalUpdate,
} from "./portal-persistence.js";
export type { PortalAccess } from "./portal-persistence.js";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** Local adapter only. The shared SQLite queue keeps portal mutations and audit atomic. */
export class PortalStore implements PortalPersistence {
  private ready: Promise<void>;
  constructor(
    private repository: SqliteAmsRepository,
    private now = () => new Date(),
  ) {
    this.ready = repository.exclusive((db) => {
      db.exec(`
      CREATE TABLE IF NOT EXISTS ams_portal(tenant TEXT NOT NULL,bucket TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant,bucket,id));
      CREATE TABLE IF NOT EXISTS ams_portal_tokens(hash TEXT PRIMARY KEY,tenant TEXT NOT NULL,grant_id TEXT NOT NULL,kind TEXT NOT NULL,expires TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ams_portal_audit(id INTEGER PRIMARY KEY,tenant TEXT NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS ams_portal_activity ON ams_portal(tenant,(json_extract(value,'$.updatedAt') || '_' || id) DESC) WHERE bucket='requests';
      CREATE INDEX IF NOT EXISTS ams_portal_audit_target ON ams_portal_audit(tenant,target,action);
      CREATE INDEX IF NOT EXISTS ams_portal_tokens_grant ON ams_portal_tokens(tenant,grant_id,kind);
      CREATE INDEX IF NOT EXISTS ams_portal_grant_email ON ams_portal(tenant,lower(json_extract(value,'$.email')),id) WHERE bucket='grants';
    `);
    });
  }
  private async run<T>(fn: (db: DatabaseSync) => T) {
    await this.ready;
    return this.repository.exclusive(fn);
  }
  private read<T>(
    db: DatabaseSync,
    tenant: string,
    bucket: string,
    id: string,
  ): T | null {
    const row = db
      .prepare(
        "SELECT value FROM ams_portal WHERE tenant=? AND bucket=? AND id=?",
      )
      .get(tenant, bucket, id);
    return row ? (JSON.parse(String(row.value)) as T) : null;
  }
  private put(
    db: DatabaseSync,
    tenant: string,
    bucket: string,
    id: string,
    value: unknown,
  ) {
    db.prepare(
      "INSERT INTO ams_portal VALUES(?,?,?,?) ON CONFLICT(tenant,bucket,id) DO UPDATE SET value=excluded.value",
    ).run(tenant, bucket, id, JSON.stringify(value));
  }
  private audit(
    db: DatabaseSync,
    tenant: string,
    actor: string,
    action: string,
    target: string,
  ) {
    db.prepare(
      "INSERT INTO ams_portal_audit(tenant,actor,action,target,at) VALUES(?,?,?,?,?)",
    ).run(tenant, actor, action, target, this.now().toISOString());
  }
  private atomic<T>(db: DatabaseSync, fn: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  async list<T>(
    tenant: string,
    bucket: "requests" | "grants" | "shares",
    options: PortalListOptions = {},
  ): Promise<T[]> {
    const accountClause = options.accountId
      ? " AND json_extract(value,'$.accountId')=?"
      : "";
    return this.run((db) =>
      db
        .prepare(
          "SELECT value FROM ams_portal WHERE tenant=? AND bucket=? AND id>?" +
            accountClause +
            " ORDER BY id LIMIT ?",
        )
        .all(
          tenant,
          bucket,
          options.after ?? "",
          ...(options.accountId ? [options.accountId] : []),
          options.limit ?? -1,
        )
        .map((row) => JSON.parse(String(row.value)) as T),
    );
  }
  private grantInfo(db: DatabaseSync, tenant: string, grant: PortalGrant) {
    const accepted = Boolean(
      db
        .prepare(
          "SELECT 1 FROM ams_portal_audit WHERE tenant=? AND target=? AND action='sign_in' LIMIT 1",
        )
        .get(tenant, grant.id),
    );
    const invite = db
      .prepare(
        "SELECT MAX(expires) AS deadline FROM ams_portal_tokens WHERE tenant=? AND grant_id=? AND kind='invite'",
      )
      .get(tenant, grant.id);
    return grantRow(
      grant,
      accepted,
      this.now(),
      typeof invite?.deadline === "string" ? invite.deadline : undefined,
    );
  }
  async conversation(tenant: string, id: string) {
    return this.run((db) =>
      this.read<PortalRequest>(db, tenant, "requests", id),
    );
  }
  async inboxPage(tenant: string, cursor?: string) {
    return this.run((db) => {
      const activity = "(json_extract(value,'$.updatedAt') || '_' || id)";
      const rows = db
        .prepare(
          "SELECT value FROM ams_portal WHERE tenant=? AND bucket='requests'" +
            (cursor ? " AND " + activity + "<?" : "") +
            " ORDER BY " +
            activity +
            " DESC LIMIT 13",
        )
        .all(tenant, ...(cursor ? [cursor] : []));
      const items = rows
        .slice(0, 12)
        .map((row) => JSON.parse(String(row.value)) as PortalRequest);
      return {
        items,
        nextCursor: rows.length > 12 ? portalActivityKey(items[11]) : null,
      };
    });
  }
  async grantPage(
    tenant: string,
    options: PortalListOptions & { email?: string },
  ) {
    return this.run((db) => {
      const account = options.accountId
        ? " AND json_extract(value,'$.accountId')=?"
        : "";
      const email = options.email
        ? " AND lower(json_extract(value,'$.email'))=?"
        : "";
      const rows = db
        .prepare(
          "SELECT value FROM ams_portal WHERE tenant=? AND bucket='grants' AND id>?" +
            account +
            email +
            " ORDER BY id LIMIT 51",
        )
        .all(
          tenant,
          options.after ?? "",
          ...(options.accountId ? [options.accountId] : []),
          ...(options.email ? [options.email] : []),
        );
      const items = rows
        .slice(0, 50)
        .map((row) =>
          this.grantInfo(db, tenant, JSON.parse(String(row.value))),
        );
      return { items, nextCursor: rows.length > 50 ? items[49].id : null };
    });
  }
  async recordAccess(
    tenant: string,
    actor: string,
    action: "document_download" | "account_export",
    target: string,
  ) {
    await this.run((db) => this.audit(db, tenant, actor, action, target));
  }
  async invite(
    tenant: string,
    actor: string,
    {
      reissueGrantId,
      ...data
    }: Pick<PortalGrant, "accountId" | "name" | "email"> & {
      reissueGrantId?: string;
    },
  ) {
    const token = randomBytes(32).toString("base64url");
    const grant: PortalGrant = {
      ...data,
      email: data.email.toLowerCase(),
      id: randomUUID(),
      createdAt: this.now().toISOString(),
      expiresAt: new Date(this.now().getTime() + 30 * 86400000).toISOString(),
      revokedAt: null,
    };
    await this.run((db) =>
      this.atomic(db, () => {
        const previous = db
          .prepare(
            "SELECT value FROM ams_portal WHERE tenant=? AND bucket='grants' AND lower(json_extract(value,'$.email'))=? AND json_extract(value,'$.accountId')=? AND json_extract(value,'$.revokedAt') IS NULL",
          )
          .all(tenant, grant.email, grant.accountId)
          .map((row) => JSON.parse(String(row.value)) as PortalGrant);
        if (
          reissueGrantId &&
          (previous.length !== 1 ||
            previous[0].id !== reissueGrantId ||
            !["invite_expired", "grant_expired"].includes(
              this.grantInfo(db, tenant, previous[0]).state,
            ))
        ) {
          throw new AmsError(
            409,
            "version_conflict",
            "Access changed. Refresh before reissuing.",
          );
        }
        for (const old of previous) {
          this.put(db, tenant, "grants", old.id, {
            ...old,
            revokedAt: this.now().toISOString(),
          });
          this.audit(db, tenant, actor, "invitation_replaced", old.id);
        }
        this.put(db, tenant, "grants", grant.id, grant);
        db.prepare("INSERT INTO ams_portal_tokens VALUES(?,?,?,?,?)").run(
          hash(token),
          tenant,
          grant.id,
          "invite",
          new Date(this.now().getTime() + 86400000).toISOString(),
        );
        this.audit(db, tenant, actor, "invite", grant.id);
      }),
    );
    return { grant, token };
  }
  /**
   * Local evaluation entry: a fresh invitation for the contact's current access, so
   * signing in again does not add another row to the agency's client access list.
   */
  async reinvite(
    tenant: string,
    actor: string,
    data: Pick<PortalGrant, "accountId" | "name" | "email">,
  ) {
    const now = this.now().toISOString();
    const grant = (await this.list<PortalGrant>(tenant, "grants")).find(
      (g) =>
        g.accountId === data.accountId &&
        g.email === data.email &&
        !g.revokedAt &&
        g.expiresAt > now,
    );
    if (!grant) return (await this.invite(tenant, actor, data)).token;
    const token = randomBytes(32).toString("base64url");
    await this.run((db) => {
      db.prepare("INSERT INTO ams_portal_tokens VALUES(?,?,?,?,?)").run(
        hash(token),
        tenant,
        grant.id,
        "invite",
        new Date(this.now().getTime() + 86400000).toISOString(),
      );
    });
    return token;
  }
  private access(
    db: DatabaseSync,
    token: string,
    kind: "invite" | "session",
  ): PortalAccess {
    const row = db
      .prepare(
        "SELECT * FROM ams_portal_tokens WHERE hash=? AND kind=? AND expires>?",
      )
      .get(hash(token), kind, this.now().toISOString());
    const grant =
      row &&
      this.read<PortalGrant>(
        db,
        String(row.tenant),
        "grants",
        String(row.grant_id),
      );
    if (
      !grant ||
      grant.revokedAt ||
      grant.expiresAt <= this.now().toISOString()
    )
      throw new AmsError(
        401,
        "portal_session_ended",
        "This link or session has ended. Ask your agency for a new invitation.",
      );
    return { ...grant, tenantId: String(row!.tenant) };
  }
  async exchange(token: string) {
    return this.run((db) =>
      this.atomic(db, () => {
        const grant = this.access(db, token, "invite");
        const session = randomBytes(32).toString("base64url");
        db.prepare("DELETE FROM ams_portal_tokens WHERE hash=?").run(
          hash(token),
        );
        db.prepare("DELETE FROM ams_portal_tokens WHERE expires<=?").run(
          this.now().toISOString(),
        );
        db.prepare("INSERT INTO ams_portal_tokens VALUES(?,?,?,?,?)").run(
          hash(session),
          grant.tenantId,
          grant.id,
          "session",
          new Date(this.now().getTime() + 12 * 3600000).toISOString(),
        );
        this.audit(db, grant.tenantId, grant.id, "sign_in", grant.id);
        return session;
      }),
    );
  }
  async authenticate(token: string) {
    return this.run((db) => this.access(db, token, "session"));
  }
  async logout(token: string) {
    await this.run((db) => {
      db.prepare(
        "DELETE FROM ams_portal_tokens WHERE hash=? AND kind='session'",
      ).run(hash(token));
    });
  }
  async revoke(tenant: string, actor: string, id: string) {
    await this.run((db) =>
      this.atomic(db, () => {
        const grant = this.read<PortalGrant>(db, tenant, "grants", id);
        if (!grant)
          throw new AmsError(404, "not_found", "Invitation not found.");
        grant.revokedAt = this.now().toISOString();
        this.put(db, tenant, "grants", id, grant);
        db.prepare(
          "DELETE FROM ams_portal_tokens WHERE tenant=? AND grant_id=?",
        ).run(tenant, id);
        this.audit(db, tenant, actor, "revoke", id);
      }),
    );
  }
  async share(
    tenant: string,
    actor: string,
    id: string,
    shared: boolean,
    accountId?: string,
  ) {
    await this.run((db) =>
      this.atomic(db, () => {
        if (shared)
          this.put(db, tenant, "shares", id, {
            id,
            ...(accountId ? { accountId } : {}),
          });
        else
          db.prepare(
            "DELETE FROM ams_portal WHERE tenant=? AND bucket='shares' AND id=?",
          ).run(tenant, id);
        this.audit(
          db,
          tenant,
          actor,
          shared ? "share_document" : "unshare_document",
          id,
        );
      }),
    );
  }
  async shared(tenant: string, id: string) {
    return this.run((db) => Boolean(this.read(db, tenant, "shares", id)));
  }
  async create(tenant: string, actor: string, request: PortalRequest) {
    return this.run((db) =>
      this.atomic(db, () => {
        const previous = this.read<{ actor: string; fingerprint: string }>(
          db,
          tenant,
          "receipts",
          request.id,
        );
        const fingerprint = digest({
          ...request,
          createdAt: null,
          updatedAt: null,
          messages: [],
        });
        if (previous) {
          if (previous.actor !== actor || previous.fingerprint !== fingerprint)
            throw new AmsError(
              409,
              "retry_mismatch",
              "This request ID was already used. Start a new request.",
            );
          return this.read<PortalRequest>(db, tenant, "requests", request.id)!;
        }
        this.put(db, tenant, "requests", request.id, request);
        this.put(db, tenant, "receipts", request.id, { actor, fingerprint });
        this.audit(db, tenant, actor, "request_created", request.id);
        return request;
      }),
    );
  }
  async update(
    tenant: string,
    actor: string,
    accountId: string | null,
    id: string,
    command: PortalUpdate,
    name: string,
  ) {
    return this.run((db) =>
      this.atomic(db, () => {
        if (accountId && command.internal)
          throw new AmsError(
            403,
            "permission_denied",
            "Only staff can add internal notes.",
          );
        const request = this.read<PortalRequest>(db, tenant, "requests", id);
        if (!request || (accountId && request.accountId !== accountId))
          throw new AmsError(404, "not_found", "Request not found.");
        const fingerprint = digest({ id, command });
        const previous = this.read<{ actor: string; fingerprint: string }>(
          db,
          tenant,
          "receipts",
          command.id,
        );
        if (previous) {
          if (previous.actor !== actor || previous.fingerprint !== fingerprint)
            throw new AmsError(
              409,
              "retry_mismatch",
              "This update ID was already used.",
            );
          return request;
        }
        if (request.version !== command.version)
          throw new AmsError(
            409,
            "version_conflict",
            "This request changed. Refresh it before saving your update.",
          );
        if (request.messages.length >= 500)
          throw new AmsError(
            422,
            "conversation_full",
            "Start a new request to continue this conversation.",
          );
        const at = this.now().toISOString();
        if (command.body)
          request.messages.push({
            id: command.id,
            body: command.body,
            author: name,
            audience: command.internal
              ? "internal"
              : accountId
                ? "client"
                : "team",
            at,
            ...portalAttachments(command, request.accountId),
          });
        const status = command.internal
          ? request.status
          : accountId
            ? "open"
            : command.status!;
        if (status !== request.status)
          request.messages.push({
            id: randomUUID(),
            body: `Status changed to ${status.replaceAll("_", " ")}.`,
            author: name,
            audience: "event",
            at,
          });
        request.status = status;
        if (!accountId && !command.internal)
          request.ownerId = command.ownerId ?? null;
        request.version++;
        request.updatedAt = at;
        if (Buffer.byteLength(JSON.stringify(request)) > 256 * 1024)
          throw new AmsError(
            422,
            "conversation_full",
            "Start a new request to continue this conversation.",
          );
        this.put(db, tenant, "requests", id, request);
        this.put(db, tenant, "receipts", command.id, { actor, fingerprint });
        this.audit(db, tenant, actor, "request_updated", id);
        if (!accountId && !command.internal && command.body) {
          for (const file of command.attachments ?? []) {
            this.put(db, tenant, "shares", file.id, {
              id: file.id,
              accountId: request.accountId,
            });
            this.audit(db, tenant, actor, "share_document", file.id);
          }
        }
        return request;
      }),
    );
  }
  async sendFile(
    tenant: string,
    actor: string,
    accountId: string,
    id: string,
    file: PortalClientFile,
    name: string,
  ) {
    return this.run((db) =>
      this.atomic(db, () => {
        const request = this.read<PortalRequest>(db, tenant, "requests", id);
        if (!request || request.accountId !== accountId)
          throw new AmsError(404, "not_found", "Request not found.");
        if (
          addClientFile(
            request,
            file,
            name,
            this.now().toISOString(),
            randomUUID(),
          )
        ) {
          this.put(db, tenant, "requests", id, request);
          this.audit(db, tenant, actor, "request_updated", id);
        }
        return request;
      }),
    );
  }
}
