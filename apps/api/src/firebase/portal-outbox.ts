import { randomUUID } from "node:crypto";
import { portalDeadline } from "../portal-deadline.js";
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
import {
  portalServiceMember,
  type PortalPrincipal,
} from "../portal-persistence.js";
import { portalNotifications } from "./firestore-portal.js";
import { AmsError } from "../repository.js";
import { canonicalMailbox } from "./identity.js";
import {
  PortalMailFailure,
  portalMailHash,
  type PortalMailer,
  type portalMailSecrets,
} from "../portal-mail.js";

type Kind = "invitation" | "client_update" | "team_update";
export type PortalMailEvent = {
  id: string;
  kind: Kind;
  accountId: string;
  requestId?: string;
  grantId?: string;
  token?: string;
};
export interface PortalOutboxWriter {
  enqueue(tx: Transaction, tenant: string, event: PortalMailEvent): void;
}
type Recipient = { kind: "grant" | "member"; id: string };
type Event = Omit<PortalMailEvent, "token"> & {
  sealed?: string;
  createdAt: Timestamp;
  expiresAt: Timestamp;
  state: string;
};
type Delivery = Event & {
  eventId: string;
  recipient: Recipient;
  attempts: number;
  state:
    | "queued"
    | "sending"
    | "accepted"
    | "delivered"
    | "bounced"
    | "complained"
    | "failed"
    | "uncertain"
    | "cancelled";
  lease?: string;
};
type Member = { id: string; email: string; role: string; active: boolean };
const parse = <T>(row: { get(key: string): unknown }): T =>
  JSON.parse(String(row.get("value")));
const valid = (grant: PortalGrant, now: Date) =>
  !grant.revokedAt && grant.expiresAt > now.toISOString();

