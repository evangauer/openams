import express, {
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
  amsCalendarDate,
  amsPolicyStatusAt,
  type AmsActor,
  type AmsKind,
  type AmsRecord,
  type PortalRequest,
  type PortalGrant,
  type PortalSnapshot,
} from "@openams/contracts";
import { AmsError, type AmsRepository } from "./repository.js";
import { AmsService, parseAms } from "./service.js";
import { fileHash, verifiedFile, type AmsFiles } from "./files.js";
import type { PortalStore, PortalAccess } from "./portal-store.js";
import type { AmsRouterDependencies } from "./routes.js";
import { requestLimitOptions } from "./firebase/rate-limit.js";

export type PortalDependencies = {
  store: PortalStore;
  repository: AmsRepository;
  files: AmsFiles;
  members: AmsRouterDependencies["members"];
  workspaceName: AmsRouterDependencies["workspaceName"];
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
  ] = await Promise.all([
    accountId
      ? activeAccount(deps, tenant, accountId).then((x) => [x])
      : records(deps.repository, tenant, "accounts"),
    records(deps.repository, tenant, "policies", accountId),
    records(deps.repository, tenant, "documents", accountId),
    deps.store.list<PortalRequest>(tenant, "requests"),
    deps.store.list<{ id: string }>(tenant, "shares"),
    deps.members(tenant),
    deps.repository.get(tenant, "workspace", "agency"),
    actor
      ? deps.store.list<PortalGrant>(tenant, "grants")
      : Promise.resolve([]),
  ]);
  const shared = new Set(shares.map((x) => x.id));
  const visibleAccounts = accounts.filter(
    (x) => !x.data.consolidation && x.data.status !== "archived",
  );
  const ids = new Set(visibleAccounts.map((x) => x.id));
  return {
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
    policies: policies
      .filter((x) => ids.has(x.data.accountId) && x.data.status !== "draft")
      .map(({ id, data: d }) => ({
        id,
        accountId: d.accountId,
        line: d.line,
        number: d.number,
        carrier: d.carrier,
        effectiveDate: d.effectiveDate,
        expirationDate: d.expirationDate,
        status: amsPolicyStatusAt(
          d,
          amsCalendarDate(new Date(), setup?.data.timeZone || "UTC"),
        ),
        premiumCents: d.premiumCents,
        billing: d.billing,
        coverages: d.coverages.map((c) => ({
          name: c.name,
          limit: c.limit,
          deductible: c.deductible,
        })),
      })),
    documents: documents
      .filter((d) => ids.has(d.data.accountId) && (actor || shared.has(d.id)))
      .map(({ id, data: d, createdAt }) => ({
        id,
        accountId: d.accountId,
        name: d.name,
        category: d.category,
        bytes: d.bytes,
        createdAt,
        shared: shared.has(id),
      })),
    requests: requests
      .filter((r) => ids.has(r.accountId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    members: members
      .filter(
        (m) => m.active && ["admin", "manager", "member"].includes(m.role),
      )
      .map((m) => ({ id: m.id, name: m.name, role: m.role })),
    grants,
  };
}
async function download(
  deps: PortalDependencies,
  res: Response,
  tenant: string,
  accountId: string,
  id: string,
) {
  const document = await deps.repository.get(tenant, "documents", id);
  const shares = await deps.store.list<{ id: string }>(tenant, "shares");
  if (
    !document ||
    document.archivedAt ||
    document.data.accountId !== accountId ||
    !shares.some((x) => x.id === id)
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
  res
    .set({
      "Content-Type": document.data.mediaType,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(document.data.name).replace(/'/g, "%27")}`,
      "X-Content-Type-Options": "nosniff",
    })
    .send(bytes);
}
export function createPortalRouter(
  deps: PortalDependencies,
  demo?: {
    token: string;
    account: () => { tenantId: string; accountId: string } | null;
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
  router.post(
    "/portal/session",
    safe(async (req, res) => {
      const input = parseAms(
        z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
        req.body,
      );
      const token = await deps.store.exchange(input.token);
      res.json({ token });
    }),
  );
  if (demo)
    router.post(
      "/portal/demo",
      safe(async (req, res) => {
        const hash = (s: string) => createHash("sha256").update(s).digest();
        if (!timingSafeEqual(hash(bearer(req)), hash(demo.token)))
          throw notFound();
        const account = demo.account();
        if (!account) throw notFound();
        const invite = await deps.store.invite(account.tenantId, "local_demo", {
          accountId: account.accountId,
          name: "Jamie Morgan",
          email: "jamie@example.test",
        });
        res.json({ token: await deps.store.exchange(invite.token) });
      }),
    );
  router.use("/portal", (req, res, next) => {
    void (async () => {
      const access = await deps.store.authenticate(bearer(req));
      await activeAccount(deps, access.tenantId, access.accountId);
      res.locals.portal = access;
      next();
    })().catch(next);
  });
  return finishPortalRouter(router, deps);
}
function finishPortalRouter(router: Router, deps: PortalDependencies) {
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
          policy.data.accountId !== a.accountId
        )
          throw notFound();
      }
      const now = new Date().toISOString();
      res.json(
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
      );
    }),
  );
  router.post(
    "/portal/requests/:id/reply",
    safe(async (req, res) => {
      const a = res.locals.portal as PortalAccess;
      res.json(
        await deps.store.update(
          a.tenantId,
          a.id,
          a.accountId,
          parseAms(AmsId, req.params.id),
          parseAms(PortalReplyInput, req.body),
          a.name,
        ),
      );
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
      );
    }),
  );
  router.post(
    "/portal/documents",
    express.raw({ type: "application/octet-stream", limit: "20mb" }),
    safe(async (req, res) => {
      const a = res.locals.portal as PortalAccess;
      const commandId = parseAms(z.uuid(), req.query.id);
      if (!Buffer.isBuffer(req.body))
        throw new AmsError(415, "invalid_file", "Choose a file to upload.");
      let name = "";
      try {
        name = decodeURIComponent(req.header("x-file-name") ?? "");
      } catch {
        throw new AmsError(400, "invalid_name", "Invalid file name.");
      }
      const meta = verifiedFile(name, req.body);
      const key = `ams-documents/${a.tenantId}/portal_${a.id}_${commandId}/${meta.sha256}`;
      await deps.files.put(key, req.body, meta.mediaType);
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
          bytes: req.body.length,
          storageKey: key,
          category: "other",
          supersedesId: null,
          description: "Uploaded by a client through the portal.",
        },
      });
      const document = result.records.find((r) => r.kind === "documents")!;
      await deps.store.share(a.tenantId, a.id, document.id, true);
      res.json({ id: document.id });
    }),
  );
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
      await fn(req, res, a);
    });
  router.get(
    "/ams/portal/snapshot",
    handle(async (_req, res, a) => {
      res.json(await snapshot(deps, a.tenantId, undefined, a));
    }),
  );
  router.post(
    "/ams/portal/invitations",
    handle(async (req, res, a) => {
      const input = parseAms(PortalInviteInput, req.body);
      await activeAccount(deps, a.tenantId, input.accountId);
      res.json(await deps.store.invite(a.tenantId, a.userId, input));
    }),
  );
  router.post(
    "/ams/portal/invitations/:id/revoke",
    handle(async (req, res, a) => {
      await deps.store.revoke(
        a.tenantId,
        a.userId,
        parseAms(AmsId, req.params.id),
      );
      res.json({ ok: true });
    }),
  );
  router.post(
    "/ams/portal/requests/:id/update",
    handle(async (req, res, a) => {
      const input = parseAms(PortalUpdateInput, req.body);
      if (
        input.ownerId &&
        !(await deps.members(a.tenantId)).some(
          (m) =>
            m.id === input.ownerId &&
            m.active &&
            ["admin", "manager", "member"].includes(m.role),
        )
      )
        throw new AmsError(
          422,
          "invalid_owner",
          "Choose an active service teammate.",
        );
      res.json(
        await deps.store.update(
          a.tenantId,
          a.userId,
          null,
          parseAms(AmsId, req.params.id),
          input,
          a.name,
        ),
      );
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
      await deps.store.share(a.tenantId, a.userId, id, input.shared);
      res.json({ ok: true });
    }),
  );
}
