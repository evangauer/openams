import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { z } from "zod";
import {
  AmsDate,
  AmsId,
  amsCanRead,
  amsCanWrite,
  emailBlanks,
  type AmsActor,
  type AmsEmailTemplate,
  type AmsMailSender,
  type AmsMember,
  type AmsOutgoingMail,
  type AmsOutgoingMessage,
  type AmsRecord,
} from "@openams/contracts";
import { fileOriginalEmail } from "./correspondence.js";
import { fileHash, type AmsFiles } from "./files.js";
import {
  redeemAuthorization,
  startAuthorization,
} from "./mailbox-authorization.js";
import type { MailboxVault } from "./mailbox-credentials.js";
import type { MailboxOAuth } from "./mailbox-oauth.js";
import type { MailboxProvider } from "./mailbox-providers.js";
import { documentCopy } from "./document-copy.js";
import { HEIC } from "./heic.js";
import { createMailSendClient, SEND_LIMIT } from "./mailbox-send.js";
import type {
  EmailTemplate,
  MailboxEvent,
  MailboxStore,
  MailSender,
  OutgoingMessage,
} from "./mailbox-store.js";
import {
  accountScope,
  AmsError,
  digest,
  type AmsRepository,
} from "./repository.js";
import type { AmsService } from "./service.js";

type Dependencies = {
  /** For tests: how long the photos' JPEG copies may take. */
  photoMs?: number;
  store: MailboxStore;
  repository: AmsRepository;
  files: AmsFiles;
  service: () => AmsService;
  members: (tenantId: string) => Promise<AmsMember[]>;
  vault?: MailboxVault;
  oauth?: Pick<MailboxOAuth, "configured" | "begin" | "exchange" | "refresh">;
  /** This deployment allows sending. Off by default; drafts work either way. */
  sending?: boolean;
  /** Demo agencies never send. */
  allowedSend?: (tenant: string) => boolean;
  client?: typeof createMailSendClient;
  now?: () => Date;
};
const PROVIDERS: MailboxProvider[] = ["gmail", "microsoft365"];
/** Long enough for the provider call and saving its answer; then a person must check. */
const ATTEMPT_MS = 120_000;
const MAX_OPEN = 100;
const MAX_PHOTOS = 8;
/**
 * How long the photos' JPEG copies may take. The web app stops waiting after a minute,
 * and an email must never leave after the person was told that it failed.
 */
const PHOTO_MS = 30_000;
const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\r\n\0]*$/, "Use one line.");
const addresses = z
  .array(z.string().trim().email().max(320))
  .max(20)
  .refine(
    (list) => new Set(list.map((a) => a.toLowerCase())).size === list.length,
    "List each address once.",
  );
export const OutgoingDraftInput = z
  .object({
    id: z.string().uuid(),
    expectedRevision: z.number().int().min(1).nullable(),
    accountId: AmsId,
    policyId: AmsId.nullable().default(null),
    replyToId: AmsId.nullable().default(null),
    to: addresses,
    cc: addresses.default([]),
    subject: line(500),
    body: z.string().max(18_000),
    documentIds: z.array(AmsId).max(20).default([]),
    followUpDate: AmsDate.nullable().default(null),
  })
  .strict();
export const EmailTemplateInput = z
  .object({
    id: z.string().uuid(),
    expectedRevision: z.number().int().min(1).nullable(),
    name: line(120).min(1),
    subject: line(500),
    body: z.string().trim().min(1).max(18_000),
  })
  .strict();

const changed = () =>
  new AmsError(
    409,
    "email_changed",
    "This email changed since you opened it. Close it and open it again.",
  );
const notDraft = () =>
  new AmsError(
    409,
    "email_not_draft",
    "This email is no longer a draft. Refresh to see what happened to it.",
  );
const safeError = (error: unknown) =>
  error instanceof AmsError
    ? { code: error.code, message: error.message.slice(0, 500) }
    : {
        code: "email_filing_interrupted",
        message: "The email was sent but could not be filed. Try filing again.",
      };
