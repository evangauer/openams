import type { AmsService } from "./service.js";
import { parseAms } from "./service.js";
import { previewAl3, previewInput, readTransactions } from "./al3-preview.js";
import { carrierArrivals } from "./carrier-arrivals.js";
import { fileDocuments, readFacts } from "./carrier-documents.js";
import { recordChanges } from "./carrier-recording.js";
import { changesId, type ChangeFile } from "./carrier-reconciliation.js";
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
  AmsId,
  changeFileBytes,
  changeLimit,
  filedCategories,
  isPdf,
  readChangeFile,
  readChanges,
  repeatedChanges,
  type AmsActor,
  type AmsMember,
  type CarrierDelivery,
  type CarrierKeyPause,
  type AmsDownloadReviewInput,
  type ChangeFileRow,
} from "@openams/contracts";
import { fileHash, requestFile } from "./files.js";
import { AmsError } from "./repository.js";
import type { AmsRouterDependencies } from "./routes.js";
import {
  cursorFor,
  type CarrierFile,
} from "./carrier-store.js";

/** What reading, checking and recording downloads needs, with or without a request. */
export type DownloadDependencies = Pick<
  AmsRouterDependencies,
  "repository" | "files" | "members" | "timeZone" | "carrierFiles" | "demo"
>;
export const isChangeFile = (name: string) => /\.changes\.csv$/i.test(name);
export const isDownload = (name: string) => /\.(al3|dat|[0-9]{3})$/i.test(name);
const manager = (role: string) => role === "admin" || role === "manager";
export function canManageFiles(deps: DownloadDependencies, actor: AmsActor) {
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
    [...(grant ? [grant] : []), ...feeds].map((entry) =>
      // This count is only an alert, so an office lookup outage must not stop the
      // session opening. Uploads and the file pages still check the key strictly.
      pause(entry).catch((error) => {
        if (error?.code !== "offices_unavailable") throw error;
        return null;
      }),
    ),
  );
  return states.filter(Boolean).length;
}
/** Change files nobody has checked against the policies yet, oldest first. */
export async function waitingChangeFiles(
  deps: DownloadDependencies,
  tenant: string,
  opened?: CarrierFile[],
) {
  const store = deps.carrierFiles?.store;
  if (!store) return [];
  const open = (opened ?? (await store.open(tenant))).filter(
    ({ pending }) => pending === "manager" || pending === "check",
  );
  // Files received before OpenAMS kept track are looked for among the latest 50.
  const earlier = (await store.list(tenant, "~")).filter(
    (file) => !file.pending && isChangeFile(file.name),
  );
  const repository = deps.repository();
  const files = [...earlier.reverse(), ...open];
  const checks = await Promise.all(
    files.map(({ sha256 }) =>
      repository.get(tenant, "carrierchanges", changesId(sha256)),
    ),
  );
  await Promise.all(
    files.flatMap(({ sha256, pending }, index) =>
      checks[index] && pending !== "check"
        ? [store.mark(tenant, sha256, { pending: "done" })]
        : [],
    ),
  );
  return files.filter((_, index) => !checks[index]);
}
/** Received files that wait for a manager, for the home alert. */
export async function waitingFiles(deps: DownloadDependencies, actor: AmsActor) {
  const waiting = { carrierChangesWaiting: 0, carrierDocumentsWaiting: 0 };
  if (!canManageFiles(deps, actor)) return waiting;
  const open = await deps.carrierFiles!.store.open(actor.tenantId);
  // OpenAMS checks some change files itself.
  waiting.carrierChangesWaiting = (
    await waitingChangeFiles(deps, actor.tenantId, open)
  ).filter(({ pending }) => pending !== "check").length;
  waiting.carrierDocumentsWaiting = open.filter(
    ({ pending }) => pending === "file",
  ).length;
  return waiting;
}
const keyHash = (key: string) => fileHash(Buffer.from(key));
export const pathFor = (tenant: string, hash: string) =>
  `ams-documents/${tenant}/carrier-files/${hash}`;
