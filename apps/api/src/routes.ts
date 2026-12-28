import { withoutRecognition } from "./document-text.js";
import { documentCopy } from "./document-copy.js";
import { letterVersions } from "./broker-of-record.js";
import { randomUUID } from "node:crypto";
import { mountSubmissionRoutes } from "./submission-routes.js";
import { mountApplicationTemplates } from "./application-templates.js";
import { downloadRun } from "./carrier-arrivals.js";
import { mountCarrierFiles, canManageFiles, downloadNumber, changeFile, pausedCarrierKeys, waitingFiles } from "./carrier-files.js";
import { myCarrierWork } from "./carrier-work.js";
import type { CarrierStore } from "./carrier-store.js";
import type { AccessKeyStore } from "./access-key-store.js";
import { canManageKeys, isAccessKeyEvent, mountAccessKeys } from "./access-keys.js";
import { mountMcp } from "./mcp.js";
import { mountCertificateRoutes } from "./certificate-routes.js";
import {
  mountPortalTeamRoutes,
  type PortalDependencies,
} from "./portal-routes.js";
import { rateLimit } from "express-rate-limit";
import { feedbackInput } from "./product-feedback.js";
import { requestLimitOptions, TokenBuckets } from "./firebase/rate-limit.js";
import { boundedPortalUpload } from "./portal-upload-admission.js";
import {
  Router,
  type Request,
  type Response,
  type NextFunction,
  type RequestHandler,
} from "express";
import { z } from "zod";
import {
  AMS_KINDS,
  AmsId,
  AmsKindSchema,
  AmsListSchema,
  AmsTimeZone,
  amsCanRead,
  amsCanWrite,
  type AmsActor,
  type AmsMember,
  type AmsRecord,
  type AmsPage,
} from "@openams/contracts";
import {
  accountScope,
  AmsError,
  matches,
  type AmsRepository,
} from "./repository.js";
import { AmsService, answerFor, parseAms } from "./service.js";
import { fileHash, requestFile, verifiedFile, type AmsFiles } from "./files.js";
import { EmailFilingInput, fileOriginalEmail } from "./correspondence.js";
import { applyImport, planImport } from "./import.js";
import type { AmsDemoInfo } from "./local-demo.js";
import { mountChatRoutes, type AmsChatStore } from "./chat.js";
import { Mailboxes } from "./mailboxes.js";
import type { MailboxStore } from "./mailbox-store.js";
import type { MailboxVault } from "./mailbox-credentials.js";
import type { MailboxOAuth } from "./mailbox-oauth.js";
import { mountMailboxRoutes } from "./mailbox-routes.js";
import { authorizationPurpose } from "./mailbox-authorization.js";
import { OutgoingMail } from "./outgoing-mail.js";
import { mountOutgoingMailRoutes } from "./outgoing-mail-routes.js";
import { mountFormRoutes, type AmsFormsDependency } from "./form-routes.js";

