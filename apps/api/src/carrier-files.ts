import { parseAms } from "./service.js";
import { previewAl3, previewInput, readTransactions } from "./al3-preview.js";
import { Al3Error } from "@openams/contracts/al3-preview";
import { z } from "zod";
import { deliveryCursor, type FeedGrant } from "./carrier-deliveries.js";
import { randomBytes, randomUUID } from "node:crypto";
import express, {
  type Router,
  type Request,
  type Response,
  type RequestHandler,
} from "express";
import { rateLimit } from "express-rate-limit";
import { requestLimitOptions } from "./firebase/rate-limit.js";
import {
  al3Layout,
  changeFiles,
  parseChanges,
  readChanges,
  type AmsActor,
  type AmsMember,
  type CarrierDelivery,
  type CarrierKeyPause,
  type AmsDownloadReviewInput,
  type ChangeFact,
} from "@openams/contracts";
import { fileHash } from "./files.js";
import { AmsError, digest } from "./repository.js";
import type { AmsRouterDependencies } from "./routes.js";
import {
  cursorFor,
  type ArrivalReading,
  type CarrierStore,
} from "./carrier-store.js";

const manager = (role: string) => role === "admin" || role === "manager";
export function canManageFiles(deps: AmsRouterDependencies, actor: AmsActor) {
  return Boolean(
    deps.carrierFiles &&
    manager(actor.role) &&
    !deps.demo?.info(actor.tenantId),
  );
}
/**
 * A key acts for the manager who issued it. Report why uploads with it would
 * be refused right now, so a stopped feed is visible before the next file.
 */
function keyChecker(deps: AmsRouterDependencies, tenant: string) {
  const issuer = deps.carrierFiles?.issuer;
  let team: Promise<AmsMember[]> | undefined;
  return async (grant: {
    issuedBy: string;
    expiresAt: string;
  }): Promise<CarrierKeyPause | null> => {
    const member = issuer
      ? await issuer(tenant, grant.issuedBy)
      : (await (team ??= deps.members(tenant))).find(
          (m) => m.id === grant.issuedBy,
        );
    if (!member?.active || !manager(member.role)) return "issuer";
    return Date.parse(grant.expiresAt) > Date.now() ? null : "expired";
  };
}
/** Folder and direct keys that are refusing files, for the manager's home alert. */
export async function pausedCarrierKeys(
  deps: AmsRouterDependencies,
  tenant: string,
) {
  const store = deps.carrierFiles?.store;
  if (!store) return 0;
  const [grant, feeds] = await Promise.all([
    store.grant(tenant),
    store.direct.feeds(tenant),
  ]);
  const pause = keyChecker(deps, tenant);
  const states = await Promise.all(
    [...(grant ? [grant] : []), ...feeds].map(pause),
  );
  return states.filter(Boolean).length;
}
/**
 * Change files among the latest 50 receipts that no one has checked against
 * the policies yet. The same window the Policy changes page lists.
 */
export async function waitingChangeFiles(
  deps: AmsRouterDependencies,
  tenant: string,
) {
  const store = deps.carrierFiles?.store;
  if (!store) return 0;
  const files = (await store.list(tenant, "~"))
    .slice(0, 50)
    .filter((file) => /\.changes\.csv$/i.test(file.name));
  const repository = deps.repository();
  const checks = await Promise.all(
    files.map((file) =>
      repository.get(tenant, "carrierchanges", "changes_" + digest(file.sha256)),
    ),
  );
  return checks.filter((check) => !check).length;
}
const keyHash = (key: string) => fileHash(Buffer.from(key));
const pathFor = (tenant: string, hash: string) =>
  `ams-documents/${tenant}/carrier-files/${hash}`;
const media = "application/octet-stream";
const feedId = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]{0,47}$/,
    "Use a short lowercase feed ID made of letters, digits and hyphens.",
  );
const deliveryId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, "Use a stable delivery ID.");
const cursor = z.string().regex(/^[0-9T:.Z-]{24}_[0-9a-f]{64}$/);