export const media = "application/octet-stream";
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
  const al3 = isDownload(name);
  if (total !== undefined && (!al3 || !/^[1-9][0-9]{0,6}$/.test(total)))
    throw new AmsError(
      400,
      "invalid_count",
      "Supply a positive transaction count only for AL3, DAT or numbered files.",
    );
  let observedCount = null;
  if (al3) {
    try {
      const rows = readTransactions(body);
      // Where part of the file is lost, so is the count.
      if (!rows.some((row) => row.lost)) observedCount = rows.length;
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

export async function verifiedOriginal(
  deps: DownloadDependencies,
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
  deps: DownloadDependencies,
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
  if (!isDownload(file.name))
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
    if (!row?.number || row.issue || row.lost)
      throw new AmsError(
        422,
        "invalid_transaction",
        "Select a complete transaction with one supported policy number.",
      );
    return row.number;
  } catch (error) {
    if (error instanceof Al3Error)
      throw new AmsError(error.status, error.code, error.message);
    throw error;
  }
}

/** Reconstruct the check for old parts from the saved reading. The agency
 * may have replaced the layout since the file arrived. */
async function checkEarlierParts(
  deps: DownloadDependencies, tenant: string, file: CarrierFile, rows: ChangeFileRow[],
) {
  if (file.source !== "reader" || file.checkedTogether || !file.origin) return;
  const original = await deps.carrierFiles?.store.get(tenant, file.origin);
  const parts = original?.reading?.files ?? [];
  const here = parts.indexOf(file.sha256);
  if (here < 0)
    throw new AmsError(422, "invalid_source", "Check the original download. Its saved parts are incomplete.");
  if (parts.length === 1) return;
  const own = rows.flatMap((r) => r.fact ? [r.fact] : []);
  const facts = [];
  for (const [index, id] of parts.entries()) {
    if (index === here) {
      facts.push(...own);
      continue;
    }
    const { bytes } = await verifiedOriginal(deps, tenant, id);
    const others = readChangeFile(new TextDecoder().decode(bytes));
    for (const other of others) if (other.fact) facts.push(other.fact);
  }
  const sources = new Set(facts.map((fact) => fact.source?.sha256));
  if (sources.size > 1)
    throw new AmsError(422, "invalid_source", "Use one AL3 original per file.");
  const repeated = repeatedChanges(facts);
  for (const fact of own) if (repeated.has(fact)) fact.repeated = true;
}

/**
 * The changes of one stored file, each verified against its download when it names one.
 * Rows that can't be read are listed with the reason and don't hold up the others.
 */
export async function changeFile(
  deps: DownloadDependencies,
  actor: AmsActor,
  sha256: string,
): Promise<ChangeFile> {
  if (!canManageFiles(deps, actor))
    throw new AmsError(
      403,
      "permission_denied",
      "A manager must review the carrier file.",
    );
  const invalid = (message: string): never => {
    throw new AmsError(422, "invalid_changes", message);
  };
  const { file, bytes } = await verifiedOriginal(deps, actor.tenantId, sha256);
  if (!isChangeFile(file.name)) invalid("Choose a .changes.csv file.");
  let rows: ChangeFileRow[] = [];
  try {
    // An odd character spoils its own row, not the file.
    rows = readChangeFile(new TextDecoder("utf-8").decode(bytes));
  } catch (error) {
    invalid(
      error instanceof Error ? error.message : "Check the change file format.",
    );
  }
  if (rows.length > changeLimit)
    invalid(
      file.reading?.files.length
        ? `This file was split into ${file.reading.files.length} files of up to ${changeLimit} changes. Check those.`
        : `This file has ${rows.length} changes. Upload it again and it is split into files of ${changeLimit}.`,
    );
  await checkEarlierParts(deps, actor.tenantId, file, rows);
  const source = rows.find((row) => row.fact)?.fact?.source;
  if (source) {
    const original = await verifiedOriginal(
      deps,
      actor.tenantId,
      source.sha256,
    );
    if (!isDownload(original.file.name))
      throw new AmsError(
        422,
        "invalid_source",
        "Select an AL3 original for the change file.",
      );
    try {
      const sources = new Map(
        readTransactions(original.bytes).flatMap((row) =>
          row.number && !row.issue
            ? [[row.message + "/" + row.transaction, row]]
            : [],
        ),
      );
      rows = rows.map((row) => {
        if (!row.fact?.source) return row;
        const ref = row.fact.source;
        const transaction = sources.get(ref.message + "/" + ref.transaction);
        if (transaction?.number !== row.fact.number)
          return {
            line: row.line,
            number: row.fact.number,
            problem: "The original has no transaction with this position and policy number.",
          };
        // A number can survive a cut later in the transaction. Keep its review
        // position stable without treating the number as complete evidence.
        if (transaction.lost) ref.incomplete = true;
        return row;
      });
    } catch (error) {
      if (error instanceof Al3Error)
        throw new AmsError(error.status, error.code, error.message);
      throw error;
    }
  }
  const read = rows.flatMap((row) => (row.fact ? [row] : []));
  const unread = rows.flatMap((row) => (row.fact ? [] : [row]));
  if (!read.length)
    invalid(`Change ${unread[0].line} · ${unread[0].problem}`);
  return {
    name: file.name,
    sha256,
    facts: read.map(({ fact }) => fact),
    lines: read.map(({ line }) => line),
    unread,
  };
}

/** What reading a download produced, with how many of its files are checked by now. */
function readingNow(file: CarrierFile, open: CarrierFile[]): CarrierFile {
  if (!file.reading?.files.length) return file;
  const unchecked = new Set(
    open.flatMap(({ sha256, pending }) =>
      pending === "manager" || pending === "check" ? [sha256] : [],
    ),
  );
  return {
    ...file,
    reading: {
      ...file.reading,
      checked: file.reading.files.filter((id) => !unchecked.has(id)).length,
    },
  };
}
export function mountCarrierFiles(
  router: Router,
  deps: AmsRouterDependencies,
  handle: (
    action: (req: Request, res: Response, actor: AmsActor) => Promise<void>,
  ) => RequestHandler,
  service: () => AmsService,
) {
  if (!deps.carrierFiles) return;
  const { store, guard, issuer } = deps.carrierFiles;
  const arrivals = carrierArrivals(deps, service);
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
      const [grant, files, feeds, open] = await Promise.all([
        store.grant(tenantId),
        store.list(tenantId, before),
        store.direct.feeds(tenantId),
        store.open(tenantId),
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
        files: files.slice(0, 50).map((file) => readingNow(file, open)),
        next: files.length > 50 ? cursorFor(files[49]!) : null,
      });
    }),
  );
  // Everything that still needs somebody, however long ago it arrived.
  router.get(
    base + "/open",
    handle(async (_req, res, { tenantId }) => {
      const open = await store.open(tenantId);
      res.json({
        waiting: await waitingChangeFiles(deps, tenantId, open),
        unread: open.filter((file) => file.unread),
        documents: open.filter(({ pending }) => pending === "file"),
      });
    }),
  );
  // Records reviewed rows on their policies. Each is its own ordinary policy save.
  router.post(
    base + "/:id/record",
    handle(async (req, res, actor) => {
      const { version, rows } = parseAms(
        z
          .object({
            version: z.string().regex(/^[a-f0-9]{64}$/),
            rows: z
              .array(
                z
                  .object({
                    index: z.number().int().min(0).max(changeLimit - 1),
                    note: z.string().trim().min(1).max(500),
                    coverageChecked: z.literal(true).optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(changeLimit),
          })
          .strict(),
        req.body,
      );
      const notes = new Map(rows.map(({ index, note }) => [index, note]));
      if (notes.size !== rows.length)
        throw new AmsError(400, "invalid_selection", "Choose each row once.");
      const { file } = await original(actor.tenantId, req.params.id);
      const repository = deps.repository();
      const checked = await repository.get(
        actor.tenantId,
        "carrierchanges",
        changesId(file.sha256),
      );
      if (checked && rows.some(({ index }) => !checked.data.rows[index]))
        throw new AmsError(400, "invalid_selection", "Choose rows of this file.");
      res.json(
        await recordChanges({
          service: service(),
          repository,
          actor,
          sha256: file.sha256,
          version,
          coverageChecked: rows.length === 1 && rows[0].coverageChecked === true,
          choose: (_row, index) => notes.get(index) ?? null,
          // The screen asks for the rest.
          deadline: Date.now() + 20_000,
        }),
      );
    }),
  );
  // Files documents on the policies a person chose for them.
  router.post(
    base + "/file",
    handle(async (req, res, actor) => {
      const { files } = parseAms(
        z
          .object({
            files: z
              .array(
                z
                  .object({
                    sha256: z.string().regex(/^[a-f0-9]{64}$/),
                    policyId: AmsId,
                    category: z.enum(filedCategories),
                  })
                  .strict(),
              )
              .min(1)
              .max(100),
          })
          .strict(),
        req.body,
      );
      if (new Set(files.map(({ sha256 }) => sha256)).size !== files.length)
        throw new AmsError(400, "invalid_selection", "Choose each document once.");
      res.json(
        await fileDocuments(deps, service(), actor, files, Date.now() + 20_000),
      );
    }),
  );
  // What a document says about where it belongs. Read when it arrives, or here.
  router.get(
    base + "/:id/found",
    handle(async (req, res, { tenantId }) => {
      const { file, bytes } = await original(tenantId, req.params.id);
      if (!isPdf(file.name))
        throw new AmsError(422, "not_a_document", "Choose a PDF.");
      res.json({
        ...file,
        found: file.found ?? (await readFacts(store, tenantId, file, bytes)),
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
      const wanted = queries.map((r) => r.feed + "/" + r.deliveryId);
      if (new Set(wanted).size !== wanted.length)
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
      if (!isDownload(file.name))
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
          arrival:
            readingNow(file, await store.open(tenantId)).reading ?? null,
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
      const file = await changeFile(deps, actor, String(req.params.id));
      // The inbox can check and record on arrival after the page loaded.
      const batch = await deps.repository().get(
        actor.tenantId,
        "carrierchanges",
        changesId(file.sha256),
      );
      res.json({ ...file, checked: !!batch && !batch.archivedAt });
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
            (isChangeFile(file.name)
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
      // Somebody decided this document isn't filed to a policy.
      if (file.pending === "file")
        await store.mark(actor.tenantId, file.sha256, { pending: "done" });
      res.json(await lookup(actor.tenantId, file.sha256));
    }),
  );

  const raw = express.raw({ type: media, limit: "20mb", inflate: false });
  const receive = (source: "manual" | "connector") =>
    handle(async (req, res, actor) => {
      const body = requestFile(req, "Upload an application/octet-stream file.");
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
      if (isChangeFile(name) && bytes > changeFileBytes)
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
          await arrivals.receive(actor, { sha256, name, source: "direct" }, body);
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
      await arrivals.receive(actor, { sha256, name, source }, body);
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