export interface AmsRouterDependencies {
  productFeedback?: { recipient: string; send(message: string): Promise<void> };
  portal?: PortalDependencies;
  authenticate: RequestHandler;
  actor: (request: Request) => AmsActor;
  /** Seconds until this request's sign-in session expires, where sessions do expire. */
  sessionSecondsLeft?: (request: Request) => number | undefined;
  enabled: (tenantId: string) => Promise<boolean>;
  repository: () => AmsRepository;
  files: AmsFiles;
  /** Whether this deployment recognizes text in scans (docs/large-agencies.md). */
  scanText?: boolean;
  members: (tenantId: string) => Promise<AmsMember[]>;
  /** Display-only roster. Never use for permission checks, writes or delivery. */
  sessionMembers?: (tenantId: string) => Promise<AmsMember[]>;
  workspaceName: (tenantId: string) => Promise<string>;
  certificateTemplates?: (tenantId: string) => Promise<string[]>;
  timeZone?: (tenantId: string) => Promise<string>;
  authorizeScheduler?: (request: Request, tenantId: string) => Promise<boolean>;
  /** Team chat and presence. Without it the workspace hides chat. */
  chat?: AmsChatStore;
  carrierFiles?: {
    store: CarrierStore;
    issuer?: (tenant: string, id: string) => Promise<AmsMember | null>;
    guard?: RequestHandler;
  };
  /** Access keys and the MCP endpoint they open (docs/access-keys.md). Without it both are off. */
  accessKeys?: {
    store: AccessKeyStore;
    issuer?: (tenant: string, id: string) => Promise<AmsMember | null>;
    /** Runs once a key is accepted, e.g. the agency's request limit. */
    guard?: RequestHandler;
    /**
     * Asked before each tool call: may this agency read or, with `write`, change records
     * right now? Refuses by throwing an AmsError, which the assistant is shown.
     */
    admit?: (actor: AmsActor, write: boolean) => Promise<void>;
  };
  mailboxes?: {
    scheduled?: boolean;
    store: MailboxStore;
    vault?: MailboxVault;
    oauth?: MailboxOAuth;
    /** People may send from their own mailbox (AMS_MAILBOX_SEND=1). Drafts need no setting. */
    sending?: boolean;
  };
  /** Hosted forms: public intake forms and their submissions. Without it the workspace hides them. */
  forms?: AmsFormsDependency;
  demo?: {
    /** The demo a tenant is, or null when the tenant isn't a demo. */
    info: (tenantId: string) => AmsDemoInfo | null;
    start: (input: {
      commandId: string;
      restart: boolean;
      expectedTenantId: string | null;
    }) => Promise<AmsDemoInfo>;
  };
}
const MAX_CONCURRENT_EXPORTS = 2;
export function createAmsRouter(deps: AmsRouterDependencies): Router {
  const router = Router();
  const exportsRunning = new Set<string>();
  router.use(
    "/ams",
    rateLimit(requestLimitOptions(5000)),
    deps.authenticate,
    async (request: Request, response: Response, next: NextFunction) => {
      try {
        const actor = deps.actor(request);
        parseAms(AmsId, actor.tenantId);
        parseAms(AmsId, actor.userId);
        if (!(await deps.enabled(actor.tenantId))) {
          response.status(404).json({
            error: "ams_not_enabled",
            message: "Agency management is not enabled for this workspace.",
          });
          return;
        }
        response.setHeader("Cache-Control", "private, no-store");
        next();
      } catch (error) {
        next(error);
      }
    },
  );
  const handle =
    (
      action: (
        request: Request,
        response: Response,
        actor: AmsActor,
      ) => Promise<void>,
    ): RequestHandler =>
    async (request, response, next) => {
      try {
        await action(request, response, deps.actor(request));
      } catch (error) {
        if (error instanceof AmsError) {
          response
            .status(error.status)
            .json({ error: error.code, message: error.message });
          return;
        }
        next(error);
      }
    };
  const carrierWorkEnabled = (tenant: string) =>
    Boolean(deps.carrierFiles && !deps.demo?.info(tenant));
  const portalEnabled = (actor: AmsActor) =>
    Boolean(
      deps.portal &&
      (!deps.portal.hosted || deps.portal.hosted.enabled(actor.tenantId)) &&
      ["admin", "manager", "member"].includes(actor.role),
    );
  const service = () =>
    new AmsService({
      carrierWorkEnabled,
      portalEnabled,
      changeFile: (actor, sha256) => changeFile(deps, actor, sha256),
      downloadNumber: (actor, input) => downloadNumber(deps, actor, input),
      repository: deps.repository(),
      members: deps.members,
      certificateTemplates: deps.certificateTemplates,
      timeZone: deps.timeZone,
    });
  // A download read on arrival is checked with the ordinary command, as the
  // manager the upload acts for.
  mountCarrierFiles(router, deps, handle, service);
  mountAccessKeys(router, deps, handle);
  const feedbackFor = (actor: AmsActor) =>
    deps.demo?.info(actor.tenantId) ? undefined : deps.productFeedback;
  const feedbackLimit = new TokenBuckets({ capacity: 6, refillPerSecond: 1 / 60 });
  router.post("/ams/product-feedback", handle(async (req, res, actor) => {
    const inbox = feedbackFor(actor);
    if (!inbox) throw new AmsError(404, "unavailable", "Product feedback is unavailable.");
    const input = parseAms(feedbackInput, req.body);
    // A change in routing requires the author to review the new recipient.
    if (input.recipient !== inbox.recipient)
      throw new AmsError(409, "recipient_changed", "The feedback address changed. Reload before sending.");
    if (!feedbackLimit.take(actor.tenantId))
      throw new AmsError(429, "rate_limited", "Please wait a minute before sending more feedback.");
    try {
      await inbox.send(input.message);
    } catch {
      throw new AmsError(502, "unconfirmed", "Mail acceptance is uncertain. Check before sending again.");
    }
    res.json({ accepted: true });
  }));
  if (deps.mailboxes) {
    const outgoing = new OutgoingMail({
      ...deps.mailboxes,
      allowedSend: (tenant) => !deps.demo?.info(tenant),
      repository: deps.repository(),
      files: deps.files,
      service,
      members: deps.members,
    });
    mountOutgoingMailRoutes(router, outgoing, handle);
    mountMailboxRoutes(
      router,
      new Mailboxes({
        ...deps.mailboxes,
        allowedSchedule: (tenant) => !deps.demo?.info(tenant),
        repository: deps.repository(),
        files: deps.files,
        service,
        members: deps.members,
      }),
      handle,
      {
        purpose: (actor, query) =>
          authorizationPurpose(deps.mailboxes!.store, actor, query),
        complete: (actor, provider, query) =>
          outgoing.complete(actor, provider, query),
      },
    );
  }
  mountCertificateRoutes(router, deps, handle, service);
  if (deps.portal) mountPortalTeamRoutes(router, deps.portal, deps.actor);
  mountApplicationTemplates(router, deps, handle, service);
  mountSubmissionRoutes(router, deps, handle, service);
  mountFormRoutes(router, deps, handle, service);
  router.post(
    "/internal/ams/reminders/process",
    rateLimit(requestLimitOptions(10)),
    async (request, response, next) => {
      try {
        if (!deps.authorizeScheduler) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        const { tenantId } = parseAms(
          z.object({ tenantId: AmsId }).strict(),
          request.body,
        );
        if (!(await deps.authorizeScheduler(request, tenantId))) {
          response.status(404).json({ error: "not_found" });
          return;
        }
        if (!(await deps.enabled(tenantId))) {
          response.status(404).json({ error: "ams_not_enabled" });
          return;
        }
        const { processed, conflicts, more } =
          await service().processDueReminders(tenantId);
        const downloads = await downloadRun(deps)?.(
          tenantId,
          Date.now() + 30_000,
        );
        response.setHeader("Cache-Control", "no-store");
        response.json({
          processed,
          conflicts,
          more: more || Boolean(downloads?.more),
          ...(downloads && {
            downloadsChecked: downloads.checked,
            changesRecorded: downloads.recorded,
          }),
        });
      } catch (error) {
        next(error);
      }
    },
  );
  router.get(
    "/ams/session",
    handle(async (request, response, actor) => {
      const sessionSecondsLeft = deps.sessionSecondsLeft?.(request);
      const setup = await deps
        .repository()
        .get(actor.tenantId, "workspace", "agency");
      const [members, workspaceName, timeZone, carrierKeysPaused, waiting] = await Promise.all([
        (deps.sessionMembers ?? deps.members)(actor.tenantId),
        deps.workspaceName(actor.tenantId),
        setup
          ? Promise.resolve(setup.data.timeZone)
          : (deps.timeZone?.(actor.tenantId) ?? Promise.resolve("UTC")).catch(
              (error) => {
                if (
                  error instanceof AmsError &&
                  error.code === "agency_time_zone_required"
                )
                  return null;
                throw error;
              },
            ),
        // Beside the member list: both can wait for the same slow office lookup.
        canManageFiles(deps, actor) ? pausedCarrierKeys(deps, actor.tenantId) : 0,
        waitingFiles(deps, actor),
      ]);
      response.json({
        actor,
        portalEnabled: portalEnabled(actor),
        ...(sessionSecondsLeft === undefined ? {} : { sessionSecondsLeft }),
        members,
        workspaceName: setup?.data.name ?? workspaceName,
        timeZone: parseAms(AmsTimeZone, timeZone ?? "UTC"),
        calendarConfigured: timeZone !== null,
        defaultOwnerId: setup?.data.defaultOwnerId ?? null,
        demoAvailable: Boolean(deps.demo),
        demo: deps.demo?.info(actor.tenantId) ?? null,
        chatEnabled: Boolean(deps.chat),
        carrierAssignmentsEnabled: actor.role === "member" && carrierWorkEnabled(actor.tenantId),
        carrierFilesEnabled: canManageFiles(deps, actor),
        carrierKeysPaused,
        // Only those that wait for a person. OpenAMS checks the others itself.
        ...waiting,
        productFeedbackTo: feedbackFor(actor)?.recipient,
        accessKeysEnabled: canManageKeys(deps, actor),
        mailboxReviewEnabled: Boolean(deps.mailboxes),
        outgoingMailEnabled:
          Boolean(deps.mailboxes) && amsCanWrite(actor.role, "correspondence"),
        formsEnabled: Boolean(deps.forms),
        formPublishingEnabled: Boolean(
          deps.forms && deps.forms.publishing !== false,
        ),
        readableKinds: AMS_KINDS.filter((kind) => amsCanRead(actor.role, kind)),
        certificateTemplateHashes:
          (await deps.certificateTemplates?.(actor.tenantId)) ?? [],
        writableKinds: AMS_KINDS.filter((kind) =>
          amsCanWrite(actor.role, kind),
        ),
      });
    }),
  );
  if (deps.chat)
    mountChatRoutes(router, {
      chat: deps.chat,
      members: deps.members,
      handle,
    });
  router.post(
    "/ams/demo/start",
    handle(async (request, response, actor) => {
      if (!deps.demo)
        throw new AmsError(
          404,
          "not_found",
          "Demo is unavailable in this environment.",
        );
      if (actor.role !== "admin")
        throw new AmsError(
          403,
          "permission_denied",
          "Use the local administrator to start a demo.",
        );
      const input = parseAms(
        z
          .object({
            commandId: z.string().uuid(),
            restart: z.boolean().default(false),
            expectedTenantId: z.string().nullable().default(null),
          })
          .strict(),
        request.body,
      );
      response.json(await deps.demo.start(input));
    }),
  );
  router.post(
    "/ams/reminders/process",
    handle(async (_request, response, actor) => {
      if (!["admin", "manager"].includes(actor.role))
        throw new AmsError(
          403,
          "manager_required",
          "Only an agency manager can run the team reminder queue.",
        );
      response.json(await service().processDueReminders(actor.tenantId));
    }),
  );
  router.post(
    "/ams/accounts/:id/emails",
    boundedPortalUpload(handle(async (request, response, actor) => {
      if (!amsCanWrite(actor.role, "correspondence"))
        throw new AmsError(
          403,
          "permission_denied",
          "Your role cannot file correspondence.",
        );
      const bytes = requestFile(
        request,
        "Upload the original .eml as application/octet-stream.",
      );
      const accountId = parseAms(AmsId, request.params.id);
      const filing = parseAms(EmailFilingInput, {
        ...request.query,
        shareWithAgency: request.query.shareWithAgency === "true",
      });
      let filename: string;
      try {
        filename = decodeURIComponent(request.header("x-file-name") || "");
      } catch {
        throw new AmsError(
          400,
          "invalid_file_name",
          "The file name encoding is invalid.",
        );
      }
      const result = await fileOriginalEmail({
        actor,
        accountId,
        filing,
        filename,
        bytes,
        repository: deps.repository(),
        files: deps.files,
        service: service(),
      });
      response.status(result.replayed ? 200 : 201).json(result);
    })),
  );
  router.get(
    "/ams/carrier-work",
    handle(async (_request, response, actor) => {
      if (!carrierWorkEnabled(actor.tenantId) || actor.role !== "member")
        throw new AmsError(403, "permission_denied", "Staff follow-ups are unavailable.");
      response.json(await myCarrierWork(deps.repository(), actor, await deps.members(actor.tenantId)));
    }),
  );
  router.get(
    "/ams/records/:kind",
    handle(async (request, response, actor) => {
      const kind = parseAms(AmsKindSchema, request.params.kind);
      if (!amsCanRead(actor.role, kind))
        throw new AmsError(
          403,
          "permission_denied",
          "Your role cannot read these records.",
        );
      const { ids, ...options } = parseAms(AmsListSchema, request.query);
      if (ids) {
        const found = await Promise.all(
          [...new Set(ids.split(","))].map((id) =>
            deps.repository().get(actor.tenantId, kind, id),
          ),
        );
        // Ids that are missing here are left out, like any other record not found.
        response.json({
          items: found.filter((record) => record && matches(record, options)),
          nextCursor: null,
        });
        return;
      }
      const accountIds = options.accountId
        ? await accountScope(
            deps.repository(),
            actor.tenantId,
            options.accountId,
          )
        : undefined;
      const page = await deps.repository().list(actor.tenantId, kind, {
        ...options,
        ...(accountIds ? { accountIds } : {}),
      });
      response.json(deps.scanText ? page : withoutRecognition(page));
    }),
  );
  router.get(
    "/ams/records/:kind/:id",
    handle(async (request, response, actor) => {
      const kind = parseAms(AmsKindSchema, request.params.kind);
      const id = parseAms(AmsId, request.params.id);
      if (!amsCanRead(actor.role, kind))
        throw new AmsError(
          403,
          "permission_denied",
          "Your role cannot read these records.",
        );
      const record = await deps.repository().get(actor.tenantId, kind, id);
      if (!record) throw new AmsError(404, "not_found", "Record not found.");
      response.setHeader("ETag", `"${record.version}"`);
      response.json({ record });
    }),
  );
  router.get(
    "/ams/records/:kind/:id/revisions/:revision",
    handle(async (request, response, actor) => {
      const kind = parseAms(AmsKindSchema, request.params.kind);
      const id = parseAms(AmsId, request.params.id);
      const revision = parseAms(
        z.coerce.number().int().positive().safe(),
        request.params.revision,
      );
      if (!amsCanRead(actor.role, kind))
        throw new AmsError(
          403,
          "permission_denied",
          "Your role cannot read these records.",
        );
      const record = await deps
        .repository()
        .revision(actor.tenantId, kind, id, revision);
      if (!record) throw new AmsError(404, "not_found", "Revision not found.");
      response.json({ record });
    }),
  );
  router.get(
    "/ams/audit",
    handle(async (request, response, actor) => {
      const query = parseAms(
        z
          .object({
            accountId: AmsId.optional(),
            before: z.coerce.number().int().positive().safe().optional(),
            limit: z.coerce.number().int().min(1).max(100).default(50),
          })
          .strict(),
        request.query,
      );
      const scope = query.accountId
        ? await accountScope(deps.repository(), actor.tenantId, query.accountId)
        : undefined;
      const result = await deps
        .repository()
        .history(actor.tenantId, scope, query.before, query.limit);
      response.json({
        ...result,
        items: result.items
          .map((event) => ({
            ...event,
            records: event.records.filter((record) =>
              amsCanRead(actor.role, record.kind),
            ),
          }))
          // An access key being created or revoked changes no record; those who
          // manage keys see it all the same.
          .filter(
            (event) =>
              event.records.length ||
              (isAccessKeyEvent(event) && canManageKeys(deps, actor)),
          ),
      });
    }),
  );
  router.post(
    "/ams/commands",
    handle(async (request, response, actor) => {
      response.json(
        answerFor(actor, await service().execute(actor, request.body)),
      );
    }),
  );
  // Cheapest authenticated call: the web proxy uses it to confirm a session before it
  // reads a large upload body.
  router.get(
    "/ams/whoami",
    handle(async (_request, response, actor) => {
      response.json({ role: actor.role });
    }),
  );
  // The same check as a change: with external access control, a read-only, suspended or
  // pending agency is refused here (402) before the proxy reads an upload it would refuse.
  router.post(
    "/ams/upload-check",
    handle(async (_request, response) => {
      response.json({ ok: true });
    }),
  );
  // One import step per agency at a time, and a few per process: planning an import
  // reads the agency's accounts, policies and the target kind into memory.
  const importsRunning = new Set<string>();
  const guardedImport = async <T>(
    actor: AmsActor,
    work: () => Promise<T>,
  ): Promise<T> => {
    if (importsRunning.has(actor.tenantId))
      throw new AmsError(
        409,
        "import_in_progress",
        "An import step for this workspace is already running. Try again when it finishes.",
      );
    if (importsRunning.size >= MAX_CONCURRENT_EXPORTS)
      throw new AmsError(
        503,
        "import_busy",
        "The server is busy with other imports. Try again in a minute.",
      );
    importsRunning.add(actor.tenantId);
    try {
      return await work();
    } finally {
      importsRunning.delete(actor.tenantId);
    }
  };
  mountMcp(router, deps, { service, guardedImport });
  router.post(
    "/ams/import/validate",
    handle(async (request, response, actor) => {
      response.json(
        await guardedImport(actor, () =>
          planImport(actor, request.body, deps.repository(), () =>
            deps.members(actor.tenantId),
          ),
        ),
      );
    }),
  );
  router.post(
    "/ams/import/apply",
    handle(async (request, response, actor) => {
      const body = parseAms(
        z
          .object({
            input: z.unknown(),
            fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
        request.body,
      );
      response.json(
        await guardedImport(actor, () =>
          applyImport(
            actor,
            body.input,
            deps.repository(),
            service(),
            body.fingerprint,
            () => deps.members(actor.tenantId),
          ),
        ),
      );
    }),
  );
  router.post(
    "/ams/accounts/:id/documents",
    boundedPortalUpload(handle(async (request, response, actor) => {
      if (!amsCanWrite(actor.role, "documents"))
        throw new AmsError(
          403,
          "permission_denied",
          "Your role cannot upload documents.",
        );
      const accountId = parseAms(AmsId, request.params.id);
      const repository = deps.repository();
      const account = await repository.get(
        actor.tenantId,
        "accounts",
        accountId,
      );
      if (!account || account.archivedAt)
        throw new AmsError(404, "not_found", "Account not found.");
      const input = parseAms(
        z
          .object({
            commandId: z.string().uuid(),
            policyId: AmsId.optional(),
            ...letterVersions.partial().shape,
            category: z
              .enum([
                "policy",
                "endorsement",
                "application",
                "certificate",
                "claims",
                "billing",
                "correspondence",
                "other",
              ])
              .default("other"),
            supersedesId: AmsId.optional(),
            description: z.string().max(10000).default(""),
          })
          .strict(),
        request.query,
      );
      const versions = input.accountVersion || input.policyVersion || input.insuredVersion
        ? parseAms(letterVersions, input)
        : undefined;
      const bytes = requestFile(
        request,
        "Upload the file as application/octet-stream.",
      );
      let filename: string;
      try {
        filename = decodeURIComponent(request.header("x-file-name") ?? "");
      } catch {
        throw new AmsError(
          400,
          "invalid_file_name",
          "The file name encoding is invalid.",
        );
      }
      const scope = await accountScope(repository, actor.tenantId, accountId);
      for (const [kind, id] of [
        ["policies", input.policyId],
        ["documents", input.supersedesId],
      ] as const)
        if (id) {
          const related = await repository.get(actor.tenantId, kind, id);
          if (
            !related ||
            related.archivedAt ||
            !scope.includes(related.data.accountId)
          )
            throw new AmsError(
              422,
              "account_mismatch",
              "Related documents and policies must belong to this account.",
            );
        }
      const metadata = verifiedFile(filename, bytes);
      const key = `ams-documents/${actor.tenantId}/${input.commandId}/${metadata.sha256}`;
      // An immutable content-addressed object may remain after a failed metadata transaction.
      // It is never listed/downloadable without authorized metadata; retries reuse the bytes.
      await deps.files.put(key, bytes, metadata.mediaType);
      const result = await service().createDocument(actor, {
        id: input.commandId,
        action: "create",
        kind: "documents",
        reason: "",
        data: {
          accountId,
          policyId: input.policyId ?? null,
          ...metadata,
          bytes: Buffer.byteLength(request.body),
          storageKey: key,
          category: input.category,
          supersedesId: input.supersedesId ?? null,
          description: input.description,
        },
      }, versions);
      response.status(result.replayed ? 200 : 201).json(result);
    })),
  );
  router.get(
    "/ams/documents/:id/content",
    handle(async (request, response, actor) => {
      if (!amsCanRead(actor.role, "documents"))
        throw new AmsError(
          403,
          "permission_denied",
          "Your role cannot read these records.",
        );
      const document = await deps
        .repository()
        .get(actor.tenantId, "documents", parseAms(AmsId, request.params.id));
      if (!document || document.archivedAt)
        throw new AmsError(404, "not_found", "Document not found.");
      if (
        !document.data.storageKey.startsWith(`ams-documents/${actor.tenantId}/`)
      )
        throw new AmsError(
          409,
          "invalid_document_reference",
          "The stored document reference is invalid.",
        );
      const bytes = await deps.files.get(document.data.storageKey);
      if (
        fileHash(bytes) !== document.data.sha256 ||
        bytes.length !== document.data.bytes
      )
        throw new AmsError(
          409,
          "document_integrity_failure",
          "The stored file does not match its recorded fingerprint.",
        );
      // Windows, and most carriers, can't open an iPhone photo as it was taken.
      const copy = await documentCopy(document.data, bytes, request.query.as);
      response.setHeader("Content-Type", copy.mediaType);
      response.setHeader("Content-Length", copy.bytes.length);
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(copy.name).replace(/'/g, "%27")}`,
      );
      response.send(copy.bytes);
    }),
  );
  router.get(
    "/ams/export",
    handle(async (_request, response, actor) => {
      if (!["admin", "manager"].includes(actor.role))
        throw new AmsError(
          403,
          "manager_required",
          "An administrator or manager must export the full workspace.",
        );
      // One export per agency at a time, and a few per process: an export reads every
      // record. It sends them a page at a time, so its size does not matter to memory.
      if (exportsRunning.has(actor.tenantId))
        throw new AmsError(
          409,
          "export_in_progress",
          "An export for this workspace is already running. Try again when it finishes.",
        );
      if (exportsRunning.size >= MAX_CONCURRENT_EXPORTS)
        throw new AmsError(
          503,
          "export_busy",
          "The server is busy with other exports. Try again in a minute.",
        );
      exportsRunning.add(actor.tenantId);
      try {
        const startedAt = new Date().toISOString();
        const send = async (text: string) => {
          if (response.destroyed) throw new Error("The export was cancelled.");
          if (!response.write(text))
            await new Promise<void>((resolve) => {
              const done = () => {
                response.off("drain", done).off("close", done);
                resolve();
              };
              response.on("drain", done).on("close", done);
            });
        };
        let first = true;
        for (const kind of AMS_KINDS) {
          let cursor: string | null = null;
          do {
            const page: AmsPage<AmsRecord> = await deps
              .repository()
              .list(actor.tenantId, kind, {
                limit: 500,
                includeArchived: "true",
                ...(cursor ? { cursor } : {}),
              });
            // Headers wait for the first page, so a refusal is still a plain error.
            if (!response.headersSent) {
              response.setHeader("Content-Type", "application/json; charset=utf-8");
              response.setHeader(
                "Content-Disposition",
                'attachment; filename="agency-records.json"',
              );
              await send(
                `${JSON.stringify({
                  schemaVersion: 1,
                  workspaceId: actor.tenantId,
                  startedAt,
                  consistency:
                    "Versioned record export; not a point-in-time database backup. Original file bytes are downloaded separately.",
                }).slice(0, -1)},"records":[`,
              );
            }
            if (page.items.length)
              await send(
                (first ? "" : ",") +
                  page.items.map((record) => JSON.stringify(record)).join(","),
              );
            first &&= !page.items.length;
            cursor = page.nextCursor;
          } while (cursor);
        }
        response.end(
          `],"finishedAt":${JSON.stringify(new Date().toISOString())}}`,
        );
      } catch (error) {
        // Once records are on their way, cut the connection: the download then fails
        // instead of leaving a shorter file that looks complete.
        if (!response.headersSent) throw error;
        response.destroy();
      } finally {
        exportsRunning.delete(actor.tenantId);
      }
    }),
  );
  return router;
}
