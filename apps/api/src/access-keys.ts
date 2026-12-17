// Access keys let a program the agency chooses (an AI assistant, a script) work in the
// agency's records without a browser session (docs/access-keys.md).
//
// A key is created by an administrator or manager and acts as that person: every request
// looks the person up again, so the key has their current role and stops working when
// they leave the agency or lose that role. A `read` key cannot change anything. The key
// is shown once; the server keeps only its SHA-256. Keys are accepted on the MCP
// endpoint only (mcp.ts), never on the session routes under /ams, so a key cannot
// create or revoke keys.
import { randomBytes, randomUUID } from "node:crypto";
import type { Request, RequestHandler, Response, Router } from "express";
import { z } from "zod";
import type { AmsActor, AmsAudit } from "@openams/contracts";
import { fileHash } from "./files.js";
import { AmsError } from "./repository.js";
import { parseAms } from "./service.js";
import type { AmsRouterDependencies } from "./routes.js";
import {
  MAX_ACCESS_KEYS,
  type AccessKey,
  type AccessKeyScope,
} from "./access-key-store.js";

/** The key a request was made with, for handlers behind `accessKeyAuthorizer`. */
export interface AccessKeyUse {
  id: string;
  name: string;
  scope: AccessKeyScope;
}
const DAY = 24 * 60 * 60 * 1000;
/** How stale "last used" may be before a request refreshes it. */
const USED_EVERY_MS = 5 * 60 * 1000;
const manager = (role: string) => role === "admin" || role === "manager";
const keyHash = (key: string) => fileHash(Buffer.from(key));
const shown = ({ hash: _hash, ...key }: AccessKey) => key;

/** Administrators and managers manage keys; demo workspaces have none. */
export function canManageKeys(deps: AmsRouterDependencies, actor: AmsActor) {
  return Boolean(
    deps.accessKeys && manager(actor.role) && !deps.demo?.info(actor.tenantId),
  );
}
/** Key events without a record of their own, shown to those who can manage keys. */
export const isAccessKeyEvent = (event: Pick<AmsAudit, "action">) =>
  event.action.startsWith("accessKey.");

const NewKey = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[^\p{Cc}"]*$/u, "Use plain text without quotation marks."),
    scope: z.enum(["read", "write"]),
    expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365)]),
  })
  .strict();

export function mountAccessKeys(
  router: Router,
  deps: AmsRouterDependencies,
  handle: (
    action: (req: Request, res: Response, actor: AmsActor) => Promise<void>,
  ) => RequestHandler,
) {
  if (!deps.accessKeys) return;
  const { store } = deps.accessKeys;
  const base = "/ams/access-keys";
  const allowed = (actor: AmsActor) => {
    if (!canManageKeys(deps, actor))
      throw new AmsError(
        403,
        "manager_required",
        "An agency administrator or manager manages access keys, outside the demo.",
      );
  };
  /** Who created or revoked which key, in the agency's own history. Never the key. */
  const record = (
    actor: AmsActor,
    action: "accessKey.create" | "accessKey.revoke",
    key: AccessKey,
  ) =>
    deps.repository().transact(actor.tenantId, async (tx) => {
      const id = randomUUID();
      tx.audit({
        id,
        sequence: await tx.nextSequence(),
        commandId: id,
        action,
        actorId: actor.userId,
        actorName: actor.name,
        at: new Date().toISOString(),
        accountId: null,
        records: [],
        reason: "",
        details: {
          keyId: key.id,
          name: key.name,
          scope: key.scope,
          expiresAt: key.expiresAt,
        },
      });
    });
  router.get(
    base,
    handle(async (_req, res, actor) => {
      allowed(actor);
      res.json({
        keys: (await store.list(actor.tenantId)).map(shown),
        max: MAX_ACCESS_KEYS,
      });
    }),
  );
  router.post(
    base,
    handle(async (req, res, actor) => {
      allowed(actor);
      const input = parseAms(NewKey, req.body);
      const secret = "oaak_" + randomBytes(32).toString("hex");
      const now = Date.now();
      const key: AccessKey = {
        id: randomBytes(12).toString("hex"),
        hash: keyHash(secret),
        name: input.name,
        scope: input.scope,
        issuedBy: actor.userId,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + input.expiresInDays * DAY).toISOString(),
        lastUsedAt: null,
        hint: secret.slice(-4),
      };
      await store.issue(actor.tenantId, key);
      try {
        await record(actor, "accessKey.create", key);
      } catch (error) {
        // A key that is not in the agency's history must not exist.
        await store.revoke(actor.tenantId, key.id);
        throw error;
      }
      res.status(201).json({ secret, key: shown(key) });
    }),
  );
  router.post(
    base + "/:id/revoke",
    handle(async (req, res, actor) => {
      allowed(actor);
      const id = parseAms(z.string().regex(/^[a-f0-9]{24}$/), req.params.id);
      const key = await store.revoke(actor.tenantId, id);
      if (!key) throw new AmsError(404, "not_found", "Access key not found.");
      await record(actor, "accessKey.revoke", key);
      res.json({ revoked: true });
    }),
  );
}

/**
 * Resolves `Authorization: Bearer oaak_…` to the agency and the person the key acts as.
 * Nothing else in the request (a session, a workspace header, a body field) takes part
 * in choosing the agency.
 */
export function accessKeyAuthorizer(deps: AmsRouterDependencies): RequestHandler {
  const { store, issuer } = deps.accessKeys!;
  return async (req, res, next) => {
    try {
      res.set("Cache-Control", "private, no-store");
      const secret = /^Bearer (oaak_[a-f0-9]{64})$/.exec(
        req.get("authorization") ?? "",
      )?.[1];
      const entry = secret ? await store.resolve(keyHash(secret)) : null;
      // One answer for a missing, unknown, expired or switched-off key.
      if (
        !entry ||
        !(Date.parse(entry.key.expiresAt) > Date.now()) ||
        deps.demo?.info(entry.tenant) ||
        !(await deps.enabled(entry.tenant))
      ) {
        res.set("WWW-Authenticate", 'Bearer realm="OpenAMS"').status(401).json({
          error: "invalid_key",
          message:
            "Send a current OpenAMS access key as a bearer token. Keys are created in Settings.",
        });
        return;
      }
      const { tenant, key } = entry;
      const member = issuer
        ? await issuer(tenant, key.issuedBy)
        : (await deps.members(tenant)).find((m) => m.id === key.issuedBy);
      if (!member?.active || !manager(member.role)) {
        res.status(403).json({
          error: "inactive_key",
          message:
            "The person who created this key is no longer an active administrator or manager of the agency.",
        });
        return;
      }
      res.locals.amsActor = {
        tenantId: tenant,
        userId: member.id,
        // Recorded with every change, so the agency's history says a key made it.
        name: `${member.name} via access key "${key.name}"`,
        role: member.role,
      } satisfies AmsActor;
      res.locals.amsAccessKey = {
        id: key.id,
        name: key.name,
        scope: key.scope,
      } satisfies AccessKeyUse;
      if (
        !key.lastUsedAt ||
        Date.now() - Date.parse(key.lastUsedAt) > USED_EVERY_MS
      )
        // Bookkeeping only: a failure here must not fail the request.
        void store
          .used(tenant, key.id, new Date().toISOString())
          .catch(() => {});
      next();
    } catch (error) {
      next(error);
    }
  };
}
