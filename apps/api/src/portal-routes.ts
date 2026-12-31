import { boundedPortalUpload } from "./portal-upload-admission.js";
import {
  Router,
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { rateLimit } from "express-rate-limit";
import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import { z } from "zod";
import {
  AmsId,
  PortalInviteInput,
  PortalReplyInput,
  PortalRequestInput,
  PortalUpdateInput,
  PortalBrandUpdate,
  PortalNotificationSettings,
  amsCalendarDate,
  amsPolicyStatusAt,
  type AmsActor,
  type AmsKind,
  type AmsRecord,
  type PortalRequest,
  type PortalGrant,
  type PortalSnapshot,
  type PortalBrand,
} from "@openams/contracts";
import { AmsError, type AmsRepository } from "./repository.js";
import { AmsService, parseAms } from "./service.js";
import { fileHash, requestFile, verifiedFile, type AmsFiles } from "./files.js";
import { documentCopy } from "./document-copy.js";
import {
  addClientFile,
  clientUploadFiling,
  portalServiceMember,
  type PortalPersistence,
  type PortalAccess,
  type PortalClientFile,
  type HostedPortalIdentity,
  type PortalSites,
} from "./portal-persistence.js";
import type { AmsRouterDependencies } from "./routes.js";
import { requestLimitOptions } from "./firebase/rate-limit.js";
import type { PortalUploads } from "./firebase/portal-uploads.js";
import { staffPage } from "./portal-staff.js";
import { clientPortalRequest } from "./portal-projection.js";
import {
  clientSelfService,
  mountClientSelfService,
  mountTeamSelfService,
} from "./portal-self-service.js";
import {
  clientNotice,
  clientSeesPolicy,
  hiddenPolicies,
  renewalPrompts,
} from "./portal-visibility.js";

export type PortalDependencies = {
  store: PortalPersistence;
  identity?: HostedPortalIdentity;
  uploads?: PortalUploads;
  mail?: {
    signIn(
      tenant: string,
      brand: PortalBrand,
      input: { email: string; invitation?: string },
      appCheck?: string,
    ): Promise<void>;
    deliveries: {
      list(tenant: string): Promise<unknown[]>;
      deliveryPage(
        tenant: string,
        section: "deliveries" | "events",
        cursor?: string,
      ): Promise<{
        deliveries: { accountId: string }[];
        nextCursor: string | null;
      }>;
      retry(
        tenant: string,
        actor: string,
        id: string,
        acknowledgeDuplicate: boolean,
      ): Promise<void>;
      report(
        tenant: string,
        actor: string,
        id: string,
        input: {
          outcome: "delivered" | "bounced" | "complained";
          reference: string;
        },
      ): Promise<void>;
      resume(tenant: string, actor: string, id: string): Promise<void>;
    };
  };
  hosted?: {
    sites: PortalSites;
    origin: string;
    enabled(tenant: string): boolean;
    access(
      tenant: string,
    ): Promise<"active" | "read_only" | "pending" | "suspended">;
    admit?(tenant: string, write: boolean): Promise<void>;
  };
  repository: AmsRepository;
  files: AmsFiles;
  members: AmsRouterDependencies["members"];
  workspaceName: AmsRouterDependencies["workspaceName"];
  /** The deployment's calendar for an agency that has not saved its own time zone. */
  timeZone?: AmsRouterDependencies["timeZone"];
};
const bearer = (req: Request) =>
  req.header("authorization")?.replace(/^Bearer /, "") ?? "";
const safe =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res).catch(next);
  };
const notFound = () =>
  new AmsError(404, "not_found", "This item is not available.");