const publicSender = (sender: MailSender): AmsMailSender => ({
  id: sender.id,
  revision: sender.revision,
  provider: sender.provider,
  address: sender.address,
  state: sender.state,
  signature: sender.signature,
});
const publicTemplate = (template: EmailTemplate): AmsEmailTemplate => ({
  id: template.id,
  revision: template.revision,
  name: template.name,
  subject: template.subject,
  body: template.body,
});

/** Email written on an account, sent from its author's own mailbox, filed once sent. */
export class OutgoingMail {
  constructor(private deps: Dependencies) {}
  private now() {
    return this.deps.now?.() ?? new Date();
  }
  private async authorize(actor: AmsActor, manage = false) {
    const members = await this.deps.members(actor.tenantId);
    if (
      !amsCanWrite(actor.role, "correspondence") ||
      (manage && !["admin", "manager"].includes(actor.role)) ||
      !members.some(
        (m) => m.id === actor.userId && m.active && m.role === actor.role,
      )
    )
      throw new AmsError(
        403,
        "permission_denied",
        manage
          ? "Only agency administrators and managers can change email templates."
          : "Your role cannot write email from agency records.",
      );
  }
  private providers(tenant: string) {
    return this.deps.sending &&
      this.deps.vault &&
      (this.deps.allowedSend?.(tenant) ?? true)
      ? PROVIDERS.filter((p) => this.deps.oauth?.configured(p))
      : [];
  }
  private senderId(actor: AmsActor, provider: MailboxProvider) {
    return `sender_${digest({ user: actor.userId, provider }).slice(0, 48)}`;
  }
  /** An attempt whose answer never arrived is not a draft and not a sent email. */
  private status(message: OutgoingMessage) {
    return message.status === "sending" &&
      Date.parse(message.attempt!.until) <= this.now().getTime()
      ? "uncertain"
      : message.status;
  }
  private project(message: OutgoingMessage): AmsOutgoingMessage {
    return {
      id: message.id,
      revision: message.revision,
      accountId: message.accountId,
      policyId: message.policyId,
      replyToId: message.replyToId,
      to: message.to,
      cc: message.cc,
      subject: message.subject,
      body: message.body,
      documentIds: message.documentIds,
      followUpDate: message.followUpDate,
      status: this.status(message),
      updatedAt: message.updatedAt,
      from: message.attempt?.from ?? null,
      attemptedAt: message.attempt?.at ?? null,
      sentConfirmedBy: message.sentConfirmedBy,
      correspondenceId: message.correspondenceId,
      followUpTaskId: message.followUpTaskId,
      error: message.error,
    };
  }
  private event(
    actor: AmsActor,
    connectionId: string,
    action: MailboxEvent["action"],
    detail: string,
    messageId: string | null = null,
  ) {
    return {
      kind: "events" as const,
      expectedRevision: null,
      value: {
        id: randomUUID(),
        revision: 1,
        connectionId,
        messageId,
        at: this.now().toISOString(),
        actorId: actor.userId,
        action,
        detail,
      },
    };
  }
  /** Drafts are private to their author. Others see the email once it is filed. */
  private async own(actor: AmsActor, id: string) {
    const message = await this.deps.store.get(actor.tenantId, "outgoing", id);
    if (!message || message.authorId !== actor.userId)
      throw new AmsError(404, "not_found", "Email not found.");
    return message;
  }
  private async save(
    actor: AmsActor,
    current: OutgoingMessage,
    patch: Partial<OutgoingMessage>,
    history?: ReturnType<OutgoingMail["event"]>,
  ) {
    const value: OutgoingMessage = {
      ...current,
      ...patch,
      revision: current.revision + 1,
      updatedAt: this.now().toISOString(),
    };
    await this.deps.store.commit(actor.tenantId, [
      { kind: "outgoing", expectedRevision: current.revision, value },
      ...(history ? [history] : []),
    ]);
    return value;
  }

