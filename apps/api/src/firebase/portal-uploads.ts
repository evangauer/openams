import { randomUUID } from "node:crypto";
import {
  FieldValue,
  Timestamp,
  type Firestore,
} from "firebase-admin/firestore";
import type {
  AmsCommandResult,
  AmsRecord,
  PortalBrand,
  PortalGrant,
  PortalRequest,
  PortalUpload,
} from "@openams/contracts";
import {
  addClientFile,
  portalActivityKey,
  clientUploadFiling,
  type PortalAccess,
} from "../portal-persistence.js";
import type { AmsFiles } from "../files.js";
import { fileHash, verifiedFile } from "../files.js";
import { AmsError, digest } from "../repository.js";
import { AmsService } from "../service.js";
import type { PortalScanner } from "../portal-scanner.js";
import { portalDeadline } from "../portal-deadline.js";
import type { PortalOutboxWriter } from "./portal-outbox.js";
import { FirestoreAmsRepository } from "./firestore-repository.js";

type State =
  | "uploading"
  | "queued"
  | "processing"
  | "published"
  | "rejected"
  | "failed"
  | "cancelled"
  | "recovering";
type Upload = {
  id: string;
  accountId: string;
  grantId: string;
  clientName: string;
  name: string;
  mediaType: string;
  bytes: number;
  sha256: string;
  quarantineKey: string;
  storageKey: string;
  namespace: string;
  createdAt: Timestamp;
  availableAt?: Timestamp;
  state: State;
  attempts: number;
  fingerprint: string;
  reservedBytes: number;
  lease?: string;
  documentId?: string;
  scanStatus?: string;
  engine?: string;
  reason?: PortalUpload["reason"];
  /** The client's conversation the file is for; without one it opens its own request. */
  requestId?: string;
};
export type PortalUploadView = PortalUpload;
export interface PortalUploads {
  upload(
    access: PortalAccess,
    id: string,
    name: string,
    bytes: Buffer,
    /** The client's own conversation to add the file to once it has passed its scan. */
    requestId?: string,
  ): Promise<PortalUploadView>;
  list(tenant: string, account?: string): Promise<PortalUploadView[]>;
}
/** Removal must report failure; quota is released only after confirmed deletion. */
type Objects = AmsFiles & { remove(key: string): Promise<void> };
const parse = <T>(row: { get(key: string): unknown }): T =>
  JSON.parse(String(row.get("value")));
const refusal = () =>
  new AmsError(
    409,
    "upload_closed",
    "This upload is no longer available. Start a new upload.",
  );
const active = (grant: PortalGrant, now: Date) =>
  !grant.revokedAt && grant.expiresAt > now.toISOString();
const view = (job: Upload): PortalUploadView => ({
  id: job.id,
  accountId: job.accountId,
  name: job.name,
  bytes: job.bytes,
  state: job.state,
  createdAt: job.createdAt.toDate().toISOString(),
  ...(job.requestId ? { requestId: job.requestId } : {}),
  ...(job.reason ? { reason: job.reason } : {}),
});
/** A refused or unfinished file is news for this long, then the client's page drops it. */
const SHOWN_MS = 14 * 24 * 3600000;