const teamPermission = (actor: AmsActor) => {
  if (!["admin", "manager", "member"].includes(actor.role))
    throw new AmsError(
      403,
      "permission_denied",
      "Your role cannot manage the client portal.",
    );
};
async function records<K extends AmsKind>(
  repository: AmsRepository,
  tenant: string,
  kind: K,
  accountId?: string,
): Promise<AmsRecord<K>[]> {
  const rows: AmsRecord<K>[] = [];
  let cursor: string | undefined;
  do {
    const page = await repository.list(tenant, kind, {
      limit: 200,
      includeArchived: "false",
      ...(accountId ? { accountId } : {}),
      ...(cursor ? { cursor } : {}),
    });
    rows.push(...page.items);
    if (rows.length > 1000)
      throw new AmsError(
        422,
        "portal_capacity",
        "This workspace exceeds the current portal capacity. Contact your agency.",
      );
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}
async function activeAccount(
  deps: PortalDependencies,
  tenant: string,
  id: string,
) {
  const account = await deps.repository.get(tenant, "accounts", id);
  if (
    !account ||
    account.archivedAt ||
    account.data.consolidation ||
    account.data.status === "archived"
  )
    throw notFound();
  return account;
}
async function snapshot(
  deps: PortalDependencies,
  tenant: string,
  access?: PortalAccess,
  actor?: AmsActor,
): Promise<PortalSnapshot> {
  const accountId = access?.accountId;
  const [
    accounts,
    policies,
    documents,
    requests,
    shares,
    members,
    setup,
    grants,
    pendingUploads,
  ] = await Promise.all([
    accountId
      ? activeAccount(deps, tenant, accountId).then((x) => [x])
      : records(deps.repository, tenant, "accounts"),
    records(deps.repository, tenant, "policies", accountId),
    records(deps.repository, tenant, "documents", accountId),
    deps.store.list<PortalRequest>(tenant, "requests", { accountId }),
    deps.store.list<{ id: string }>(
      tenant,
      "shares",
      deps.hosted ? { accountId } : {},
    ),
    actor ? deps.members(tenant) : Promise.resolve([]),
    deps.repository.get(tenant, "workspace", "agency"),
    actor && ["admin", "manager"].includes(actor.role)
      ? deps.store.list<PortalGrant>(tenant, "grants")
      : Promise.resolve([]),
    deps.uploads
      ? deps.uploads.list(tenant, accountId)
      : Promise.resolve(undefined),
  ]);
  const shared = new Set(shares.map((x) => x.id));
  const visibleAccounts = accounts.filter(
    (x) => !x.data.consolidation && x.data.status !== "archived",
  );
  const ids = new Set(visibleAccounts.map((x) => x.id));
  const today = amsCalendarDate(new Date(), setup?.data.timeZone || "UTC");
  // The team sees every policy here. Only a client's view leaves out what was hidden.
  const hidden = access
    ? await hiddenPolicies(deps, tenant, policies, shared)
    : new Set<string>();
  const visiblePolicies = policies.filter(
    (x) => ids.has(x.data.accountId) && clientSeesPolicy(x, hidden),
  );
  const policyIds = new Set(visiblePolicies.map((x) => x.id));
  const prompts = access && renewalPrompts(visiblePolicies, today);
  return {
    ...(deps.hosted ? { portal: await portalInfo(deps, tenant) } : {}),
    ...(access
      ? await clientSelfService(deps, tenant, access.accountId, {
          shared,
          hidden,
          policies,
          documents,
        })
      : {}),
    agencyName: setup?.data.name || (await deps.workspaceName(tenant)),
    client: access ? { name: access.name, email: access.email } : null,
    actor: actor ? { name: actor.name, role: actor.role } : null,
    accounts: visibleAccounts.map(({ id, data: d }) => ({
      id,
      name: d.name,
      email: d.email,
      phone: d.phone,
      address: [
        d.address.line1,
        d.address.line2,
        [d.address.city, d.address.state, d.address.postalCode]
          .filter(Boolean)
          .join(" "),
      ]
        .filter(Boolean)
        .join(", "),
    })),
    // Explicit field projections: never expose commission, internal notes, references or storage keys.
    policies: visiblePolicies.map((policy) => {
      const { id, updatedAt, data: d } = policy;
      const notice = clientNotice(policy, shared, today);
      return {
        id,
        recordUpdatedAt: updatedAt,
        accountId: d.accountId,
        line: d.line,
        number: d.number,
        carrier: d.carrier,
        effectiveDate: d.effectiveDate,
        expirationDate: d.expirationDate,
        status: amsPolicyStatusAt(d, today),
        premiumCents: d.premiumCents,
        billing: d.billing,
        coverages: d.coverages.map((c) => ({
          name: c.name,
          limit: c.limit,
          deductible: c.deductible,
        })),
        ...(notice ? { notice } : {}),
        ...(!notice && prompts?.has(id) ? { renewalPrompt: true as const } : {}),
      };
    }),
    documents: documents
      .filter((d) => ids.has(d.data.accountId) && (actor || shared.has(d.id)))
      .map(({ id, data: d, createdAt }) => ({
        id,
        accountId: d.accountId,
        policyId: d.policyId && policyIds.has(d.policyId) ? d.policyId : null,
        name: d.name,
        category: d.category,
        bytes: d.bytes,
        createdAt,
        shared: shared.has(id),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    requests: requests
      .filter((r) => ids.has(r.accountId))
      .map((r) => (actor ? r : clientPortalRequest(r)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    members: members
      .filter(portalServiceMember)
      .map((m) => ({ id: m.id, name: m.name, role: m.role })),
    grants,
    ...(pendingUploads
      ? {
          pendingUploads: pendingUploads.filter((row) =>
            ids.has(row.accountId),
          ),
        }
      : {}),
  };
}
async function portalInfo(deps: PortalDependencies, tenant: string) {
  const brand = await deps.hosted!.sites.get(tenant);
  if (!brand) return undefined;
  return {
    site: brand.site,
    url: `${deps.hosted!.origin}/portal/${brand.site}`,
    uploads: Boolean(deps.uploads),
    mail: Boolean(deps.mail),
    readOnly: (await deps.hosted!.access(tenant)) === "read_only",
    brand,
  };
}
async function download(
  deps: PortalDependencies,
  res: Response,
  tenant: string,
  accountId: string,
  id: string,
  actor: string,
  as: unknown,
) {
  const document = await deps.repository.get(tenant, "documents", id);
  if (
    !document ||
    document.archivedAt ||
    document.data.accountId !== accountId ||
    !(await deps.store.shared(tenant, id))
  )
    throw notFound();
  if (!document.data.storageKey.startsWith(`ams-documents/${tenant}/`))
    throw notFound();
  const bytes = await deps.files.get(document.data.storageKey);
  if (
    bytes.length !== document.data.bytes ||
    fileHash(bytes) !== document.data.sha256
  )
    throw new AmsError(
      409,
      "file_integrity",
      "This file could not be verified. Contact your agency.",
    );
  const copy = await documentCopy(document.data, bytes, as);
  res.set({
    "Content-Type": copy.mediaType,
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(copy.name).replace(/'/g, "%27")}`,
    "X-Content-Type-Options": "nosniff",
  });
  await deps.store.recordAccess(tenant, actor, "document_download", id);
  res.send(copy.bytes);
}
export function createPortalRouter(
  deps: PortalDependencies,
  demo?: {
    token: string;
    account: () => { tenantId: string; accountId: string } | null;
    brand: (agencyName: string) => PortalBrand;
    /** A single-use invitation for the fictional contact. */
    invite: (account: {
      tenantId: string;
      accountId: string;
    }) => Promise<string>;
  },
) {
  const router = Router();
  router.use(
    "/portal",
    rateLimit(requestLimitOptions(300)),
    (_req, res, next) => {
      res.set("Cache-Control", "private, no-store");
      next();
    },
  );
  if (deps.hosted) {
    const hosted = deps.hosted;
    router.use("/portal", (req, res, next) => {
      void (async () => {
        const site = await hosted.sites.resolve(
          req.header("x-portal-site") ?? "",
        );
        if (!site || !hosted.enabled(site.tenantId)) throw notFound();
        const state = await hosted.access(site.tenantId);
        if (state === "pending" || state === "suspended") throw notFound();
        if (
          state === "read_only" &&
          req.method !== "GET" &&
          !["/sign-in-link", "/session", "/logout", "/account"].includes(
            req.path,
          )
        )
          throw new AmsError(
            403,
            "portal_read_only",
            "Your agency is temporarily unable to accept changes. Contact your team for help.",
          );
        res.locals.portalSite = site;
        next();
      })().catch(next);
    });
    router.get(
      "/portal/brand",
      safe(async (_req, res) => {
        res.json(res.locals.portalSite.brand);
      }),
    );
  }
  router.post(
    "/portal/sign-in-link",
    rateLimit(requestLimitOptions(20)),
    safe(async (req, res) => {
      if (!deps.hosted || !deps.mail) {
        res.json({ handled: false });
        return;
      }
      const input = parseAms(
        z
          .object({
            email: z.email().max(254),
            invitation: z
              .string()
              .regex(/^[A-Za-z0-9_-]{43}$/)
              .optional(),
          })
          .strict(),
        req.body,
      );
      const site = res.locals.portalSite;
      await deps.mail.signIn(
        site.tenantId,
        site.brand,
        input,
        req.header("x-firebase-appcheck"),
      );
      res.json({ handled: true });
    }),
  );
  router.post(
    "/portal/session",
    rateLimit(requestLimitOptions(20)),
    safe(async (req, res) => {
      if (deps.identity) {
        const input = parseAms(
          z
            .object({
              idToken: z.string().min(1).max(16000),
              invitation: z
                .string()
                .regex(/^[A-Za-z0-9_-]{43}$/)
                .optional(),
              grantId: AmsId.optional(),
            })
            .strict(),
          req.body,
        );
        let token = await deps.identity.session(
          res.locals.portalSite.tenantId,
          input,
          req.header("x-firebase-appcheck"),
        );
        const selected = await deps.store.authenticate(token);
        try {
          await activeAccount(deps, selected.tenantId, selected.accountId);
        } catch (error) {
          if (!(error instanceof AmsError) || error.status !== 404) throw error;
          // An archived account must not strand another explicitly accepted grant.
          const grants = await deps.identity.accounts(token);
          let next: PortalAccess | undefined;
          for (const grant of grants) {
            try {
              await activeAccount(deps, grant.tenantId, grant.accountId);
              next = grant;
              break;
            } catch (error) {
              if (!(error instanceof AmsError) || error.status !== 404)
                throw error;
            }
          }
          if (!next) {
            await deps.store.logout(token);
            throw notFound();
          }
          token = await deps.identity.switchAccount(token, next.id);
        }
        res.json({ token });
        return;
      }
      const input = parseAms(
        z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
        req.body,
      );
      const token = await deps.store.exchange(input.token);
      res.json({ token });
    }),
  );
  if (demo) {
    const demoAccount = (req: Request) => {
      const hash = (s: string) => createHash("sha256").update(s).digest();
      if (!timingSafeEqual(hash(bearer(req)), hash(demo.token)))
        throw notFound();
      const account = demo.account();
      if (!account) throw notFound();
      return account;
    };
    // The local evaluation shows the fictional agency's own name and mark to clients.
    router.get(
      "/portal/demo",
      safe(async (req, res) => {
        const { tenantId } = demoAccount(req);
        const setup = await deps.repository.get(
          tenantId,
          "workspace",
          "agency",
        );
        res.json({
          brand: demo.brand(
            setup?.data.name || (await deps.workspaceName(tenantId)),
          ),
        });
      }),
    );
    router.post(
      "/portal/demo",
      safe(async (req, res) => {
        const account = demoAccount(req);
        res.json({
          token: await deps.store.exchange(await demo.invite(account)),
        });
      }),
    );
  }
  router.use("/portal", (req, res, next) => {
    void (async () => {
      const access = await deps.store.authenticate(bearer(req));
      if (deps.hosted && access.tenantId !== res.locals.portalSite.tenantId)
        throw notFound();
      if (
        !deps.identity ||
        !["/accounts", "/account", "/logout"].includes(req.path)
      )
        await activeAccount(deps, access.tenantId, access.accountId);
      await deps.hosted?.admit?.(
        access.tenantId,
        req.method !== "GET" &&
          !["/logout", "/account", "/upload-check"].includes(req.path),
      );
      res.locals.portal = access;
      next();
    })().catch(next);
  });
  return finishPortalRouter(router, deps);
}
function finishPortalRouter(router: Router, deps: PortalDependencies) {
  if (deps.identity) {
    router.get(
      "/portal/accounts",
      safe(async (req, res) => {
        const grants = await deps.identity!.accounts(bearer(req));
        const accounts = [];
        const seen = new Set<string>();
        for (const grant of grants) {
          if (seen.has(grant.accountId)) continue;
          const account = await deps.repository.get(
            grant.tenantId,
            "accounts",
            grant.accountId,
          );
          if (
            account &&
            !account.archivedAt &&
            !account.data.consolidation &&
            account.data.status !== "archived"
          ) {
            accounts.push({
              grantId: grant.id,
              accountId: account.id,
              name: account.data.name,
            });
            seen.add(account.id);
          }
        }
        res.json({ accounts });
      }),
    );
    router.post(
      "/portal/account",
      safe(async (req, res) => {
        const input = parseAms(z.object({ grantId: AmsId }).strict(), req.body);
        const target = (await deps.identity!.accounts(bearer(req))).find(
          (grant) => grant.id === input.grantId,
        );
        if (!target) throw notFound();
        await activeAccount(deps, target.tenantId, target.accountId);
        res.json({
          token: await deps.identity!.switchAccount(bearer(req), input.grantId),
        });
      }),
    );
  }
  router.get(
    "/portal/snapshot",
    safe(async (_req, res) => {
      const a = res.locals.portal as PortalAccess;
      res.json(await snapshot(deps, a.tenantId, a));
    }),
  );
  router.post(
    "/portal/logout",
    safe(async (req, res) => {
      await deps.store.logout(bearer(req));
      res.json({ ok: true });
    }),
  );
  router.post(
    "/portal/requests",
    safe(async (req, res) => {
      const a = res.locals.portal as PortalAccess;
      const input = parseAms(PortalRequestInput, req.body);
      if (input.policyId) {
        const policy = await deps.repository.get(
          a.tenantId,
          "policies",
          input.policyId,
        );
        if (
          !policy ||
          policy.archivedAt ||
          policy.data.status === "draft" ||
          policy.data.accountId !== a.accountId ||
          (await hiddenPolicies(deps, a.tenantId, [policy])).size
        )
          throw notFound();
      }
      const now = new Date().toISOString();
      res.json(
        clientPortalRequest(
          await deps.store.create(a.tenantId, a.id, {
            ...input,
            accountId: a.accountId,
            clientName: a.name,
            status: "open",
            ownerId: null,
            version: 1,
            createdAt: now,
            updatedAt: now,
            messages: [
              {
                id: input.id,
                author: a.name,
                audience: "client",
                body: input.body,
                at: now,
              },
            ],
          }),
        ),
      );
    }),
  );
  router.post(
    "/portal/requests/:id/reply",
    safe(async (req, res) => {
      const a = res.locals.portal as PortalAccess;
      const { attachments, ...reply } = parseAms(PortalReplyInput, req.body);
      // A client's files arrive as uploads, which are checked before they are filed.
      if (attachments.length)
        throw new AmsError(
          422,
          "attachment_unavailable",
          "Send the file to this conversation as an upload.",
        );
      res.json(
        clientPortalRequest(
          await deps.store.update(
            a.tenantId,
            a.id,
            a.accountId,
            parseAms(AmsId, req.params.id),
            reply,
            a.name,
          ),
        ),
      );
    }),
  );
  router.get(
    "/portal/export",
    safe(async (_req, res) => {
      const a = res.locals.portal as PortalAccess;
      const data = await snapshot(deps, a.tenantId, a);
      await deps.store.recordAccess(
        a.tenantId,
        a.id,
        "account_export",
        a.accountId,
      );
      res
        .set(
          "Content-Disposition",
          'attachment; filename="client-portal-export.json"',
        )
        .json({
          format: "openams-client-portal-v1",
          exportedAt: new Date().toISOString(),
          agencyName: data.portal?.brand.name || data.agencyName,
          accounts: data.accounts,
          policies: data.policies,
          documents: data.documents,
          requests: data.requests,
        });
    }),
  );
  router.get(
    "/portal/documents/:id/content",
    safe(async (req, res) => {
      const a = res.locals.portal as PortalAccess;
      await download(
        deps,
        res,
        a.tenantId,
        a.accountId,
        parseAms(AmsId, req.params.id),
        a.id,
        req.query.as,
      );
    }),
  );
  const uploadEnabled = (_req: Request, _res: Response, next: NextFunction) => {
    if (deps.hosted && !deps.uploads)
      return next(
        new AmsError(
          403,
          "portal_uploads_off",
          "Ask your agency how to send a file securely.",
        ),
      );
    next();
  };
  // The web proxy checks authorization before buffering a potentially large body.
  router.post("/portal/upload-check", uploadEnabled, (_req, res) => {
    res.json({ ok: true });
  });
  router.post(
    "/portal/documents",
    uploadEnabled,
    boundedPortalUpload(async (req, res) => {
      const a = res.locals.portal as PortalAccess;
      const commandId = parseAms(z.uuid(), req.query.id);
      // Sent from a conversation: the file joins it instead of standing alone.
      const requestId =
        req.query.request === undefined
          ? null
          : parseAms(z.uuid(), req.query.request);
      const bytes = requestFile(req, "Choose a file to upload.", 415, "invalid_file");
      let name = "";
      try {
        name = decodeURIComponent(req.header("x-file-name") ?? "");
      } catch {
        throw new AmsError(400, "invalid_name", "Invalid file name.");
      }
      const file = (id: string, name: string): PortalClientFile => ({
        messageId: commandId,
        id,
        name,
        bytes: Buffer.byteLength(bytes),
        accountId: a.accountId,
      });
      if (requestId) {
        // Refuse before anything is stored: the conversation must be this client's
        // account's, with room for one more message.
        const conversation = (
          await deps.store.list<PortalRequest>(a.tenantId, "requests", {
            accountId: a.accountId,
          })
        ).find((request) => request.id === requestId);
        if (!conversation) throw notFound();
        addClientFile(
          structuredClone(conversation),
          file(commandId, verifiedFile(name, bytes).name),
          a.name,
          new Date().toISOString(),
          randomUUID(),
        );
      }
      if (deps.uploads) {
        const upload = await deps.uploads.upload(
          a,
          commandId,
          name,
          bytes,
          requestId ?? undefined,
        );
        res.status(202).json({ upload });
        return;
      }
      const meta = verifiedFile(name, bytes);
      const key = `ams-documents/${a.tenantId}/portal_${a.id}_${commandId}/${meta.sha256}`;
      await deps.files.put(key, bytes, meta.mediaType);
      const actor: AmsActor = {
        tenantId: a.tenantId,
        userId: `portal_${a.id}`,
        name: a.name,
        role: "member",
      };
      const result = await new AmsService({
        repository: deps.repository,
        members: deps.members,
      }).createDocument(actor, {
        id: commandId,
        action: "create",
        kind: "documents",
        reason: "Client portal upload",
        data: {
          accountId: a.accountId,
          policyId: null,
          ...meta,
          bytes: Buffer.byteLength(bytes),
          storageKey: key,
          ...clientUploadFiling(Boolean(requestId)),
          supersedesId: null,
        },
      });
      const document = result.records.find((r) => r.kind === "documents")!;
      await deps.store.share(a.tenantId, a.id, document.id, true, a.accountId);
      if (requestId)
        await deps.store.sendFile(
          a.tenantId,
          a.id,
          a.accountId,
          requestId,
          file(document.id, meta.name),
          a.name,
        );
      res.json({ id: document.id });
    }),
  );
  mountClientSelfService(router, deps);
  return router;
}

export function mountPortalTeamRoutes(
  router: Router,
  deps: PortalDependencies,
  actor: (req: Request) => AmsActor,
) {
  const handle = (
    fn: (req: Request, res: Response, a: AmsActor) => Promise<void>,
  ) =>
    safe(async (req, res) => {
      const a = actor(req);
      teamPermission(a);
      if (deps.hosted && !deps.hosted.enabled(a.tenantId)) throw notFound();
      await fn(req, res, a);
    });
  router.get(
    "/ams/portal/sections/:section",
    handle(async (req, res, a) => {
      res.json(
        await staffPage(
          deps,
          a,
          req.params.section,
          req.query,
          deps.hosted ? await portalInfo(deps, a.tenantId) : undefined,
        ),
      );
    }),
  );
  router.get(
    "/ams/portal/snapshot",
    handle(async (_req, res, a) => {
      res.json(await snapshot(deps, a.tenantId, undefined, a));
    }),
  );
  if (deps.hosted) {
    // An agency can choose recipients before publishing or enabling mail.
    router.post(
      "/ams/portal/notifications",
      handle(async (req, res, a) => {
        if (a.role !== "admin")
          throw new AmsError(
            403,
            "permission_denied",
            "An agency administrator chooses notification recipients.",
          );
        const tenant = a.tenantId;
        if ((await deps.hosted!.access(tenant)) !== "active")
          throw new AmsError(
            403,
            "portal_read_only",
            "This agency is read-only.",
          );
        const settings = parseAms(PortalNotificationSettings, req.body);
        if (settings.unassignedMemberIds) {
          const eligible = new Set(
            (await deps.members(tenant))
              .filter(portalServiceMember)
              .map((m) => m.id),
          );
          if (settings.unassignedMemberIds.some((id) => !eligible.has(id)))
            throw new AmsError(
              422,
              "invalid_recipient",
              "The team has changed. Refresh and choose active team members.",
            );
        }
        res.json(
          await deps.hosted!.sites.saveNotifications(tenant, a.userId, settings),
        );
      }),
    );
    router.get(
      "/ams/portal/brand",
      handle(async (_req, res, a) => {
        res.json({ brand: await deps.hosted!.sites.get(a.tenantId) });
      }),
    );
    router.post(
      "/ams/portal/brand",
      handle(async (req, res, a) => {
        if (a.role !== "admin")
          throw new AmsError(
            403,
            "permission_denied",
            "An agency administrator manages portal branding.",
          );
        res.json(
          await deps.hosted!.sites.save(
            a.tenantId,
            a.userId,
            parseAms(PortalBrandUpdate, req.body),
          ),
        );
      }),
    );
  }
  if (deps.mail) {
    router.get(
      "/ams/portal/deliveries",
      handle(async (req, res, a) => {
        if (!Object.keys(req.query).length) {
          res.json({
            deliveries: await deps.mail!.deliveries.list(a.tenantId),
          });
          return;
        }
        const { section, cursor } = parseAms(
          z
            .object({
              section: z.enum(["deliveries", "events"]),
              cursor: z.string().max(220).optional(),
            })
            .strict(),
          req.query,
        );
        const page = await deps.mail!.deliveries.deliveryPage(
          a.tenantId,
          section,
          cursor,
        );
        const ids = [...new Set(page.deliveries.map((row) => row.accountId))];
        const names = new Map(
          await Promise.all(
            ids.map(async (id) => {
              const account = await deps.repository.get(
                a.tenantId,
                "accounts",
                id,
              );
              return [id, account?.data.name ?? "Unavailable account"] as const;
            }),
          ),
        );
        res.json({
          ...page,
          deliveries: page.deliveries.map((row) => ({
            ...row,
            accountName: names.get(row.accountId),
          })),
        });
      }),
    );
    router.post(
      "/ams/portal/deliveries/:id/retry",
      handle(async (req, res, a) => {
        if (!["admin", "manager"].includes(a.role))
          throw new AmsError(
            403,
            "permission_denied",
            "An administrator or manager reviews delivery retries.",
          );
        const input = parseAms(
          z.object({ acknowledgeDuplicate: z.boolean() }).strict(),
          req.body,
        );
        await deps.mail!.deliveries.retry(
          a.tenantId,
          a.userId,
          parseAms(AmsId, req.params.id),
          input.acknowledgeDuplicate,
        );
        res.json({ ok: true });
      }),
    );
    router.post(
      "/ams/portal/deliveries/:id/report",
      handle(async (req, res, a) => {
        if (!["admin", "manager"].includes(a.role))
          throw new AmsError(
            403,
            "permission_denied",
            "An administrator or manager reviews delivery outcomes.",
          );
        const input = parseAms(
          z
            .object({
              outcome: z.enum(["delivered", "bounced", "complained"]),
              reference: z.string().trim().min(1).max(200),
            })
            .strict(),
          req.body,
        );
        await deps.mail!.deliveries.report(
          a.tenantId,
          a.userId,
          parseAms(AmsId, req.params.id),
          input,
        );
        res.json({ ok: true });
      }),
    );
    router.post(
      "/ams/portal/deliveries/:id/resume",
      handle(async (req, res, a) => {
        if (!["admin", "manager"].includes(a.role))
          throw new AmsError(
            403,
            "permission_denied",
            "An administrator or manager reviews blocked mail.",
          );
        parseAms(z.object({ reviewed: z.literal(true) }).strict(), req.body);
        await deps.mail!.deliveries.resume(
          a.tenantId,
          a.userId,
          parseAms(AmsId, req.params.id),
        );
        res.json({ ok: true });
      }),
    );
  }
  router.post(
    "/ams/portal/invitations",
    handle(async (req, res, a) => {
      if (!["admin", "manager"].includes(a.role))
        throw new AmsError(
          403,
          "permission_denied",
          "An agency administrator or manager invites clients.",
        );
      const input = parseAms(PortalInviteInput, req.body);
      await activeAccount(deps, a.tenantId, input.accountId);
      const portal = deps.hosted ? await portalInfo(deps, a.tenantId) : null;
      if (deps.hosted && !portal?.brand.published)
        throw new AmsError(
          422,
          "portal_unpublished",
          "Publish your portal branding before inviting clients.",
        );
      const invitation = await deps.store.invite(a.tenantId, a.userId, input);
      res.json({
        ...invitation,
        delivery: deps.mail ? "queued" : "manual",
        ...(portal ? { url: `${portal.url}#invite=${invitation.token}` } : {}),
      });
    }),
  );
  router.post(
    "/ams/portal/invitations/:id/revoke",
    handle(async (req, res, a) => {
      if (!["admin", "manager"].includes(a.role))
        throw new AmsError(
          403,
          "permission_denied",
          "An agency administrator or manager revokes client access.",
        );
      await deps.store.revoke(
        a.tenantId,
        a.userId,
        parseAms(AmsId, req.params.id),
      );
      res.json({ ok: true });
    }),
  );
  /** Files a staff message sends along: documents already filed in this agency. */
  const messageFiles = async (tenant: string, ids: string[]) => {
    const found = [];
    for (const id of new Set(ids)) {
      const doc = await deps.repository.get(tenant, "documents", id);
      if (!doc || doc.archivedAt)
        throw new AmsError(
          422,
          "attachment_unavailable",
          "That file is no longer available. Attach it again.",
        );
      found.push({
        id,
        name: doc.data.name,
        bytes: doc.data.bytes,
        accountId: doc.data.accountId,
      });
    }
    return found;
  };
  router.post(
    "/ams/portal/requests/:id/notes",
    handle(async (req, res, a) => {
      const input = parseAms(PortalReplyInput, req.body);
      // A file on an internal note stays with the team; it is not shared.
      res.json(
        await deps.store.update(
          a.tenantId,
          a.userId,
          null,
          parseAms(AmsId, req.params.id),
          {
            ...input,
            attachments: await messageFiles(a.tenantId, input.attachments),
            internal: true,
          },
          a.name,
        ),
      );
    }),
  );
  router.post(
    "/ams/portal/requests/:id/update",
    handle(async (req, res, a) => {
      const input = parseAms(PortalUpdateInput, req.body);
      if (
        input.ownerId &&
        !(await deps.members(a.tenantId)).some(
          (m) => m.id === input.ownerId && portalServiceMember(m),
        )
      )
        throw new AmsError(
          422,
          "invalid_owner",
          "Choose an active service teammate.",
        );
      const attachments = await messageFiles(a.tenantId, input.attachments);
      const updated = await deps.store.update(
        a.tenantId,
        a.userId,
        null,
        parseAms(AmsId, req.params.id),
        { ...input, attachments },
        a.name,
      );
      res.json(updated);
    }),
  );
  router.post(
    "/ams/portal/documents/:id/share",
    handle(async (req, res, a) => {
      const input = parseAms(
        z.object({ shared: z.boolean() }).strict(),
        req.body,
      );
      const id = parseAms(AmsId, req.params.id);
      const doc = await deps.repository.get(a.tenantId, "documents", id);
      if (!doc || doc.archivedAt) throw notFound();
      await activeAccount(deps, a.tenantId, doc.data.accountId);
      await deps.store.share(
        a.tenantId,
        a.userId,
        id,
        input.shared,
        doc.data.accountId,
      );
      res.json({ ok: true });
    }),
  );
  mountTeamSelfService(router, deps, handle);
}