  async list(actor: AmsActor): Promise<AmsOutgoingMail> {
    await this.authorize(actor);
    const { store } = this.deps;
    const [messages, templates, ...senders] = await Promise.all([
      store.list(actor.tenantId, "outgoing", {
        connectionId: actor.userId,
        limit: MAX_OPEN,
      }),
      store.list(actor.tenantId, "templates", { limit: MAX_OPEN }),
      ...PROVIDERS.map((provider) =>
        store.get(actor.tenantId, "senders", this.senderId(actor, provider)),
      ),
    ]);
    return {
      items: messages.items.map((m) => this.project(m)).reverse(),
      senders: senders.filter((s) => s !== null).map(publicSender),
      templates: templates.items.map(publicTemplate),
      providers: this.providers(actor.tenantId),
    };
  }

  // ---- The author's own mailbox -------------------------------------------
  async connect(actor: AmsActor, provider: MailboxProvider) {
    await this.authorize(actor);
    if (!this.providers(actor.tenantId).includes(provider))
      throw new AmsError(
        503,
        "sending_not_configured",
        "Sending through this provider is not set up for this deployment.",
      );
    return startAuthorization(this.deps, actor, provider, "send", this.now());
  }
  async complete(actor: AmsActor, provider: MailboxProvider, query: string) {
    await this.authorize(actor);
    if (!this.providers(actor.tenantId).includes(provider))
      throw new AmsError(
        503,
        "sending_not_configured",
        "Sending through this provider is not set up for this deployment.",
      );
    const credentials = await redeemAuthorization(
      this.deps,
      actor,
      provider,
      query,
      "send",
      this.now(),
    );
    const identity = await (this.deps.client ?? createMailSendClient)(
      provider,
      credentials.accessToken,
    ).identity();
    const id = this.senderId(actor, provider);
    const previous = await this.deps.store.get(actor.tenantId, "senders", id);
    const value: MailSender = {
      id,
      revision: (previous?.revision ?? 0) + 1,
      userId: actor.userId,
      provider,
      address: identity.address,
      remoteId: identity.remoteId,
      state: "connected",
      credentials: this.deps.vault!.seal(
        { tenantId: actor.tenantId, id, provider, purpose: "credentials" },
        JSON.stringify(credentials),
      ),
      signature: previous?.signature ?? "",
      connectedAt: this.now().toISOString(),
    };
    await this.deps.store.commit(actor.tenantId, [
      {
        kind: "senders",
        expectedRevision: previous?.revision ?? null,
        value,
      },
      this.event(
        actor,
        id,
        "sender_connected",
        `Allowed sending from ${identity.address}. This permission cannot read mail.`,
      ),
    ]);
    return publicSender(value);
  }
  private async ownSender(actor: AmsActor, id: string) {
    const sender = await this.deps.store.get(actor.tenantId, "senders", id);
    if (!sender || sender.userId !== actor.userId)
      throw new AmsError(404, "not_found", "Connected mailbox not found.");
    return sender;
  }
  async disconnect(actor: AmsActor, id: string, revision: number) {
    await this.authorize(actor);
    const current = await this.ownSender(actor, id);
    if (current.revision !== revision) throw changed();
    const value: MailSender = {
      ...current,
      revision: revision + 1,
      state: "disconnected",
      credentials: null,
    };
    await this.deps.store.commit(actor.tenantId, [
      { kind: "senders", expectedRevision: revision, value },
      this.event(
        actor,
        id,
        "sender_disconnected",
        "Removed the stored sending permission. Filed email and drafts are kept.",
      ),
    ]);
    return publicSender(value);
  }
  async signature(
    actor: AmsActor,
    id: string,
    revision: number,
    signature: string,
  ) {
    await this.authorize(actor);
    const current = await this.ownSender(actor, id);
    if (current.revision !== revision) throw changed();
    const value = { ...current, revision: revision + 1, signature };
    await this.deps.store.commit(actor.tenantId, [
      { kind: "senders", expectedRevision: revision, value },
    ]);
    return publicSender(value);
  }