function directDelivery(
  req: Request,
  grant: FeedGrant,
  name: string,
  sha256: string,
  body: Buffer,
): CarrierDelivery {
  const id = parseAms(deliveryId, req.get("x-delivery-id"));
  const total = req.get("x-transaction-count");
  const al3 = /\.(al3|dat|[0-9]{3})$/i.test(name);
  if (total !== undefined && (!al3 || !/^[1-9][0-9]{0,6}$/.test(total)))
    throw new AmsError(
      400,
      "invalid_count",
      "Supply a positive transaction count only for AL3, DAT or numbered files.",
    );
  let observedCount = null;
  if (al3) {
    try {
      observedCount = readTransactions(body).length;
    } catch (error) {
      if (!(error instanceof Al3Error)) throw error;
    }
  }
  return {
    feed: grant.feed,
    pairing: grant.pairing,
    deliveryId: id,
    name,
    sha256,
    bytes: body.length,
    expectedCount: total ? Number(total) : null,
    observedCount,
    firstSeenAt: new Date().toISOString(),
    receivedAt: null,
    receivedBy: grant.issuedBy,
    originalName: name,
    reusedOriginal: false,
    conflictAt: null,
  };
}

/** Runs the ordinary change check for one stored change file. */
export type ArrivalCheck = (actor: AmsActor, sha256: string) => Promise<void>;
/**
 * Reads a download that has just arrived, when the agency has turned that on
 * for its layout. What reads cleanly is saved as change files and checked
 * against the policies, as the manager the upload acts for. A check saves a
 * review and routes any differences. No policy changes, and the receipt
 * stands whatever happens here.
 */
async function readArrival(
  deps: AmsRouterDependencies,
  store: CarrierStore,
  actor: AmsActor,
  file: { sha256: string; name: string },
  bytes: Buffer,
  check?: ArrivalCheck,
) {
  const tenant = actor.tenantId,
    by = actor.userId;
  try {
    if (!/\.(al3|dat|[0-9]{3})$/i.test(file.name)) return;
    const saved = await store.layout(tenant);
    if (!saved?.onArrival) return;
    // A resend of a file that was already read adds nothing.
    if ((await store.get(tenant, file.sha256))?.reading) return;
    const at = new Date().toISOString();
    let reading: ArrivalReading;
    try {
      const rows = readChanges(bytes, saved.layout, file.sha256);
      const files: string[] = [];
      let changes = 0;
      for (const part of changeFiles(file.sha256, rows)) {
        const body = Buffer.from(part.csv);
        const sha256 = fileHash(body);
        await deps.files.put(pathFor(tenant, sha256), body, media);
        await store.put(tenant, {
          sha256,
          name: part.name,
          bytes: body.length,
          source: "reader",
          origin: file.sha256,
          receivedAt: at,
          receivedBy: by,
          reviewedAt: null,
          reviewedBy: null,
        });
        files.push(sha256);
        changes += part.changes;
      }
      // Files run in order and stop at the first that cannot be checked, as
      // they do by hand. What is left stays listed as waiting for a manager.
      let checked = 0;
      if (check)
        try {
          for (const sha256 of files) {
            await check(actor, sha256);
            checked++;
          }
        } catch {}
      reading = {
        at,
        layout: saved.layout.name,
        changes,
        unread: rows.length - changes,
        files,
        checked,
      };
    } catch (error) {
      if (!(error instanceof Al3Error)) throw error;
      reading = {
        at,
        layout: saved.layout.name,
        changes: 0,
        unread: 0,
        files: [],
        problem: error.message,
      };
    }
    await store.annotate(tenant, file.sha256, reading);
  } catch {
    // The original is stored and receipted. A manager can still open it and
    // read it by hand, so a failed reading must not fail the delivery.
  }
}

async function verifiedOriginal(
  deps: AmsRouterDependencies,
  tenantId: string,
  id: unknown,
) {
  const file =
    typeof id === "string" && /^[0-9a-f]{64}$/.test(id)
      ? await deps.carrierFiles?.store.get(tenantId, id)
      : null;
  if (!file || file.sha256 !== id)
    throw new AmsError(404, "not_found", "Carrier file not found.");
  const bytes = await deps.files.get(pathFor(tenantId, file.sha256));
  if (bytes.length !== file.bytes || fileHash(bytes) !== file.sha256)
    throw new AmsError(
      409,
      "invalid_content",
      "Original file failed integrity verification.",
    );
  return { file, bytes };
}