/** All work is agency-scoped. The worker receives only a deployment's explicit rollout. */
export class FirestorePortalOutbox implements PortalOutboxWriter {
  constructor(
    private db: Firestore,
    private options: {
      origin: string;
      secrets: ReturnType<typeof portalMailSecrets>;
      send: PortalMailer;
      enabled(tenant: string): Promise<boolean>;
      accountActive(tenant: string, account: string): Promise<boolean>;
      members(tenant: string): Promise<Member[]>;
      identityActive(principal: PortalPrincipal): Promise<void>;
      memberActive(id: string, email: string): Promise<boolean>;
      dailyLimit?: number;
      now?: () => Date;
      sendTimeoutMs?: number;
    },
  ) {}
  private now() {
    return (this.options.now ?? (() => new Date()))();
  }
  private collection(tenant: string, name: string) {
    return this.db.collection("portal_agencies").doc(tenant).collection(name);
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
  enqueue(tx: Transaction, tenant: string, event: PortalMailEvent) {
    const { token, ...safe } = event;
    const now = this.now();
    tx.create(this.collection(tenant, "mail_events").doc(event.id), {
      ...safe,
      state: "queued",
      readyAt: Timestamp.fromDate(now),
      createdAt: Timestamp.fromDate(now),
      expiresAt: Timestamp.fromMillis(
        now.getTime() + (event.kind === "invitation" ? 1 : 7) * 86400000,
      ),
      ...(token
        ? {
            sealed: this.options.secrets.seal(
              token,
              `${tenant}/${event.grantId}`,
            ),
          }
        : {}),
    });
  }
  async admitSignIn(tenant: string, email: string, invitation?: string) {
    const now = this.now();
    const limit = this.collection(tenant, "mail_limits").doc(
      portalMailHash(
        `${canonicalMailbox(email).mailbox}/${Math.floor(now.getTime() / 900000)}`,
      ),
    );
    const budget = this.collection(tenant, "mail_limits").doc(
      `day-${now.toISOString().slice(0, 10)}`,
    );
    const suppression = this.collection(tenant, "mail_suppressions").doc(
      this.mailboxKey(email),
    );
    return this.db.runTransaction(async (tx) => {
      const grants = this.collection(tenant, "grants");
      const address = email.trim().toLowerCase();
      const eligible = async (row: FirebaseFirestore.DocumentSnapshot) => {
        if (!row.exists) return false;
        const grant = parse<PortalGrant>(row);
        return (
          grant.email === address &&
          valid(grant, now) &&
          (await this.options.accountActive(tenant, grant.accountId))
        );
      };
      if (invitation) {
        const credential = await tx.get(
          this.db
            .collection("portal_credentials")
            .doc(portalMailHash(invitation)),
        );
        if (
          credential.get("kind") !== "invite" ||
          credential.get("tenant") !== tenant ||
          credential.get("expires").toMillis() <= now.getTime() ||
          !(await eligible(await tx.get(grants.doc(credential.get("grantId")))))
        )
          return false;
      } else {
        const query = grants
          .where("principal.email", "==", address)
          .orderBy(FieldPath.documentId());
        let after: FirebaseFirestore.QueryDocumentSnapshot | undefined;
        let found = false;
        do {
          const page: FirebaseFirestore.QuerySnapshot = await tx.get(
            (after ? query.startAfter(after) : query).limit(50),
          );
          for (const row of page.docs) {
            if (row.get("principalKey") && (await eligible(row))) {
              found = true;
              break;
            }
          }
          after = page.size === 50 ? page.docs.at(-1) : undefined;
        } while (!found && after);
        if (!found) return false;
      }
      const [box, day, blocked] = await tx.getAll(limit, budget, suppression);
      const count = Number(day.get("count") || 0),
        mailbox = Number(box.get("count") || 0);
      if (
        blocked.exists ||
        mailbox >= 3 ||
        count >= (this.options.dailyLimit ?? 1000)
      )
        return false;
      const expiresAt = Timestamp.fromMillis(now.getTime() + 2 * 86400000);
      tx.set(limit, { count: mailbox + 1, expiresAt });
      tx.set(budget, { count: count + 1, expiresAt });
      return true;
    });
  }
  private mailboxKey(email: string) {
    return portalMailHash(canonicalMailbox(email).mailbox);
  }
  private async admitRecipient(tenant: string, job: Delivery, email: string) {
    const recipientHash = this.mailboxKey(email),
      ref = this.collection(tenant, "mail_deliveries").doc(job.id);
    return this.db.runTransaction(async (tx) => {
      const [current, suppression] = await tx.getAll(
        ref,
        this.collection(tenant, "mail_suppressions").doc(recipientHash),
      );
      if (
        current.get("state") !== "sending" ||
        current.get("lease") !== job.lease ||
        suppression.exists
      )
        return false;
      tx.update(ref, { recipientHash });
      return true;
    });
  }
  private async brand(tenant: string) {
    if (!(await this.options.enabled(tenant))) return null;
    const row = await this.db.collection("portal_agencies").doc(tenant).get();
    const brand = row.exists ? parse<PortalBrand>(row) : null;
    return brand?.published ? brand : null;
  }
  private async request(tenant: string, event: Event) {
    const row = event.requestId
      ? await this.collection(tenant, "requests").doc(event.requestId).get()
      : null;
    if (!row?.exists) return null;
    const request = parse<PortalRequest>(row);
    return request.accountId === event.accountId ? request : null;
  }
  private async teamRecipients(
    tenant: string,
    event: Event,
  ): Promise<Member[]> {
    const [request, roster] = await Promise.all([
      this.request(tenant, event),
      this.options.members(tenant),
    ]);
    if (!request) return [];
    const members = roster.filter(portalServiceMember);
    const owner = members.find((m) => m.id === request.ownerId);
    if (owner) return [owner];
    const { unassignedMemberIds } = await portalNotifications(this.db, tenant);
    // An empty intersection must never widen a private selection to the team.
    if (unassignedMemberIds === null) return members;
    const selected = new Set(unassignedMemberIds);
    return members.filter((m) => selected.has(m.id));
  }
  private async recipients(tenant: string, event: Event): Promise<Recipient[]> {
    if (event.kind === "invitation")
      return event.grantId ? [{ kind: "grant", id: event.grantId }] : [];
    if (event.kind === "team_update") {
      const members = await this.teamRecipients(tenant, event);
      if (members.length > 100) throw new Error("Recipient capacity exceeded.");
      return members.map((m) => ({
        kind: "member",
        id: m.id,
      }));
    }
    if (!(await this.request(tenant, event))) return [];
    const query = this.collection(tenant, "grants")
      .where("accountId", "==", event.accountId)
      .orderBy(FieldPath.documentId());
    const seen = new Set<string>();
    const recipients: Recipient[] = [];
    let after: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    do {
      const page: FirebaseFirestore.QuerySnapshot = await (
        after ? query.startAfter(after) : query
      )
        .limit(100)
        .get();
      for (const row of page.docs) {
        const grant = parse<PortalGrant>(row);
        if (
          !valid(grant, this.now()) ||
          !row.get("principalKey") ||
          seen.has(grant.email)
        )
          continue;
        seen.add(grant.email);
        if (seen.size > 100) throw new Error("Recipient capacity exceeded.");
        recipients.push({ kind: "grant", id: grant.id });
      }
      after = page.size === 100 ? page.docs.at(-1) : undefined;
    } while (after);
    return recipients;
  }
  private async expand(tenant: string, id: string, event: Event) {
    const recipients =
      event.expiresAt.toMillis() <= this.now().getTime()
        ? []
        : await this.recipients(tenant, event);
    const ref = this.collection(tenant, "mail_events").doc(id);
    await this.db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      if (row.get("state") !== "queued") return;
      for (const recipient of recipients) {
        const jobId = `${id}_${portalMailHash(`${recipient.kind}/${recipient.id}`).slice(0, 32)}`;
        tx.create(this.collection(tenant, "mail_deliveries").doc(jobId), {
          ...event,
          id: jobId,
          eventId: id,
          recipient,
          attempts: 0,
          state: "queued",
          availableAt: Timestamp.fromDate(this.now()),
          updatedAt: Timestamp.fromDate(this.now()),
        });
      }
      tx.update(ref, {
        state: recipients.length ? "expanded" : "cancelled",
        readyAt: FieldValue.delete(),
        sealed: FieldValue.delete(),
      });
    });
  }
  private async recipient(tenant: string, job: Delivery) {
    if (job.recipient.kind === "member") {
      // A queued delivery or retry may outlive an assignment or list change.
      const member = (await this.teamRecipients(tenant, job)).find(
        (m) => m.id === job.recipient.id,
      );
      return member &&
        (await this.options.memberActive(member.id, member.email))
        ? member.email
        : null;
    }
    const row = await this.collection(tenant, "grants")
      .doc(job.recipient.id)
      .get();
    if (!row.exists) return null;
    const grant = parse<PortalGrant>(row);
    if (!valid(grant, this.now()) || grant.accountId !== job.accountId)
      return null;
    if (job.kind === "invitation")
      return row.get("principalKey") ? null : grant.email;
    const principal = row.get("principal") as PortalPrincipal | undefined;
    if (!row.get("principalKey") || !principal) return null;
    try {
      await this.options.identityActive(principal);
    } catch (error) {
      if (error instanceof AmsError && error.status === 401) return null;
      throw error;
    }
    return grant.email;
  }
  private async claim(tenant: string, id: string) {
    const ref = this.collection(tenant, "mail_deliveries").doc(id);
    const now = this.now();
    const budget = this.collection(tenant, "mail_limits").doc(
      `day-${now.toISOString().slice(0, 10)}`,
    );
    return this.db.runTransaction(async (tx) => {
      const [row, day] = await tx.getAll(ref, budget);
      if (
        !row.exists ||
        !(row.get("availableAt") instanceof Timestamp) ||
        row.get("availableAt").toMillis() > now.getTime()
      )
        return null;
      const job = row.data() as Delivery;
      if (job.state === "sending") {
        tx.update(ref, {
          state: "uncertain",
          availableAt: FieldValue.delete(),
          sealed: FieldValue.delete(),
          updatedAt: Timestamp.fromDate(now),
        });
        this.audit(
          tx,
          tenant,
          "portal_mail_worker",
          "mail_acceptance_uncertain",
          id,
        );
        return null;
      }
      if (job.state !== "queued") return null;
      if (job.expiresAt.toMillis() <= now.getTime()) {
        tx.update(ref, {
          state: "cancelled",
          availableAt: FieldValue.delete(),
          sealed: FieldValue.delete(),
          updatedAt: Timestamp.fromDate(now),
        });
        return null;
      }
      const count = Number(day.get("count") || 0);
      if (count >= (this.options.dailyLimit ?? 1000)) {
        const tomorrow = new Date(now);
        tomorrow.setUTCHours(24, 0, 0, 0);
        tx.update(ref, { availableAt: Timestamp.fromDate(tomorrow) });
        return null;
      }
      const lease = randomUUID();
      tx.update(ref, {
        state: "sending",
        lease,
        attempts: job.attempts + 1,
        availableAt: Timestamp.fromMillis(now.getTime() + 120000),
        updatedAt: Timestamp.fromDate(now),
      });
      tx.set(budget, {
        count: count + 1,
        expiresAt: Timestamp.fromMillis(now.getTime() + 2 * 86400000),
      });
      return { ...job, lease, attempts: job.attempts + 1 };
    });
  }
  private async finish(
    tenant: string,
    job: Delivery,
    state: Delivery["state"] | "retry",
  ) {
    const ref = this.collection(tenant, "mail_deliveries").doc(job.id);
    await this.db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      if (
        current.get("state") !== "sending" ||
        current.get("lease") !== job.lease
      )
        return;
      const retry = state === "retry" && job.attempts < 5;
      const next = retry ? "queued" : state === "retry" ? "failed" : state;
      tx.update(ref, {
        state: next,
        lease: FieldValue.delete(),
        updatedAt: Timestamp.fromDate(this.now()),
        availableAt: retry
          ? Timestamp.fromMillis(
              this.now().getTime() +
                Math.min(3600000, 60000 * 2 ** (job.attempts - 1)),
            )
          : FieldValue.delete(),
        ...(!retry ? { sealed: FieldValue.delete() } : {}),
      });
      this.audit(tx, tenant, "portal_mail_worker", `mail_${next}`, job.id);
    });
  }
  async run(tenants: string[], budgetMs = 180000) {
    const deadline = Date.now() + budgetMs;
    const result = {
      expanded: 0,
      accepted: 0,
      refused: 0,
      failed: 0,
      uncertain: 0,
      oldestPendingSeconds: 0,
    };
    const cursor = this.db
      .collection("identity_limits")
      .doc("portal_mail_cursor");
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
      const events = await this.collection(tenant, "mail_events")
        .where("readyAt", "<=", Timestamp.fromDate(this.now()))
        .orderBy("readyAt")
        .limit(20)
        .get();
      for (const row of events.docs)
        result.oldestPendingSeconds = Math.max(
          result.oldestPendingSeconds,
          Math.floor(
            (this.now().getTime() - row.get("createdAt").toMillis()) / 1000,
          ),
        );
      for (const row of events.docs) {
        if (Date.now() >= deadline) break;
        try {
          await this.expand(tenant, row.id, row.data() as Event);
          result.expanded++;
        } catch {
          result.failed++;
          await this.db.runTransaction(async (tx) => {
            const current = await tx.get(row.ref);
            if (
              current.get("state") !== "queued" ||
              !current.updateTime?.isEqual(row.updateTime)
            )
              return;
            const failures = Number(current.get("failures") || 0) + 1;
            tx.update(row.ref, {
              failures,
              readyAt: Timestamp.fromMillis(
                this.now().getTime() + 60000 * 2 ** Math.min(failures, 6),
              ),
            });
          });
        }
      }
      const jobs = await this.collection(tenant, "mail_deliveries")
        .where("availableAt", "<=", Timestamp.fromDate(this.now()))
        .orderBy("availableAt")
        .limit(20)
        .get();
      for (const row of jobs.docs)
        result.oldestPendingSeconds = Math.max(
          result.oldestPendingSeconds,
          Math.floor(
            (this.now().getTime() - row.get("createdAt").toMillis()) / 1000,
          ),
        );
      for (const row of jobs.docs) {
        if (Date.now() >= deadline) break;
        const job = await this.claim(tenant, row.id);
        if (!job) continue;
        let state: Delivery["state"] | "retry" = "cancelled";
        let attempted = false;
        try {
          const brand = await this.brand(tenant);
          const to = await this.recipient(tenant, job);
          if (
            brand &&
            to &&
            (await this.options.accountActive(tenant, job.accountId)) &&
            (await this.admitRecipient(tenant, job, to))
          ) {
            const link = new URL(
              job.kind === "team_update"
                ? "/portal/team"
                : `/portal/${brand.site}`,
              this.options.origin,
            );
            if (job.kind === "invitation") {
              if (!job.sealed) throw new PortalMailFailure("failed");
              const token = this.options.secrets.open(
                job.sealed,
                `${tenant}/${job.grantId}`,
              );
              link.hash = new URLSearchParams({ invite: token }).toString();
            }
            attempted = true;
            await portalDeadline(
              () =>
                this.options.send({
                  id: job.id,
                  kind: job.kind,
                  to,
                  brand,
                  link: link.toString(),
                }),
              this.options.sendTimeoutMs ?? 45000,
            );
            state = "accepted";
            result.accepted++;
          } else result.refused++;
        } catch (error) {
          // Before SMTP is invoked, provider/database failures are safe to retry.
          state =
            error instanceof PortalMailFailure
              ? error.outcome
              : attempted
                ? "uncertain"
                : "retry";
          if (state === "uncertain") result.uncertain++;
          else result.failed++;
        }
        await this.finish(tenant, job, state);
      }
    }
    return result;
  }
  async list(tenant: string) {
    const [rows, events] = await Promise.all([
      this.collection(tenant, "mail_deliveries")
        .orderBy("createdAt", "desc")
        .limit(100)
        .get(),
      this.collection(tenant, "mail_events")
        .where("state", "==", "queued")
        .limit(100)
        .get(),
    ]);
    return [
      ...rows.docs.map((row) => this.deliveryRow(row, false)),
      ...events.docs.map((row) => this.deliveryRow(row, true)),
    ]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100);
  }

  private deliveryRow(
    row: FirebaseFirestore.QueryDocumentSnapshot,
    event: boolean,
  ) {
    const job = row.data() as Delivery;
    return {
      id: event ? `event_${row.id}` : row.id,
      kind: job.kind,
      state: job.state,
      attempts: event ? 0 : job.attempts,
      accountId: job.accountId,
      requestId: job.requestId || null,
      createdAt: job.createdAt.toDate().toISOString(),
      resumed: Boolean(row.get("resumedAt")),
      mailBlocked: Boolean(row.get("mailBlocked")),
      messageReference: event ? null : `portal-${portalMailHash(row.id)}`,
    };
  }

  async deliveryPage(
    tenant: string,
    section: "deliveries" | "events",
    cursor?: string,
  ) {
    const events = section === "events";
    // readyAt exists only on queued events; expanding an event removes that field.
    const field = events ? "readyAt" : "createdAt";
    let query = this.collection(
      tenant,
      events ? "mail_events" : "mail_deliveries",
    )
      .orderBy(field, "desc")
      .orderBy(FieldPath.documentId(), "desc");
    if (cursor) {
      const match = /^(\d{1,12})\.(\d{1,9}):([a-zA-Z0-9_-]{1,128})$/.exec(
        cursor,
      );
      if (!match || Number(match[1]) > 253402300799 || Number(match[2]) >= 1e9)
        throw new AmsError(400, "invalid_cursor", "Invalid mail page.");
      query = query.startAfter(
        new Timestamp(Number(match[1]), Number(match[2])),
        match[3],
      );
    }
    const page = await query.limit(26).get();
    const rows = page.docs.slice(0, 25);
    const last = rows.at(-1);
    const time = last?.get(field) as Timestamp | undefined;
    return {
      deliveries: rows.map((row) => this.deliveryRow(row, events)),
      nextCursor:
        page.size > rows.length && last && time
          ? `${time.seconds}.${time.nanoseconds}:${last.id}`
          : null,
    };
  }
  async retry(
    tenant: string,
    actor: string,
    id: string,
    acknowledgeDuplicate: boolean,
  ) {
    const ref = this.collection(tenant, "mail_deliveries").doc(id);
    await this.db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      if (!row.exists)
        throw new AmsError(404, "not_found", "Delivery not found.");
      const job = row.data() as Delivery;
      if (job.kind === "invitation")
        throw new AmsError(
          422,
          "replace_invitation",
          "Create a replacement invitation instead.",
        );
      if (
        !["failed", "uncertain"].includes(job.state) ||
        (job.state === "uncertain" && !acknowledgeDuplicate)
      )
        throw new AmsError(
          409,
          "delivery_review_required",
          "Review uncertain acceptance before retrying; the recipient may receive a duplicate.",
        );
      tx.update(ref, {
        state: "queued",
        attempts: 0,
        availableAt: Timestamp.fromDate(this.now()),
        expiresAt: Timestamp.fromMillis(this.now().getTime() + 86400000),
      });
      this.audit(tx, tenant, actor, "mail_retry_requested", id);
    });
  }
  /** Manual reconciliation with provider evidence; never presented as an automatic receipt. */
  async report(
    tenant: string,
    actor: string,
    id: string,
    input: {
      outcome: "delivered" | "bounced" | "complained";
      reference: string;
    },
  ) {
    const ref = this.collection(tenant, "mail_deliveries").doc(id);
    await this.db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      if (
        !row.exists ||
        ![
          "accepted",
          "uncertain",
          "delivered",
          "bounced",
          "complained",
        ].includes(row.get("state")) ||
        !row.get("recipientHash")
      )
        throw new AmsError(
          409,
          "delivery_not_reviewable",
          "This send is not ready for a provider outcome review.",
        );
      tx.update(ref, {
        state: input.outcome,
        outcomeSource: "staff_report",
        outcomeReference: input.reference,
        reviewedBy: actor,
        resumedAt: FieldValue.delete(),
        mailBlocked:
          input.outcome !== "delivered" || row.get("mailBlocked") === true,
        updatedAt: Timestamp.fromDate(this.now()),
      });
      if (input.outcome !== "delivered")
        tx.set(
          this.collection(tenant, "mail_suppressions").doc(
            row.get("recipientHash"),
          ),
          {
            reason: input.outcome,
            deliveryId: id,
            at: Timestamp.fromDate(this.now()),
          },
        );
      this.audit(tx, tenant, actor, `mail_${input.outcome}_reported`, id);
    });
  }
  async resume(tenant: string, actor: string, id: string) {
    const ref = this.collection(tenant, "mail_deliveries").doc(id);
    await this.db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      if (!row.exists || !row.get("mailBlocked") || !row.get("recipientHash"))
        throw new AmsError(
          409,
          "delivery_not_reviewable",
          "Review a reported bounce or complaint first.",
        );
      const suppression = await tx.get(
        this.collection(tenant, "mail_suppressions").doc(
          row.get("recipientHash"),
        ),
      );
      if (suppression.exists && suppression.get("deliveryId") !== id)
        throw new AmsError(
          409,
          "newer_delivery_report",
          "Review the most recent bounce or complaint before allowing mail.",
        );
      tx.delete(
        this.collection(tenant, "mail_suppressions").doc(
          row.get("recipientHash"),
        ),
      );
      tx.update(ref, {
        resumedAt: Timestamp.fromDate(this.now()),
        mailBlocked: false,
      });
      this.audit(tx, tenant, actor, "mail_suppression_removed", id);
    });
  }
}