export class FirestorePortalUploads implements PortalUploads {
  constructor(
    private db: Firestore,
    private options: {
      namespace: string;
      quarantine: Objects;
      permanent: Objects;
      scanner: PortalScanner;
      storageLimit: number;
      members: ConstructorParameters<typeof AmsService>[0]["members"];
      enabled(tenant: string): Promise<boolean>;
      identityActive(access: PortalAccess): Promise<void>;
      outbox?: PortalOutboxWriter;
      now?: () => Date;
      operationTimeoutMs?: number;
    },
  ) {}
  private now() {
    return (this.options.now ?? (() => new Date()))();
  }
  private agency(tenant: string) {
    return this.db.collection("portal_agencies").doc(tenant);
  }
  private uploads(tenant: string) {
    return this.agency(tenant).collection("uploads");
  }
  private quota(tenant: string) {
    return this.db
      .collection("identity_limits")
      .doc(`agency_storage_${tenant}`);
  }
  async upload(
    access: PortalAccess,
    id: string,
    name: string,
    bytes: Buffer,
    requestId?: string,
  ) {
    const metadata = verifiedFile(name, bytes);
    const ref = this.uploads(access.tenantId).doc(id);
    const descriptor = {
      ...metadata,
      bytes: Buffer.byteLength(bytes),
      accountId: access.accountId,
      grantId: access.id,
      ...(requestId ? { requestId } : {}),
    };
    const fingerprint = digest(descriptor);
    const job = await this.db.runTransaction(async (tx) => {
      const [existing, budget, row] = await tx.getAll(
        ref,
        this.quota(access.tenantId),
        this.agency(access.tenantId).collection("grants").doc(access.id),
      );
      if (
        !row.exists ||
        !active(parse<PortalGrant>(row), this.now()) ||
        parse<PortalGrant>(row).accountId !== access.accountId
      )
        throw refusal();
      if (existing.exists) {
        if (existing.get("fingerprint") !== fingerprint)
          throw new AmsError(
            409,
            "retry_mismatch",
            "This upload ID was used for another file.",
          );
        return existing.data() as Upload;
      }
      const reservedBytes = descriptor.bytes * 2; // Includes quarantine and the eventual permanent copy.
      const count = Number(budget.get("count") || 0);
      if (count + reservedBytes > this.options.storageLimit)
        throw new AmsError(
          413,
          "storage_quota_exceeded",
          "Your agency has reached its document storage limit.",
        );
      const job: Upload = {
        ...descriptor,
        id,
        clientName: access.name,
        fingerprint,
        reservedBytes,
        namespace: this.options.namespace,
        quarantineKey: `portal-quarantine/${access.tenantId}/${id}/${metadata.sha256}`,
        storageKey: `ams-documents/${access.tenantId}/portal_upload_${id}/${metadata.sha256}`,
        state: "uploading",
        attempts: 0,
        createdAt: Timestamp.fromDate(this.now()),
        availableAt: Timestamp.fromMillis(this.now().getTime() + 48 * 3600000),
      };
      tx.create(ref, job);
      tx.set(
        this.quota(access.tenantId),
        {
          count: count + reservedBytes,
          updatedAt: Timestamp.fromDate(this.now()),
        },
        { merge: true },
      );
      return job;
    });
    if (job.state !== "uploading") return view(job);
    await this.options.quarantine.put(job.quarantineKey, bytes, job.mediaType);
    return this.db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      if (!row.exists) throw refusal();
      if (row.get("state") !== "uploading") return view(row.data() as Upload);
      tx.update(ref, {
        state: "queued",
        availableAt: Timestamp.fromDate(this.now()),
      });
      return view({ ...job, state: "queued" });
    });
  }
  async list(tenant: string, account?: string) {
    // Bounded agency/account query; completed files appear in the ordinary document list.
    let query = this.uploads(tenant)
      .where("state", "in", [
        "uploading",
        "queued",
        "processing",
        "rejected",
        "failed",
        "cancelled",
      ])
      .where(
        "createdAt",
        ">=",
        Timestamp.fromMillis(this.now().getTime() - SHOWN_MS),
      )
      .orderBy("createdAt", "desc");
    if (account) query = query.where("accountId", "==", account);
    const rows = await query.limit(50).get();
    return rows.docs
      .map((row) => view(row.data() as Upload))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  private async claim(tenant: string, id: string) {
    const ref = this.uploads(tenant).doc(id);
    return this.db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      if (
        !row.exists ||
        !(row.get("availableAt") instanceof Timestamp) ||
        row.get("availableAt").toMillis() > this.now().getTime()
      )
        return null;
      const job = row.data() as Upload;
      if (job.namespace !== this.options.namespace) return null;
      if (!["queued", "processing"].includes(job.state)) return job;
      if (job.attempts >= 5) {
        tx.update(ref, {
          state: "failed",
          availableAt: Timestamp.fromMillis(
            this.now().getTime() + 48 * 3600000,
          ),
        });
        return null;
      }
      const lease = randomUUID();
      tx.update(ref, {
        state: "processing",
        lease,
        attempts: job.attempts + 1,
        scanStatus: FieldValue.delete(),
        availableAt: Timestamp.fromMillis(this.now().getTime() + 10 * 60000),
      });
      return {
        ...job,
        state: "processing" as const,
        lease,
        attempts: job.attempts + 1,
      };
    });
  }
  private async transition(
    tenant: string,
    job: Upload,
    state: State,
    delay = 48 * 3600000,
    reason?: Upload["reason"],
  ) {
    await this.db.runTransaction(async (tx) => {
      const ref = this.uploads(tenant).doc(job.id),
        row = await tx.get(ref);
      if (row.get("state") !== "processing" || row.get("lease") !== job.lease)
        return;
      tx.update(ref, {
        state,
        ...(reason ? { reason } : {}),
        lease: FieldValue.delete(),
        availableAt: Timestamp.fromMillis(this.now().getTime() + delay),
      });
    });
  }
  private activeScans = 0;
  private async scanAndPublish(tenant: string, job: Upload) {
    const row = await this.agency(tenant)
      .collection("grants")
      .doc(job.grantId)
      .get();
    if (
      !row.exists ||
      !active(parse<PortalGrant>(row), this.now()) ||
      parse<PortalGrant>(row).accountId !== job.accountId ||
      !(await this.options.enabled(tenant))
    ) {
      await this.transition(tenant, job, "cancelled");
      return;
    }
    const access = { ...parse<PortalGrant>(row), tenantId: tenant };
    await this.options.identityActive(access);
    const bytes = await this.options.quarantine.get(job.quarantineKey);
    if (bytes.length !== job.bytes || fileHash(bytes) !== job.sha256) {
      await this.transition(tenant, job, "rejected");
      return;
    }
    const scan = await this.options.scanner.scan(bytes);
    if (scan.status !== "clean") {
      await this.transition(tenant, job, "rejected", undefined, scan.reason);
      return;
    }
    const ref = this.uploads(tenant).doc(job.id);
    const owns = await this.db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      if (
        current.get("state") !== "processing" ||
        current.get("lease") !== job.lease
      )
        return false;
      tx.update(ref, {
        scanStatus: "clean",
        engine: scan.engine,
        scannedAt: Timestamp.fromDate(this.now()),
      });
      return true;
    });
    if (!owns) return;
    await this.options.permanent.put(job.storageKey, bytes, job.mediaType);
    const repository = new FirestoreAmsRepository(this.db, {
      commitGuard: async (selected, tx, result) => {
        const document = (result as AmsCommandResult).records.find(
          (record) => record.kind === "documents",
        ) as AmsRecord<"documents"> | undefined;
        if (
          selected !== tenant ||
          !document ||
          document.kind !== "documents" ||
          document.data.accountId !== job.accountId ||
          document.data.storageKey !== job.storageKey ||
          document.data.sha256 !== job.sha256
        )
          throw refusal();
        const requestRef = this.agency(tenant)
          .collection("requests")
          .doc(job.id);
        const accountRef = this.db
          .collection("tenants")
          .doc(tenant)
          .collection("kinds")
          .doc("accounts")
          .collection("records")
          .doc(`i_${job.accountId}`);
        const conversationRef = job.requestId
          ? this.agency(tenant).collection("requests").doc(job.requestId)
          : null;
        const [
          current,
          grantRow,
          brandRow,
          requestRow,
          accountRow,
          conversationRow,
        ] = await tx.getAll(
          ref,
          this.agency(tenant).collection("grants").doc(job.grantId),
          this.agency(tenant),
          requestRef,
          accountRef,
          ...(conversationRef ? [conversationRef] : []),
        );
        const account = accountRow.exists
          ? parse<AmsRecord<"accounts">>(accountRow)
          : null;
        if (
          current.get("state") === "published" &&
          current.get("documentId") === document.id
        )
          return () => {};
        if (
          current.get("state") !== "processing" ||
          current.get("lease") !== job.lease ||
          current.get("scanStatus") !== "clean" ||
          !grantRow.exists ||
          !active(parse<PortalGrant>(grantRow), this.now()) ||
          parse<PortalGrant>(grantRow).accountId !== job.accountId ||
          !brandRow.exists ||
          !parse<PortalBrand>(brandRow).published ||
          requestRow.exists ||
          !account ||
          account.archivedAt ||
          account.data.consolidation ||
          account.data.status === "archived" ||
          !(await this.options.enabled(tenant))
        )
          throw refusal();
        const at = this.now().toISOString();
        // A file sent from a conversation joins it. When that conversation is gone or
        // has no room left, the file still reaches the team as a request of its own.
        let conversation: PortalRequest | null = null;
        if (conversationRow?.exists) {
          const target = parse<PortalRequest>(conversationRow);
          try {
            if (
              target.accountId === job.accountId &&
              addClientFile(
                target,
                {
                  messageId: job.id,
                  id: document.id,
                  name: job.name,
                  bytes: job.bytes,
                  accountId: job.accountId,
                },
                job.clientName,
                at,
                randomUUID(),
              )
            )
              conversation = target;
          } catch (error) {
            if (!(error instanceof AmsError)) throw error;
          }
        }
        const request: PortalRequest = {
          id: job.id,
          accountId: job.accountId,
          clientName: job.clientName,
          kind: "message",
          // Both sides see this title in a list, so it names the file.
          title: `Sent a file: ${job.name}`.slice(0, 160),
          body: "Sent a file.",
          policyId: null,
          status: "open",
          ownerId: null,
          version: 1,
          createdAt: at,
          updatedAt: at,
          messages: [
            {
              id: job.id,
              author: job.clientName,
              audience: "client",
              body: "Sent a file.",
              at,
              attachments: [
                { id: document.id, name: job.name, bytes: job.bytes },
              ],
            },
          ],
        };
        return () => {
          tx.update(ref, {
            state: "published",
            documentId: document.id,
            lease: FieldValue.delete(),
            availableAt: Timestamp.fromDate(this.now()),
          });
          tx.set(this.agency(tenant).collection("shares").doc(document.id), {
            accountId: job.accountId,
            value: JSON.stringify({
              id: document.id,
              accountId: job.accountId,
            }),
          });
          if (conversation)
            tx.update(conversationRef!, {
              activityKey: portalActivityKey(conversation),
              value: JSON.stringify(conversation),
            });
          else
            tx.create(requestRef, {
              accountId: job.accountId,
              activityKey: portalActivityKey(request),
              value: JSON.stringify(request),
            });
          tx.create(this.agency(tenant).collection("audit").doc(), {
            actor: job.grantId,
            action: "upload_published",
            target: document.id,
            at: Timestamp.fromDate(this.now()),
          });
          this.options.outbox?.enqueue(tx, tenant, {
            id: `upload_${job.id}`,
            kind: "team_update",
            accountId: job.accountId,
            requestId: conversation ? conversation.id : job.id,
          });
        };
      },
    });
    await new AmsService({
      repository,
      members: this.options.members,
    }).createDocument(
      {
        tenantId: tenant,
        userId: `portal_${job.grantId}`,
        name: job.clientName,
        role: "member",
      },
      {
        id: job.id,
        action: "create",
        kind: "documents",
        reason: "Scanned client portal upload",
        data: {
          accountId: job.accountId,
          policyId: null,
          name: job.name,
          mediaType: job.mediaType,
          sha256: job.sha256,
          bytes: job.bytes,
          storageKey: job.storageKey,
          ...clientUploadFiling(Boolean(job.requestId)),
          supersedesId: null,
        },
      },
    );
    await this.cleanup(tenant, (await ref.get()).data() as Upload);
  }
  private async cleanup(tenant: string, job: Upload) {
    const ref = this.uploads(tenant).doc(job.id);
    if (job.state !== "published") {
      const closed = await this.db.runTransaction(async (tx) => {
        const row = await tx.get(ref);
        if (
          !row.exists ||
          row.get("state") === "published" ||
          !(row.get("availableAt") instanceof Timestamp) ||
          row.get("availableAt").toMillis() > this.now().getTime()
        )
          return false;
        tx.update(ref, { state: "recovering", lease: FieldValue.delete() });
        return true;
      });
      if (!closed) return;
    }
    await this.options.quarantine.remove(job.quarantineKey);
    if (job.state !== "published")
      await this.options.permanent.remove(job.storageKey);
    await this.db.runTransaction(async (tx) => {
      const [current, quota] = await tx.getAll(ref, this.quota(tenant));
      const keep = current.get("state") === "published" ? job.bytes : 0;
      const release = Math.max(
        0,
        Number(current.get("reservedBytes") || 0) - keep,
      );
      tx.set(
        this.quota(tenant),
        {
          count: Math.max(0, Number(quota.get("count") || 0) - release),
          updatedAt: Timestamp.fromDate(this.now()),
        },
        { merge: true },
      );
      tx.update(ref, {
        reservedBytes: keep,
        state: keep
          ? "published"
          : job.state === "uploading" || job.state === "recovering"
            ? "cancelled"
            : job.state,
        availableAt: FieldValue.delete(),
        cleanedAt: Timestamp.fromDate(this.now()),
      });
    });
  }
  async run(tenants: string[], budgetMs = 180000) {
    const deadline = Date.now() + budgetMs,
      result = {
        processed: 0,
        deferred: 0,
        recovered: 0,
        oldestPendingSeconds: 0,
      };
    const cursor = this.db
      .collection("identity_limits")
      .doc("portal_upload_cursor");
    const after = String((await cursor.get()).get("after") || "");
    const ordered = [...new Set(tenants)].sort();
    let lastVisited = after;
    for (const tenant of [
      ...ordered.filter((t) => t > after),
      ...ordered.filter((t) => t <= after),
    ]) {
      if (Date.now() >= deadline) {
        if (lastVisited !== after)
          await cursor.set({
            after: lastVisited,
            updatedAt: Timestamp.fromDate(this.now()),
          });
        break;
      }
      lastVisited = tenant;
      const rows = await this.uploads(tenant)
        .where("availableAt", "<=", Timestamp.fromDate(this.now()))
        .orderBy("availableAt")
        .limit(10)
        .get();
      for (const row of rows.docs)
        if (["queued", "processing"].includes(row.get("state")))
          result.oldestPendingSeconds = Math.max(
            result.oldestPendingSeconds,
            Math.floor(
              (this.now().getTime() - row.get("createdAt").toMillis()) / 1000,
            ),
          );
      for (const row of rows.docs) {
        if (deadline - Date.now() < 1000) break;
        if (this.activeScans >= 2) break;
        this.activeScans++;
        const job = await this.claim(tenant, row.id).catch(error => {
          this.activeScans--;
          throw error;
        });
        if (!job) {
          this.activeScans--;
          continue;
        }
        try {
          await portalDeadline(
            async () => {
              try {
                if (job.state === "processing") await this.scanAndPublish(tenant, job);
                else await this.cleanup(tenant, job);
              } finally {
                this.activeScans--;
              }
            },
            Math.min(
              this.options.operationTimeoutMs ?? 60000,
              Math.max(1, deadline - Date.now()),
            ),
          );
          if (job.state === "processing") result.processed++;
          else result.recovered++;
        } catch (error) {
          if (job.state === "processing") {
            const terminal =
              error instanceof AmsError &&
              [401, 403, 404, 409].includes(error.status);
            await this.transition(
              tenant,
              job,
              terminal ? "cancelled" : "queued",
              terminal ? 48 * 3600000 : 60000 * 2 ** Math.min(job.attempts, 5),
            );
          }
          result.deferred++;
        }
      }
    }
    return result;
  }
}
