import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  FieldPath,
  FieldValue,
  Timestamp,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import type {
  PortalBrand,
  PortalGrant,
  PortalRequest,
} from "@openams/contracts";
import { PortalNotificationSettings } from "@openams/contracts";
import { grantRow } from "../portal-staff.js";
import { AmsError, digest } from "../repository.js";
import type { PortalOutboxWriter } from "./portal-outbox.js";
import {
  addClientFile,
  portalActivityKey,
  portalAttachments,
  type HostedPortalIdentity,
  type PortalAccess,
  type PortalClientFile,
  type PortalListOptions,
  type PortalPersistence,
  type PortalPrincipal,
  type PortalSites,
  type PortalUpdate,
} from "../portal-persistence.js";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const principalKey = (p: PortalPrincipal) =>
  hash(JSON.stringify([p.issuer, p.subject]));
const secret = () => randomBytes(32).toString("base64url");
const ended = () =>
  new AmsError(
    401,
    "portal_session_ended",
    "Sign in again or ask your agency for a new invitation.",
  );
const missing = () =>
  new AmsError(404, "not_found", "This item is not available.");
const conflict = () =>
  new AmsError(
    409,
    "version_conflict",
    "This item changed. Refresh before saving.",
  );
const decode = <T>(value: { get(name: string): unknown }): T =>
  JSON.parse(String(value.get("value"))) as T;

// Branding is public and may not have been saved yet. Keep routing independent.
const notificationRef = (db: Firestore, tenant: string) =>
  db
    .collection("portal_agencies")
    .doc(tenant)
    .collection("settings")
    .doc("notifications");
export async function portalNotifications(db: Firestore, tenant: string) {
  const row = await notificationRef(db, tenant).get();
  // Only an absent preference means the original team-wide default.
  return row.exists
    ? PortalNotificationSettings.parse(row.data())
    : { version: 0, unassignedMemberIds: null };
}
type Credential = {
  tenant: string;
  grantId: string;
  kind: "invite" | "session";
  expires: Timestamp;
  principal?: PortalPrincipal;
};
type Proof = {
  verify(token: string, appCheck?: string): Promise<PortalPrincipal>;
  active(principal: PortalPrincipal): Promise<void>;
};

/**
 * Durable client data, separate from staff membership and staff sessions. All mutations
 * and their audit events commit together. Raw capability tokens are never persisted.
 * Collection payloads use a JSON value so message bodies and branding are not indexed.
 */