  // ---- Templates ----------------------------------------------------------
  async saveTemplate(actor: AmsActor, input: z.infer<typeof EmailTemplateInput>) {
    await this.authorize(actor, true);
    const { expectedRevision, ...fields } = EmailTemplateInput.parse(input);
    if (
      expectedRevision === null &&
      (await this.deps.store.list(actor.tenantId, "templates", { limit: MAX_OPEN }))
        .items.length >= MAX_OPEN
    )
      throw new AmsError(
        409,
        "too_many_templates",
        "Remove a template before adding another. An agency can keep 100.",
      );
    const value: EmailTemplate = {
      ...fields,
      revision: (expectedRevision ?? 0) + 1,
      open: true,
      updatedBy: actor.userId,
      updatedAt: this.now().toISOString(),
    };
    await this.deps.store.commit(actor.tenantId, [
      { kind: "templates", expectedRevision, value },
    ]);
    return publicTemplate(value);
  }
  async removeTemplate(actor: AmsActor, id: string, revision: number) {
    await this.authorize(actor, true);
    const current = await this.deps.store.get(actor.tenantId, "templates", id);
    if (!current?.open)
      throw new AmsError(404, "not_found", "Email template not found.");
    await this.deps.store.commit(actor.tenantId, [
      {
        kind: "templates",
        expectedRevision: revision,
        value: {
          ...current,
          revision: revision + 1,
          open: false,
          updatedBy: actor.userId,
          updatedAt: this.now().toISOString(),
        },
      },
    ]);
    return { removed: true };
  }