export async function downloadNumber(
  deps: AmsRouterDependencies,
  actor: AmsActor,
  input: AmsDownloadReviewInput,
) {
  if (!canManageFiles(deps, actor))
    throw new AmsError(
      403,
      "permission_denied",
      "Download review requires a manager and an enabled carrier inbox.",
    );
  const { file, bytes } = await verifiedOriginal(
    deps,
    actor.tenantId,
    input.sha256,
  );
  if (!/\.(al3|dat|[0-9]{3})$/i.test(file.name))
    throw new AmsError(
      422,
      "unsupported_al3",
      "Choose a supported AL3 download.",
    );
  try {
    const row = readTransactions(bytes).find(
      (row) =>
        row.message === input.message && row.transaction === input.transaction,
    );
    if (!row?.number || row.issue)
      throw new AmsError(
        422,
        "invalid_transaction",
        "Select a transaction with one supported policy number.",
      );
    return row.number;
  } catch (error) {
    if (error instanceof Al3Error)
      throw new AmsError(error.status, error.code, error.message);
    throw error;
  }
}

export async function changeFile(
  deps: AmsRouterDependencies,
  actor: AmsActor,
  sha256: string,
) {
  if (!canManageFiles(deps, actor))
    throw new AmsError(
      403,
      "permission_denied",
      "A manager must review the carrier file.",
    );
  const { file, bytes } = await verifiedOriginal(deps, actor.tenantId, sha256);
  if (!/\.changes\.csv$/i.test(file.name) || bytes.length > 200_000)
    throw new AmsError(
      422,
      "invalid_changes",
      "Choose a .changes.csv file up to 200 KB.",
    );
  let facts: ChangeFact[];
  try {
    facts = parseChanges(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
  } catch (error) {
    throw new AmsError(
      422,
      "invalid_changes",
      error instanceof Error ? error.message : "Check the change file format.",
    );
  }
  const source = facts[0]?.source;
  if (source) {
    const original = await verifiedOriginal(
      deps,
      actor.tenantId,
      source.sha256,
    );
    if (!/\.(al3|dat|[0-9]{3})$/i.test(original.file.name))
      throw new AmsError(
        422,
        "invalid_source",
        "Select an AL3 original for the change file.",
      );
    try {
      const transactions = readTransactions(original.bytes);
      for (const row of facts) {
        const match = transactions.find(
          (e) =>
            e.message === row.source?.message &&
            e.transaction === row.source?.transaction,
        );
        if (!match?.number || match.issue || row.number !== match.number)
          throw new AmsError(
            422,
            "invalid_source",
            "The original transaction and policy number must match each paired change.",
          );
      }
    } catch (error) {
      if (error instanceof Al3Error)
        throw new AmsError(error.status, error.code, error.message);
      throw error;
    }
  }
  return { name: file.name, sha256, facts };
}

export function mountCarrierFiles(
  router: Router,
  deps: AmsRouterDependencies,
  handle: (
    action: (req: Request, res: Response, actor: AmsActor) => Promise<void>,
  ) => RequestHandler,
  check?: ArrivalCheck,
) {
  if (!deps.carrierFiles) return;
  const { store, guard, issuer } = deps.carrierFiles;
  const base = "/ams/carrier-files";
  const issuedBy = async (tenant: string, id: string) =>
    issuer
      ? issuer(tenant, id)
      : (await deps.members(tenant)).find((m) => m.id === id);
  router.use(base, (req, res, next) => {
    if (!canManageFiles(deps, deps.actor(req))) {
      res.status(403).json({
        message: "Carrier files require a manager in a non-demo workspace.",
      });
      return;
    }
    next();
  });
  router.get(
    base,
    handle(async (req, res, { tenantId }) => {
      const before = req.query.before ?? "~";
      if (
        typeof before !== "string" ||
        (before !== "~" && !/^[0-9T:.Z-]{24}_[0-9a-f]{64}$/.test(before))
      )
        throw new AmsError(400, "invalid_cursor", "Invalid page.");
      const [grant, files, feeds] = await Promise.all([
        store.grant(tenantId),
        store.list(tenantId, before),
        store.direct.feeds(tenantId),
      ]);
      const pause = keyChecker(deps, tenantId);
      // A non-secret identifier lets the setup command reject another
      // workspace's config before sending anything, even on the same origin.
      let connector = null;
      if (grant) {
        const pairing = fileHash(Buffer.from("pairing-v1:" + grant.hash)).slice(
          0,
          24,
        );
        const bytes = Buffer.from(
          "OpenAMS fictional delivery " + pairing + "\n",
        );
        const test = await store.get(tenantId, fileHash(bytes));
        connector = {
          expiresAt: grant.expiresAt,
          issuedBy: grant.issuedBy,
          paused: await pause(grant),
          pairing,
          testReceipt:
            test?.source === "connector" &&
            test.name === "openams-test-" + pairing + ".dat" &&
            test.bytes === bytes.length
              ? {
                  receivedAt: test.receivedAt,
                  checksum: test.sha256.slice(0, 12),
                }
              : null,
        };
      }
      res.json({
        connector,
        directPaused: (await Promise.all(feeds.map(pause))).filter(Boolean)
          .length,
        files: files.slice(0, 50),
        next: files.length > 50 ? cursorFor(files[49]!) : null,
      });
    }),
  );
  router.post(
    base + "/key",
    handle(async (_req, res, actor) => {
      const key = "oacf_" + randomBytes(32).toString("hex");
      const expiresAt = new Date(Date.now() + 90 * 86400000).toISOString();
      await store.issue(actor.tenantId, {
        hash: keyHash(key),
        expiresAt,
        issuedBy: actor.userId,
      });
      res.status(201).json({ key, expiresAt });
    }),
  );
  router.post(
    base + "/revoke",
    handle(async (_req, res, { tenantId }) => {
      await store.revoke(tenantId);
      res.json({ revoked: true });
    }),
  );
  router.get(
    base + "/direct",
    handle(async (req, res, { tenantId }) => {
      const query = parseAms(
        z
          .object({
            before: cursor.optional(),
            feed: feedId.optional(),
            deliveryId: deliveryId.optional(),
          })
          .strict(),
        req.query,
      );
      if (
        Boolean(query.feed) !== Boolean(query.deliveryId) ||
        (query.before && query.feed)
      )
        throw new AmsError(
          400,
          "invalid_search",
          "Look up a delivery using its feed and delivery ID.",
        );
      const [grants, deliveries] = await Promise.all([
        store.direct.feeds(tenantId),
        query.feed && query.deliveryId
          ? store.direct
              .find(tenantId, query.feed, query.deliveryId)
              .then((r) => (r ? [r] : []))
          : store.direct.list(tenantId, query.before ?? "~"),
      ]);
      // The newest receipts say where each sender left off.
      const latest =
        grants.length && (query.before || query.feed)
          ? await store.direct.list(tenantId, "~")
          : deliveries;
      const pause = keyChecker(deps, tenantId);
      res.json({
        feeds: (
          await Promise.all(
            grants.map(async ({ feed, pairing, issuedBy, expiresAt }) => {
              const last = latest.find((r) => r.feed === feed && r.receivedAt);
              return {
                feed,
                pairing,
                issuedBy,
                expiresAt,
                paused: await pause({ issuedBy, expiresAt }),
                lastDelivery: last?.receivedAt
                  ? { deliveryId: last.deliveryId, receivedAt: last.receivedAt }
                  : null,
              };
            }),
          )
        ).sort((a, b) => a.feed.localeCompare(b.feed)),
        deliveries: deliveries.slice(0, 50),
        next: deliveries.length > 50 ? deliveryCursor(deliveries[49]) : null,
      });
    }),
  );
  router.post(
    base + "/direct/check",
    handle(async (req, res, { tenantId }) => {
      const queries = parseAms(
        z
          .array(z.object({ feed: feedId, deliveryId }).strict())
          .min(1)
          .max(100),
        req.body,
      );
      if (
        new Set(queries.map((r) => r.feed + "/" + r.deliveryId)).size !==
        queries.length
      )
        throw new AmsError(
          400,
          "duplicate_delivery",
          "Each feed and delivery ID must be unique.",
        );
      res.json(await store.direct.lookup(tenantId, queries));
    }),
  );
  router.post(
    base + "/direct",
    handle(async (req, res, actor) => {
      const { feed } = parseAms(z.object({ feed: feedId }).strict(), req.body);
      const key = "oacd_" + randomBytes(32).toString("hex");
      const pairing = randomUUID();
      const expiresAt = new Date(Date.now() + 90 * 86400000).toISOString();
      await store.direct.issue(actor.tenantId, {
        feed,
        hash: keyHash(key),
        pairing,
        expiresAt,
        issuedBy: actor.userId,
      });
      res.status(201).json({ key, feed, pairing, expiresAt });
    }),
  );
  router.post(
    base + "/direct/replace",
    handle(async (req, res, actor) => {
      const { feed, pairing: prior } = parseAms(
        z.object({ feed: feedId, pairing: z.string().uuid() }).strict(),
        req.body,
      );
      const key = "oacd_" + randomBytes(32).toString("hex");
      const pairing = randomUUID();
      const expiresAt = new Date(Date.now() + 90 * 86400000).toISOString();
      // The feed ID stays, so a resend with an earlier delivery ID still matches its receipt.
      await store.direct.replace(actor.tenantId, prior, {
        feed,
        hash: keyHash(key),
        pairing,
        expiresAt,
        issuedBy: actor.userId,
      });
      res.status(201).json({ key, feed, pairing, expiresAt });
    }),
  );
  router.post(
    base + "/direct/revoke",
    handle(async (req, res, actor) => {
      const { feed, pairing } = parseAms(
        z.object({ feed: feedId, pairing: z.string().uuid() }).strict(),
        req.body,
      );
      await store.direct.revoke(actor.tenantId, feed, pairing);
      res.json({ revoked: true });
    }),
  );
  async function lookup(tenant: string, id: unknown) {
    const file =
      typeof id === "string" && /^[0-9a-f]{64}$/.test(id)
        ? await store.get(tenant, id)
        : null;
    if (!file) throw new AmsError(404, "not_found", "Carrier file not found.");
    return file;
  }
  const original = (tenant: string, id: unknown) =>
    verifiedOriginal(deps, tenant, id);
  // The agency's download layout. OpenAMS ships none.
  router.get(
    base + "/layout",
    handle(async (_req, res, { tenantId }) => {
      res.json({ saved: await store.layout(tenantId) });
    }),
  );
  router.post(
    base + "/layout",
    handle(async (req, res, actor) => {
      const layout = parseAms(al3Layout, req.body);
      if (JSON.stringify(layout).length > 60_000)
        throw new AmsError(413, "layout_too_large", "Use a layout under 60 KB.");
      // A new layout is untested, so reading on arrival starts off again.
      const saved = {
        layout,
        savedAt: new Date().toISOString(),
        savedBy: actor.userId,
      };
      await store.saveLayout(actor.tenantId, saved);
      res.json({ saved });
    }),
  );
  router.post(
    base + "/layout/arrival",
    handle(async (req, res, { tenantId }) => {
      const { on } = parseAms(z.object({ on: z.boolean() }).strict(), req.body);
      const current = await store.layout(tenantId);
      if (!current)
        throw new AmsError(
          409,
          "no_layout",
          "Load your download layout before reading files on arrival.",
        );
      const saved = { ...current, onArrival: on };
      await store.saveLayout(tenantId, saved);
      res.json({ saved });
    }),
  );
  router.post(
    base + "/layout/remove",
    handle(async (_req, res, { tenantId }) => {
      await store.saveLayout(tenantId, null);
      res.json({ saved: null });
    }),
  );
  // Reads each transaction with the layout. Saves nothing and changes nothing.
  router.get(
    base + "/:id/read",
    handle(async (req, res, { tenantId }) => {
      const { file, bytes } = await original(tenantId, req.params.id);
      if (!/\.(al3|dat|[0-9]{3})$/i.test(file.name))
        throw new AmsError(
          422,
          "unsupported_al3",
          "Choose a supported AL3 download.",
        );
      const saved = await store.layout(tenantId);
      if (!saved)
        throw new AmsError(
          409,
          "no_layout",
          "Load your download layout before reading changes from a file.",
        );
      try {
        res.json({
          name: file.name,
          layout: { name: saved.layout.name, savedAt: saved.savedAt },
          arrival: file.reading ?? null,
          rows: readChanges(bytes, saved.layout, file.sha256),
        });
      } catch (error) {
        if (error instanceof Al3Error)
          throw new AmsError(error.status, error.code, error.message);
        throw error;
      }
    }),
  );
  router.get(
    base + "/:id/changes",
    handle(async (req, res, actor) => {
      res.json(await changeFile(deps, actor, String(req.params.id)));
    }),
  );
  router.get(
    base + "/:id/preview",
    handle(async (req, res, { tenantId }) => {
      const { file, bytes } = await original(tenantId, req.params.id);
      res.json({
        ...(await previewAl3(bytes, deps.repository(), tenantId)),
        name: file.name,
      });
    }),
  );
  router.post(
    base + "/:id/preview",
    handle(async (req, res, { tenantId }) => {
      const { checks } = parseAms(previewInput, req.body);
      const { bytes } = await original(tenantId, req.params.id);
      res.json(await previewAl3(bytes, deps.repository(), tenantId, checks));
    }),
  );
  router.get(
    base + "/:id/content",
    handle(async (req, res, { tenantId }) => {
      const { file, bytes } = await original(tenantId, req.params.id);
      res
        .attachment(
          "carrier-" +
            file.sha256.slice(0, 16) +
            (/\.changes\.csv$/i.test(file.name)
              ? ".changes.csv"
              : "." + file.name.split(".").at(-1)),
        )
        .type(media)
        .set("X-Content-Type-Options", "nosniff")
        .send(bytes);
    }),
  );
  router.post(
    base + "/:id/review",
    handle(async (req, res, actor) => {
      const file = await lookup(actor.tenantId, req.params.id);
      await store.review(actor.tenantId, file.sha256, actor.userId);
      res.json(await lookup(actor.tenantId, file.sha256));
    }),
  );

  const raw = express.raw({ type: media, limit: "20mb", inflate: false });
  const receive = (source: "manual" | "connector") =>
    handle(async (req, res, actor) => {
      const body: unknown = req.body;
      if (!Buffer.isBuffer(body))
        throw new AmsError(
          415,
          "binary_required",
          "Upload an application/octet-stream file.",
        );
      const bytes = Buffer.byteLength(body);
      if (!bytes)
        throw new AmsError(400, "empty", "Upload a nonempty binary file.");
      let name = "";
      try {
        name = decodeURIComponent(req.get("x-file-name") ?? "");
      } catch {}
      if (
        !/^[^\x00-\x1f\x7f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]{1,200}$/u.test(
          name,
        ) ||
        name.startsWith(".") ||
        name !== name.trim() ||
        !/\.(al3|dat|pdf|xml|changes\.csv|[0-9]{3})$/i.test(name)
      )
        throw new AmsError(
          400,
          "invalid_file",
          "Choose an AL3, DAT, PDF, XML, .changes.csv or numbered file with a simple filename.",
        );
      if (/\.changes\.csv$/i.test(name) && bytes > 200_000)
        throw new AmsError(
          413,
          "changes_too_large",
          "Use a change file up to 200 KB.",
        );
      const sha256 = fileHash(body);
      if (source === "connector" && req.get("x-file-sha256") !== sha256)
        throw new AmsError(422, "checksum", "File digest mismatch.");
      const grant: FeedGrant | undefined = res.locals.directFeed;
      if (grant) {
        const input = directDelivery(req, grant, name, sha256, body);
        const prior = await store.direct.record(
          actor.tenantId,
          grant,
          input,
          "reserve",
        );
        if (prior.conflict)
          throw new AmsError(
            409,
            "delivery_conflict",
            "The delivery ID was already used for different content or metadata.",
          );
        const key = pathFor(actor.tenantId, sha256);
        try {
          if (!prior.replayed) await deps.files.put(key, body, media);
          const saved = await deps.files.get(key);
          if (saved.length !== bytes || fileHash(saved) !== sha256)
            throw new AmsError(
              409,
              "invalid_content",
              "The stored original failed verification.",
            );
        } catch (e) {
          if (e instanceof AmsError) throw e;
          throw new AmsError(
            503,
            "delivery_unconfirmed",
            "Storage unconfirmed. Retry with the same delivery ID and file.",
          );
        }
        const current = await issuedBy(actor.tenantId, grant.issuedBy);
        if (
          !current?.active ||
          !manager(current.role) ||
          deps.demo?.info(actor.tenantId) ||
          !(await deps.enabled(actor.tenantId))
        )
          throw new AmsError(
            403,
            "inactive_connector",
            "Delivery permission changed before confirmation.",
          );
        const result = await store.direct.record(
          actor.tenantId,
          grant,
          input,
          "confirm",
        );
        const { row } = result;
        if (!row.receivedAt || result.conflict)
          throw new AmsError(
            409,
            "delivery_unconfirmed",
            "Delivery unconfirmed.",
          );
        if (!result.replayed)
          await readArrival(deps, store, actor, { sha256, name }, body, check);
        res
          .status(result.replayed ? 200 : 201)
          .json({
            deliveryId: row.deliveryId,
            sha256,
            bytes,
            receivedAt: row.receivedAt,
            replayed: !!result.replayed,
          });
        return;
      }
      await deps.files.put(pathFor(actor.tenantId, sha256), body, media);
      await store.put(actor.tenantId, {
        sha256,
        name,
        bytes,
        source,
        receivedAt: new Date().toISOString(),
        receivedBy: actor.userId,
        reviewedAt: null,
        reviewedBy: null,
      });
      await readArrival(deps, store, actor, { sha256, name }, body, check);
      res.json({ sha256, bytes });
    });
  router.post(base, raw, receive("manual"));

  // Only this write endpoint accepts an upload key. No session, tenant header
  // or caller-supplied agency id participates in selecting the destination.
  const authorize: RequestHandler = async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    const token = /^Bearer (oac[fd]_[a-f0-9]{64})$/.exec(
      req.get("authorization") ?? "",
    )?.[1];
    const direct = token?.startsWith("oacd_");
    const entry =
      token && (await (direct ? store.direct : store).resolve(keyHash(token)));
    if (
      req.headers.origin !== undefined ||
      !entry ||
      (direct &&
        (!("pairing" in entry.grant) ||
          req.get("x-openams-pairing") !== entry.grant.pairing)) ||
      (!direct &&
        ["x-openams-pairing", "x-delivery-id", "x-transaction-count"].some(
          (h) => req.get(h) !== undefined,
        )) ||
      !(Date.parse(entry.grant.expiresAt) > Date.now()) ||
      deps.demo?.info(entry.tenant) ||
      !(await deps.enabled(entry.tenant))
    ) {
      res.status(401).json({ error: "invalid_connector" });
      return;
    }
    const member = await issuedBy(entry.tenant, entry.grant.issuedBy);
    if (!member?.active || !manager(member.role)) {
      res.status(403).json({ error: "inactive_connector" });
      return;
    }
    if (direct) res.locals.directFeed = entry.grant;
    res.locals.amsActor = {
      tenantId: entry.tenant,
      userId: member.id,
      name: member.name,
      role: member.role,
    } satisfies AmsActor;
    next();
  };
  router.post(
    "/carrier-files",
    rateLimit(requestLimitOptions(120)),
    authorize,
    ...(guard ? [guard] : []),
    raw,
    receive("connector"),
  );
}