export class FirestorePortal
  implements PortalPersistence, HostedPortalIdentity, PortalSites
{
  constructor(
    private db: Firestore,
    private proof: Proof,
    private now = () => new Date(),
    private options: { outbox?: PortalOutboxWriter } = {},
  ) {}
  private agency(tenant: string) {
    return this.db.collection("portal_agencies").doc(tenant);
  }
  private collection(tenant: string, bucket: string) {
    return this.agency(tenant).collection(bucket);
  }
  private credential(token: string) {
    return this.db.collection("portal_credentials").doc(hash(token));
  }
  private expires(milliseconds: number) {
    return Timestamp.fromMillis(this.now().getTime() + milliseconds);
  }
  private valid(grant: PortalGrant) {
    return !grant.revokedAt && grant.expiresAt > this.now().toISOString();
  }
  private audit(
    tx: Transaction,
    tenant: string,
    actor: string,
    action: string,
    target: string,
  ) {
    tx.create(this.collection(tenant, "audit").doc(), {
      actor,
      action,
      target,
      at: Timestamp.fromDate(this.now()),
    });
  }
  private async credentialAccess(token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw ended();
    const doc = await this.credential(token).get();
    const c = doc.data() as Credential | undefined;
    if (
      !c ||
      c.kind !== "session" ||
      !c.principal ||
      c.expires.toMillis() <= this.now().getTime()
    )
      throw ended();
    await this.proof.active(c.principal);
    const row = await this.collection(c.tenant, "grants").doc(c.grantId).get();
    if (!row.exists || row.get("principalKey") !== principalKey(c.principal))
      throw ended();
    const grant = decode<PortalGrant>(row);
    if (!this.valid(grant)) throw ended();
    return { credential: c, access: { ...grant, tenantId: c.tenant } };
  }
  async authenticate(token: string): Promise<PortalAccess> {
    return (await this.credentialAccess(token)).access;
  }
  async exchange(_token: string): Promise<string> {
    throw ended();
  }
  async logout(token: string) {
    await this.credential(token).delete();
  }
  async shared(tenant: string, id: string) {
    return (await this.collection(tenant, "shares").doc(id).get()).exists;
  }
  async list<T>(
    tenant: string,
    bucket: "requests" | "grants" | "shares",
    options: PortalListOptions = {},
  ): Promise<T[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 500, 500));
    let query = this.collection(tenant, bucket).orderBy(FieldPath.documentId());
    if (options.accountId)
      query = query.where("accountId", "==", options.accountId);
    if (options.after) query = query.startAfter(options.after);
    const rows = await query.limit(limit + (options.limit ? 0 : 1)).get();
    if (rows.size > limit)
      throw new AmsError(
        422,
        "portal_capacity",
        "This workspace exceeds the current portal capacity. Contact your agency.",
      );
    let bytes = 0;
    return rows.docs.map((row) => {
      bytes += Buffer.byteLength(String(row.get("value")));
      if (bytes > 4 * 1024 * 1024)
        throw new AmsError(
          422,
          "portal_capacity",
          "This workspace exceeds the current portal capacity. Contact your agency.",
        );
      return decode<T>(row);
    });
  }
  async conversation(tenant: string, id: string) {
    const row = await this.collection(tenant, "requests").doc(id).get();
    return row.exists ? decode<PortalRequest>(row) : null;
  }
  async inboxPage(tenant: string, cursor?: string) {
    const requests = this.collection(tenant, "requests");
    const legacy = "legacy:";
    if (!cursor?.startsWith(legacy)) {
      const ordered = requests.orderBy("activityKey", "desc");
      const { docs } = await (cursor ? ordered.startAfter(cursor) : ordered)
        .limit(13)
        .get();
      if (docs.length) {
        const items = docs
          .slice(0, 12)
          .map((row) => decode<PortalRequest>(row));
        if (docs.length > 12)
          return { items, nextCursor: String(docs[11].get("activityKey")) };
        // Requests saved before they had an activityKey come after the others. Only
        // an agency that has some gets a page for them.
        const [all, keyed] = await Promise.all([
          requests.count().get(),
          requests.orderBy("activityKey").count().get(),
        ]);
        const earlier = all.data().count > keyed.data().count;
        return { items, nextCursor: earlier ? legacy : null };
      }
    }
    const byId = requests.orderBy(FieldPath.documentId());
    const after = cursor?.startsWith(legacy)
      ? cursor.slice(legacy.length)
      : undefined;
    if (after && !/^[a-zA-Z0-9_-]{1,128}$/.test(after))
      throw new AmsError(400, "invalid_cursor", "Restart the inbox search.");
    const { docs } = await (after ? byId.startAfter(after) : byId)
      .limit(13)
      .get();
    const items = docs
      .slice(0, 12)
      .filter((row) => !row.get("activityKey"))
      .map((row) => decode<PortalRequest>(row));
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      items,
      nextCursor: docs.length > 12 ? legacy + docs[11].id : null,
    };
  }
  async grantPage(
    tenant: string,
    options: PortalListOptions & { email?: string },
  ) {
    const grants = this.collection(tenant, "grants").orderBy(
      FieldPath.documentId(),
    );
    const project = (row: FirebaseFirestore.QueryDocumentSnapshot) =>
      grantRow(
        decode<PortalGrant>(row),
        Boolean(row.get("principalKey")),
        this.now(),
        row.get("inviteExpiresAt"),
      );
    const legacyPrefix = "legacy:";
    if (
      options.email &&
      !options.accountId &&
      !options.after?.startsWith(legacyPrefix)
    ) {
      let query = grants.where("contactEmail", "==", options.email);
      if (options.after) query = query.startAfter(options.after);
      const { docs } = await query.limit(51).get();
      if (docs.length > 0)
        return {
          items: docs.slice(0, 50).map(project),
          nextCursor: docs.length > 50 ? docs[49].id : legacyPrefix,
        };
    }
    // Early grants stored the email only in JSON. Continue through these in
    // bounded pages after returning indexed results, without requiring a migration.
    const legacy = Boolean(options.email && !options.accountId);
    let query = options.accountId
      ? grants.where("accountId", "==", options.accountId)
      : grants;
    const after = legacy
      ? options.after?.slice(legacyPrefix.length)
      : options.after;
    if (after) query = query.startAfter(after);
    const { docs } = await query.limit(51).get();
    const rows = docs
      .slice(0, 50)
      .filter((row) => !legacy || !row.get("contactEmail"))
      .map(project);
    return {
      items: rows.filter(
        (row) => !options.email || row.email.toLowerCase() === options.email,
      ),
      nextCursor:
        docs.length > 50 ? (legacy ? legacyPrefix : "") + docs[49].id : null,
    };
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
    const token = secret();
    const grant: PortalGrant = {
      ...data,
      email: data.email.trim().toLowerCase(),
      id: randomUUID(),
      createdAt: this.now().toISOString(),
      expiresAt: new Date(this.now().getTime() + 365 * 86400000).toISOString(),
      revokedAt: null,
    };
    await this.db.runTransaction(async (tx) => {
      const contact = this.collection(tenant, "grant_contacts").doc(
        hash(JSON.stringify([grant.accountId, grant.email])),
      );
      const previousId = (await tx.get(contact)).get("grantId");
      const previous =
        typeof previousId === "string"
          ? await tx.get(this.collection(tenant, "grants").doc(previousId))
          : null;
      if (
        reissueGrantId &&
        (!previous?.exists ||
          previousId !== reissueGrantId ||
          !["invite_expired", "grant_expired"].includes(
            grantRow(
              decode<PortalGrant>(previous),
              Boolean(previous.get("principalKey")),
              this.now(),
              previous.get("inviteExpiresAt"),
            ).state,
          ))
      )
        throw conflict();
      if (previous?.exists) {
        const replaced = decode<PortalGrant>(previous);
        replaced.revokedAt = this.now().toISOString();
        tx.update(previous.ref, {
          value: JSON.stringify(replaced),
          principalKey: null,
          principal: FieldValue.delete(),
        });
        this.audit(tx, tenant, actor, "invitation_replaced", replaced.id);
      }
      const inviteDeadline = this.expires(24 * 3600000);
      tx.set(contact, { grantId: grant.id });
      tx.create(this.collection(tenant, "grants").doc(grant.id), {
        value: JSON.stringify(grant),
        accountId: grant.accountId,
        principalKey: null,
        contactEmail: grant.email,
        inviteExpiresAt: inviteDeadline.toDate().toISOString(),
      });
      tx.create(this.credential(token), {
        tenant,
        grantId: grant.id,
        kind: "invite",
        expires: inviteDeadline,
      });
      this.audit(tx, tenant, actor, "invite", grant.id);
      this.options.outbox?.enqueue(tx, tenant, {
        id: `invite_${grant.id}`,
        kind: "invitation",
        accountId: grant.accountId,
        grantId: grant.id,
        token,
      });
    });
    return { token, grant };
  }
  private async acceptedGrants(tenant: string, key: string, tx?: Transaction) {
    const query = this.collection(tenant, "grants")
      .where("principalKey", "==", key)
      .orderBy(FieldPath.documentId());
    const active: PortalGrant[] = [];
    let after: string | undefined;
    for (;;) {
      const page = (after ? query.startAfter(after) : query).limit(100);
      const rows = tx ? await tx.get(page) : await page.get();
      active.push(
        ...rows.docs
          .map((row) => decode<PortalGrant>(row))
          .filter((grant) => this.valid(grant)),
      );
      if (active.length > 100)
        throw new AmsError(
          422,
          "portal_capacity",
          "Ask your agency to review your account access.",
        );
      if (rows.size < 100) return active;
      after = rows.docs[99].id;
    }
  }
  async session(
    tenant: string,
    input: { idToken: string; invitation?: string; grantId?: string },
    appCheck?: string,
  ) {
    const principal = await this.proof.verify(input.idToken, appCheck);
    const session = secret();
    const key = principalKey(principal);
    await this.db.runTransaction(async (tx) => {
      let grant: PortalGrant;
      let invitationRef;
      if (input.invitation) {
        invitationRef = this.credential(input.invitation);
        const invitation = (await tx.get(invitationRef)).data() as
          | Credential
          | undefined;
        if (
          !invitation ||
          invitation.kind !== "invite" ||
          invitation.tenant !== tenant ||
          invitation.expires.toMillis() <= this.now().getTime()
        )
          throw ended();
        const row = await tx.get(
          this.collection(tenant, "grants").doc(invitation.grantId),
        );
        if (!row.exists) throw ended();
        grant = decode<PortalGrant>(row);
        if (row.get("principalKey") && row.get("principalKey") !== key)
          throw ended();
        if (grant.email !== principal.email)
          throw new AmsError(
            403,
            "invitation_email",
            "Use the email address your agency invited.",
          );
      } else {
        // Only previously accepted grants are discoverable. Matching an email never
        // attaches an account, including after a provider account is deleted/recreated.
        const grants = await this.acceptedGrants(tenant, key, tx);
        const candidate = grants.find(
          (g) => !input.grantId || input.grantId === g.id,
        );
        if (!candidate) throw ended();
        grant = candidate;
      }
      if (!this.valid(grant)) throw ended();
      if (invitationRef) {
        tx.delete(invitationRef);
      }
      tx.update(this.collection(tenant, "grants").doc(grant.id), {
        principalKey: key,
        principal,
      });
      tx.create(this.credential(session), {
        tenant,
        grantId: grant.id,
        kind: "session",
        principal,
        expires: this.expires(8 * 3600000),
      });
      this.audit(tx, tenant, grant.id, "sign_in", grant.id);
    });
    return session;
  }
  async accounts(token: string): Promise<PortalAccess[]> {
    const { credential: c } = await this.credentialAccess(token);
    const active = await this.acceptedGrants(
      c.tenant,
      principalKey(c.principal!),
    );
    return active.map((g) => ({ ...g, tenantId: c.tenant }));
  }
  async switchAccount(token: string, grantId: string) {
    const { credential: c } = await this.credentialAccess(token);
    const session = secret();
    await this.db.runTransaction(async (tx) => {
      const [current, target] = await tx.getAll(
        this.credential(token),
        this.collection(c.tenant, "grants").doc(grantId),
      );
      if (
        !current.exists ||
        !target.exists ||
        target.get("principalKey") !== principalKey(c.principal!) ||
        !this.valid(decode<PortalGrant>(target))
      )
        throw ended();
      tx.delete(this.credential(token));
      // Switching never extends the original authentication or session lifetime.
      tx.create(this.credential(session), { ...c, grantId });
      this.audit(tx, c.tenant, grantId, "account_changed", grantId);
    });
    return session;
  }
  async revoke(tenant: string, actor: string, id: string) {
    const ref = this.collection(tenant, "grants").doc(id);
    await this.db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      if (!row.exists) throw missing();
      const grant = decode<PortalGrant>(row);
      grant.revokedAt = this.now().toISOString();
      tx.update(ref, {
        value: JSON.stringify(grant),
        principalKey: null,
        principal: FieldValue.delete(),
      });
      this.audit(tx, tenant, actor, "revoke", id);
    });
  }
  async share(
    tenant: string,
    actor: string,
    id: string,
    shared: boolean,
    accountId?: string,
  ) {
    if (shared && !accountId) throw missing();
    await this.db.runTransaction(async (tx) => {
      const ref = this.collection(tenant, "shares").doc(id);
      if (shared)
        tx.set(ref, { accountId, value: JSON.stringify({ id, accountId }) });
      else tx.delete(ref);
      this.audit(
        tx,
        tenant,
        actor,
        shared ? "share_document" : "unshare_document",
        id,
      );
    });
  }
  private async clientGrant(
    tx: Transaction,
    tenant: string,
    actor: string,
    account: string,
  ) {
    const row = await tx.get(this.collection(tenant, "grants").doc(actor));
    if (!row.exists) throw ended();
    const grant = decode<PortalGrant>(row);
    if (!this.valid(grant) || grant.accountId !== account) throw ended();
  }
  private retry(
    row: { exists: boolean; get(name: string): unknown },
    actor: string,
    fingerprint: string,
  ) {
    if (!row.exists) return false;
    if (row.get("actor") !== actor || row.get("fingerprint") !== fingerprint)
      throw new AmsError(
        409,
        "retry_mismatch",
        "This action ID was already used. Start a new action.",
      );
    return true;
  }
  async create(tenant: string, actor: string, request: PortalRequest) {
    const ref = this.collection(tenant, "requests").doc(request.id);
    const receipt = this.collection(tenant, "receipts").doc(request.id);
    const fingerprint = digest({
      ...request,
      createdAt: null,
      updatedAt: null,
      messages: [],
    });
    return this.db.runTransaction(async (tx) => {
      await this.clientGrant(tx, tenant, actor, request.accountId);
      const [previous, current] = await tx.getAll(receipt, ref);
      if (this.retry(previous, actor, fingerprint))
        return decode<PortalRequest>(current);
      tx.create(ref, {
        accountId: request.accountId,
        activityKey: portalActivityKey(request),
        value: JSON.stringify(request),
      });
      tx.create(receipt, { actor, fingerprint });
      this.audit(tx, tenant, actor, "request_created", request.id);
      this.options.outbox?.enqueue(tx, tenant, {
        id: `request_${request.id}`,
        kind: "team_update",
        accountId: request.accountId,
        requestId: request.id,
      });
      return request;
    });
  }
  async update(
    tenant: string,
    actor: string,
    accountId: string | null,
    id: string,
    command: PortalUpdate,
    name: string,
  ) {
    const ref = this.collection(tenant, "requests").doc(id);
    if (accountId && command.internal)
      throw new AmsError(
        403,
        "permission_denied",
        "Only staff can add internal notes.",
      );
    const receipt = this.collection(tenant, "receipts").doc(command.id);
    const fingerprint = digest({ id, command });
    const eventId = randomUUID();
    return this.db.runTransaction(async (tx) => {
      if (accountId) await this.clientGrant(tx, tenant, actor, accountId);
      const [row, previous] = await tx.getAll(ref, receipt);
      if (!row.exists) throw missing();
      const request = decode<PortalRequest>(row);
      if (accountId && request.accountId !== accountId) throw missing();
      if (this.retry(previous, actor, fingerprint)) return request;
      if (request.version !== command.version) throw conflict();
      const at = this.now().toISOString();
      const status = command.internal
        ? request.status
        : accountId
          ? "open"
          : command.status!;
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
      if (status !== request.status)
        request.messages.push({
          id: eventId,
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
      const value = JSON.stringify(request);
      if (
        Buffer.byteLength(value) > 256 * 1024 ||
        request.messages.length > 500
      )
        throw new AmsError(
          422,
          "conversation_full",
          "Start a new request to continue this conversation.",
        );
      tx.update(ref, { value, activityKey: portalActivityKey(request) });
      tx.create(receipt, { actor, fingerprint });
      this.audit(tx, tenant, actor, "request_updated", id);
      if (!accountId && !command.internal && command.body) {
        for (const file of command.attachments ?? []) {
          tx.set(this.collection(tenant, "shares").doc(file.id), {
            accountId: request.accountId,
            value: JSON.stringify({
              id: file.id,
              accountId: request.accountId,
            }),
          });
          this.audit(tx, tenant, actor, "share_document", file.id);
        }
      }
      if (!command.internal)
        this.options.outbox?.enqueue(tx, tenant, {
          id: `update_${command.id}`,
          kind: accountId ? "team_update" : "client_update",
          accountId: request.accountId,
          requestId: id,
        });
      return request;
    });
  }
  async sendFile(
    tenant: string,
    actor: string,
    accountId: string,
    id: string,
    file: PortalClientFile,
    name: string,
  ) {
    const ref = this.collection(tenant, "requests").doc(id);
    const eventId = randomUUID();
    return this.db.runTransaction(async (tx) => {
      await this.clientGrant(tx, tenant, actor, accountId);
      const row = await tx.get(ref);
      if (!row.exists) throw missing();
      const request = decode<PortalRequest>(row);
      if (request.accountId !== accountId) throw missing();
      if (
        !addClientFile(request, file, name, this.now().toISOString(), eventId)
      )
        return request;
      tx.update(ref, {
        value: JSON.stringify(request),
        activityKey: portalActivityKey(request),
      });
      this.audit(tx, tenant, actor, "request_updated", id);
      this.options.outbox?.enqueue(tx, tenant, {
        id: `file_${file.messageId}`,
        kind: "team_update",
        accountId,
        requestId: id,
      });
      return request;
    });
  }
  async get(tenant: string): Promise<PortalBrand | null> {
    const doc = await this.agency(tenant).get();
    return doc.exists ? decode<PortalBrand>(doc) : null;
  }
  notifications(tenant: string) {
    return portalNotifications(this.db, tenant);
  }
  async saveNotifications(
    tenant: string,
    actor: string,
    settings: PortalNotificationSettings,
  ) {
    const ref = notificationRef(this.db, tenant);
    return this.db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      if ((current.exists ? current.get("version") : 0) !== settings.version)
        throw conflict();
      const next = { ...settings, version: settings.version + 1 };
      tx.set(ref, next);
      this.audit(
        tx,
        tenant,
        actor,
        "notifications_updated",
        String(next.version),
      );
      return next;
    });
  }
  async recordAccess(
    tenant: string,
    actor: string,
    action: "document_download" | "account_export",
    target: string,
  ) {
    await this.db.runTransaction(async (tx) => {
      this.audit(tx, tenant, actor, action, target);
    });
  }
  async resolve(site: string) {
    if (!/^[a-z][a-z0-9-]{2,39}$/.test(site)) return null;
    const doc = await this.db.collection("portal_sites").doc(site).get();
    if (!doc.exists) return null;
    const tenantId = String(doc.get("tenantId"));
    const brand = await this.get(tenantId);
    return brand?.published && brand.site === site ? { tenantId, brand } : null;
  }
  async save(
    tenant: string,
    actor: string,
    brand: PortalBrand,
  ): Promise<PortalBrand> {
    if (brand.logo) {
      const bytes = Buffer.from(brand.logo.split(",")[1]!, "base64");
      if (
        bytes.length < 33 ||
        bytes.length > 65536 ||
        bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
        bytes.subarray(12, 16).toString() !== "IHDR" ||
        bytes.readUInt32BE(16) > 1024 ||
        bytes.readUInt32BE(20) > 1024 ||
        bytes.readUInt32BE(16) < 1 ||
        bytes.readUInt32BE(20) < 1
      )
        throw new AmsError(
          422,
          "invalid_logo",
          "Choose a PNG logo up to 64 KB and 1024 pixels.",
        );
    }
    return this.db.runTransaction(async (tx) => {
      const site = this.db.collection("portal_sites").doc(brand.site);
      const [current, claimed] = await tx.getAll(this.agency(tenant), site);
      const previous = current.exists ? decode<PortalBrand>(current) : null;
      if ((previous?.version ?? 0) !== brand.version) throw conflict();
      if (previous && previous.site !== brand.site)
        throw new AmsError(
          422,
          "site_fixed",
          "The portal address cannot be changed after it is reserved.",
        );
      if (claimed.exists && claimed.get("tenantId") !== tenant)
        throw new AmsError(409, "site_taken", "Choose another portal address.");
      const next = { ...brand, version: brand.version + 1 };
      tx.set(site, { tenantId: tenant });
      tx.set(this.agency(tenant), { value: JSON.stringify(next) });
      this.audit(tx, tenant, actor, "brand_updated", String(next.version));
      return next;
    });
  }
}