  // ---- Drafts -------------------------------------------------------------
  /** The live records a draft points to; refuses anything outside its account. */
  private async context(
    actor: AmsActor,
    draft: Pick<
      OutgoingMessage,
      "accountId" | "policyId" | "replyToId" | "documentIds" | "followUpDate"
    >,
  ) {
    const { repository } = this.deps;
    const account = await repository.get(
      actor.tenantId,
      "accounts",
      draft.accountId,
    );
    if (!account || account.archivedAt || account.data.consolidation)
      throw new AmsError(
        409,
        "account_unavailable",
        "Select an active primary account for this email.",
      );
    const scope = await accountScope(repository, actor.tenantId, account.id);
    const mismatch = (what: string) =>
      new AmsError(
        422,
        "account_mismatch",
        `${what} is not available on this account. Remove it and choose again.`,
      );
    if (draft.policyId) {
      const policy = await repository.get(
        actor.tenantId,
        "policies",
        draft.policyId,
      );
      if (!policy || policy.archivedAt || !scope.includes(policy.data.accountId))
        throw mismatch("The selected policy");
    }
    let reply: AmsRecord<"correspondence"> | null = null;
    if (draft.replyToId) {
      reply = await repository.get(
        actor.tenantId,
        "correspondence",
        draft.replyToId,
      );
      if (!reply || !scope.includes(reply.data.accountId))
        throw mismatch("The email being answered");
    }
    if (draft.documentIds.length && !amsCanRead(actor.role, "documents"))
      throw mismatch("An attachment");
    const documents: AmsRecord<"documents">[] = [];
    for (const id of new Set(draft.documentIds)) {
      const document = await repository.get(actor.tenantId, "documents", id);
      if (
        !document ||
        document.archivedAt ||
        !scope.includes(document.data.accountId) ||
        !document.data.storageKey.startsWith(`ams-documents/${actor.tenantId}/`)
      )
        throw mismatch("An attachment");
      documents.push(document);
    }
    if (draft.followUpDate && !amsCanWrite(actor.role, "tasks"))
      throw new AmsError(
        403,
        "permission_denied",
        "Your role cannot create follow-up tasks. Remove the follow-up date.",
      );
    return { account, reply, documents };
  }
  async saveDraft(actor: AmsActor, input: z.infer<typeof OutgoingDraftInput>) {
    await this.authorize(actor);
    const { expectedRevision, ...fields } = OutgoingDraftInput.parse(input);
    await this.context(actor, fields);
    if (expectedRevision !== null) {
      const current = await this.own(actor, fields.id);
      if (current.status !== "draft") throw notDraft();
      if (current.revision !== expectedRevision) throw changed();
      if (current.accountId !== fields.accountId) throw changed();
      return this.project(
        await this.save(actor, current, { ...fields, error: null }),
      );
    }
    const open = await this.deps.store.list(actor.tenantId, "outgoing", {
      connectionId: actor.userId,
      limit: MAX_OPEN,
    });
    if (open.items.length >= MAX_OPEN)
      throw new AmsError(
        409,
        "too_many_drafts",
        "You have 100 unfinished emails. Finish or discard some first.",
      );
    const at = this.now().toISOString();
    const value: OutgoingMessage = {
      ...fields,
      revision: 1,
      authorId: actor.userId,
      createdAt: at,
      updatedAt: at,
      status: "draft",
      open: true,
      attempt: null,
      providerMessageId: null,
      sentConfirmedBy: null,
      correspondenceId: null,
      followUpTaskId: null,
      error: null,
    };
    await this.deps.store.commit(actor.tenantId, [
      { kind: "outgoing", expectedRevision: null, value },
    ]);
    return this.project(value);
  }
  async discard(actor: AmsActor, id: string, revision: number) {
    await this.authorize(actor);
    const current = await this.own(actor, id);
    if (current.status !== "draft") throw notDraft();
    if (current.revision !== revision) throw changed();
    return this.project(
      await this.save(actor, current, {
        status: "discarded",
        open: false,
        error: null,
      }),
    );
  }
  private async compose(
    draft: OutgoingMessage,
    context: Awaited<ReturnType<OutgoingMail["context"]>>,
    sender: { name: string; address: string } | null,
  ) {
    const attachments = [];
    const started = performance.now();
    if (context.documents.filter(({ data }) => data.mediaType === HEIC).length > MAX_PHOTOS)
      throw new AmsError(
        422,
        "too_many_photos",
        `Attach up to ${MAX_PHOTOS} iPhone (HEIC) photos to one email.`,
      );
    for (const { data } of context.documents) {
      const bytes = await this.deps.files.get(data.storageKey);
      if (fileHash(bytes) !== data.sha256)
        throw new AmsError(
          409,
          "document_integrity_failure",
          `The stored file ${data.name} no longer matches its record. It was not attached.`,
        );
      // Many people can't open an iPhone photo, so the email holds a JPEG of it.
      const copy = await documentCopy(data, bytes, "email");
      if (
        data.mediaType === HEIC &&
        performance.now() - started > (this.deps.photoMs ?? PHOTO_MS)
      )
        throw new AmsError(
          503,
          "photos_slow",
          "Making JPEG copies of the photos took too long, so nothing was sent. Try again, or attach fewer photos.",
        );
      attachments.push({
        filename: copy.name,
        content: copy.bytes,
        contentType: copy.mediaType,
      });
    }
    const answered = context.reply?.data.messageId ?? "";
    const thread = /^<[^\s<>]{1,900}>$/.test(answered)
      ? { inReplyTo: answered, references: answered }
      : {};
    // Builds the message in memory only; this transport has no connection.
    const composed = await nodemailer
      .createTransport({ streamTransport: true, buffer: true, newline: "windows" })
      .sendMail({
        ...(sender
          ? {
              from: sender,
              messageId: `<${randomUUID()}@${sender.address.split("@").at(-1)}>`,
            }
          : { headers: { "X-Unsent": "1" } }),
        to: draft.to,
        cc: draft.cc,
        subject: draft.subject,
        text: draft.body,
        date: this.now(),
        attachments,
        ...thread,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
    return composed.message as Buffer;
  }
  /** The draft as a file for the person's own mail program. Nothing is sent. */
  async download(actor: AmsActor, id: string) {
    await this.authorize(actor);
    const draft = await this.own(actor, id);
    if (draft.status !== "draft") throw notDraft();
    return this.compose(draft, await this.context(actor, draft), null);
  }

  // ---- Sending ------------------------------------------------------------
  private async accessToken(actor: AmsActor, sender: MailSender) {
    const { vault, oauth, store } = this.deps;
    let credentials = vault!.credentials(
      { tenantId: actor.tenantId, id: sender.id, provider: sender.provider },
      sender.credentials!,
    );
    if (Date.parse(credentials.expiresAt) > this.now().getTime() + 60_000)
      return credentials.accessToken;
    credentials = await oauth!.refresh(sender.provider, credentials, "send");
    try {
      await store.commit(actor.tenantId, [
        {
          kind: "senders",
          expectedRevision: sender.revision,
          value: {
            ...sender,
            revision: sender.revision + 1,
            credentials: vault!.seal(
              {
                tenantId: actor.tenantId,
                id: sender.id,
                provider: sender.provider,
                purpose: "credentials",
              },
              JSON.stringify(credentials),
            ),
          },
        },
      ]);
    } catch (error) {
      // Another tab saved first. If the mailbox was disconnected, honor that.
      if (!(error instanceof AmsError)) throw error;
      const latest = await store.get(actor.tenantId, "senders", sender.id);
      if (!latest?.credentials || latest.address !== sender.address) throw changed();
    }
    return credentials.accessToken;
  }
  /**
   * One attempt per press. The exact bytes and a "sending" mark are saved before the
   * provider is contacted, so a lost answer or a stopped server can never look like
   * an unsent draft, and nothing here ever tries again by itself.
   */
  async send(
    actor: AmsActor,
    id: string,
    input: { expectedRevision: number; senderId: string; from: string },
  ) {
    await this.authorize(actor);
    const draft = await this.own(actor, id);
    if (draft.status !== "draft") throw notDraft();
    if (draft.revision !== input.expectedRevision) throw changed();
    const incomplete = (message: string) =>
      new AmsError(422, "email_incomplete", message);
    if (!draft.to.length) throw incomplete("Add at least one recipient.");
    if (!draft.subject.trim()) throw incomplete("Add a subject.");
    if (!draft.body.trim()) throw incomplete("Write a message.");
    const blanks = emailBlanks(`${draft.subject}\n${draft.body}`);
    if (blanks.length)
      throw incomplete(`Fill in ${blanks.slice(0, 5).join(", ")} before sending.`);
    const sender = await this.ownSender(actor, input.senderId);
    if (
      sender.state !== "connected" ||
      !sender.credentials ||
      !this.providers(actor.tenantId).includes(sender.provider)
    )
      throw new AmsError(
        409,
        "sender_unavailable",
        "Connect your mailbox before sending.",
      );
    if (sender.address !== input.from)
      throw new AmsError(
        409,
        "sender_changed",
        `Your connected mailbox is now ${sender.address}. Review the email and send again.`,
      );
    const context = await this.context(actor, draft);
    const bytes = await this.compose(draft, context, {
      name: actor.name,
      address: sender.address,
    });
    if (bytes.length > SEND_LIMIT[sender.provider])
      throw new AmsError(
        413,
        "email_too_large",
        sender.provider === "microsoft365"
          ? "Microsoft 365 accepts about 2 MB of attachments this way. Remove some, or download the draft and send it from your mail program."
          : "This email is over 20 MB with its attachments. Remove some before sending.",
      );
    const token = await this.accessToken(actor, sender);
    const sha256 = fileHash(bytes);
    const storageKey = `ams-documents/${actor.tenantId}/outgoing/${sha256}`;
    await this.deps.files.put(storageKey, bytes, "message/rfc822");
    const at = this.now();
    const sending = await this.save(actor, draft, {
      status: "sending",
      error: null,
      attempt: {
        senderId: sender.id,
        provider: sender.provider,
        from: sender.address,
        at: at.toISOString(),
        until: new Date(at.getTime() + ATTEMPT_MS).toISOString(),
        original: { storageKey, sha256, bytes: bytes.length },
        filingId: randomUUID(),
        followUpId: randomUUID(),
      },
    });
    const result = await (this.deps.client ?? createMailSendClient)(
      sender.provider,
      token,
    )
      .send(bytes)
      .catch(() => ({ outcome: "unknown" as const }));
    if (result.outcome === "refused")
      return this.project(
        await this.save(
          actor,
          sending,
          {
            status: "draft",
            attempt: null,
            error: { code: result.code, message: result.message },
          },
          this.event(actor, sender.id, "email_refused", result.code, id),
        ),
      );
    if (result.outcome === "unknown")
      return this.project(
        await this.save(
          actor,
          sending,
          { status: "uncertain" },
          this.event(
            actor,
            sender.id,
            "email_unconfirmed",
            "The provider did not answer. The author must check their Sent folder.",
            id,
          ),
        ),
      );
    return this.finish(
      actor,
      await this.save(
        actor,
        sending,
        {
          status: "sent",
          sentConfirmedBy: "provider",
          providerMessageId: result.messageId,
        },
        this.event(
          actor,
          sender.id,
          "email_sent",
          "The provider accepted this email for delivery.",
          id,
        ),
      ),
    );
  }
  /** The author looked in their own Sent folder and says which it was. */
  async resolve(actor: AmsActor, id: string, revision: number, sent: boolean) {
    await this.authorize(actor);
    const current = await this.own(actor, id);
    if (current.revision !== revision) throw changed();
    if (this.status(current) !== "uncertain")
      throw new AmsError(
        409,
        "email_not_uncertain",
        "This email does not need checking. Refresh to see its current state.",
      );
    const saved = await this.save(
      actor,
      current,
      sent
        ? { status: "sent", sentConfirmedBy: "author", error: null }
        : { status: "draft", attempt: null, error: null },
      this.event(
        actor,
        current.attempt!.senderId,
        "email_resolved",
        sent
          ? "The author found this email in their Sent folder."
          : "The author confirmed this email was not sent.",
        id,
      ),
    );
    return sent ? this.finish(actor, saved) : this.project(saved);
  }
  /** Files a sent email again after a failure. Never contacts the provider. */
  async file(actor: AmsActor, id: string) {
    await this.authorize(actor);
    const current = await this.own(actor, id);
    if (current.status !== "sent")
      throw new AmsError(409, "email_not_sent", "Only a sent email can be filed.");
    return current.open ? this.finish(actor, current) : this.project(current);
  }
  private async finish(actor: AmsActor, sent: OutgoingMessage) {
    const { repository, files } = this.deps;
    const attempt = sent.attempt!;
    let { correspondenceId, followUpTaskId } = sent;
    let error: OutgoingMessage["error"] = null;
    try {
      // The account may have been merged into another while this was being sent.
      const original = await repository.get(
        actor.tenantId,
        "accounts",
        sent.accountId,
      );
      const primary = original?.data.consolidation?.targetId;
      const account = primary
        ? await repository.get(actor.tenantId, "accounts", primary)
        : original;
      const accountId = account?.id ?? sent.accountId;
      if (!correspondenceId) {
        const id = `correspondence_${digest({ sha256: attempt.original.sha256 }).slice(0, 48)}`;
        if (!(await repository.get(actor.tenantId, "correspondence", id))) {
          const bytes = await files.get(attempt.original.storageKey);
          if (fileHash(bytes) !== attempt.original.sha256)
            throw new AmsError(
              409,
              "mailbox_original_changed",
              "The kept copy of this email failed its integrity check. Ask an administrator to review storage.",
            );
          await fileOriginalEmail({
            actor,
            accountId,
            filing: {
              commandId: attempt.filingId,
              expectedVersion: account?.version ?? "0".repeat(64),
              policyId: sent.policyId,
              direction: "outbound",
              shareWithAgency: true,
            },
            bytes,
            filename: "sent-email.eml",
            repository,
            files,
            service: this.deps.service(),
            source: {
              provider: attempt.provider,
              connectionId: attempt.senderId,
              messageId: sent.providerMessageId,
              direction: "outbound",
            },
            attachedDocumentIds: sent.documentIds,
          });
        }
        correspondenceId = id;
      }
      if (sent.followUpDate && !followUpTaskId) {
        const result = await this.deps.service().execute(actor, {
          id: attempt.followUpId,
          kind: "tasks",
          action: "create",
          data: {
            accountId,
            policyId: sent.policyId,
            title: `Follow up: ${sent.subject}`.slice(0, 500),
            description: `Emailed ${sent.to.join(", ")} on ${attempt.at.slice(0, 10)}.`,
            ownerId: actor.userId,
            dueDate: sent.followUpDate,
          },
        });
        followUpTaskId = result.records.find((r) => r.kind === "tasks")?.id ?? null;
      }
    } catch (failure) {
      if (!(failure instanceof AmsError))
        console.error("Filing a sent email was interrupted. Its author can retry.");
      error = safeError(failure);
    }
    return this.project(
      await this.save(actor, sent, {
        correspondenceId,
        followUpTaskId,
        error,
        open: error !== null,
      }),
    );
  }
}
