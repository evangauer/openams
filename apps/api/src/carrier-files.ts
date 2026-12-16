import { parseAms } from "./service.js";
import { previewAl3, previewInput } from "./al3-preview.js";
import { randomBytes } from "node:crypto";
import express, {
  type Router,
  type Request,
  type Response,
  type RequestHandler,
} from "express";
import { rateLimit } from "express-rate-limit";
import { requestLimitOptions } from "./firebase/rate-limit.js";
import type { AmsActor } from "@openams/contracts";
import { fileHash } from "./files.js";
import { AmsError } from "./repository.js";
import type { AmsRouterDependencies } from "./routes.js";
import { cursorFor } from "./carrier-store.js";

const manager = (role: string) => role === "admin" || role === "manager";
export function canManageFiles(deps: AmsRouterDependencies, actor: AmsActor) {
  return Boolean(
    deps.carrierFiles &&
    manager(actor.role) &&
    !deps.demo?.info(actor.tenantId),
  );
}
const keyHash = (key: string) => fileHash(Buffer.from(key));
const pathFor = (tenant: string, hash: string) =>
  `ams-documents/${tenant}/carrier-files/${hash}`;
const media = "application/octet-stream";

export function mountCarrierFiles(
  router: Router,
  deps: AmsRouterDependencies,
  handle: (
    action: (req: Request, res: Response, actor: AmsActor) => Promise<void>,
  ) => RequestHandler,
) {
  if (!deps.carrierFiles) return;
  const { store, guard, issuer } = deps.carrierFiles;
  const base = "/ams/carrier-files";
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
      const [grant, files] = await Promise.all([
        store.grant(tenantId),
        store.list(tenantId, before),
      ]);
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
  async function lookup(tenant: string, id: unknown) {
    const file =
      typeof id === "string" && /^[0-9a-f]{64}$/.test(id)
        ? await store.get(tenant, id)
        : null;
    if (!file) throw new AmsError(404, "not_found", "Carrier file not found.");
    return file;
  }
  async function original(tenantId: string, id: unknown) {
    const file = await lookup(tenantId, id);
    const bytes = await deps.files.get(pathFor(tenantId, file.sha256));
    if (fileHash(bytes) !== file.sha256 || bytes.length !== file.bytes)
      throw new AmsError(
        409,
        "invalid_content",
        "Original file failed integrity verification.",
      );
    return { file, bytes };
  }
  router.get(
    base + "/:id/preview",
    handle(async (req, res, { tenantId }) => {
      const { bytes } = await original(tenantId, req.params.id);
      res.json(await previewAl3(bytes, deps.repository(), tenantId));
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
            "." +
            file.name.split(".").at(-1),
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
        !/\.(al3|dat|pdf|xml|[0-9]{3})$/i.test(name)
      )
        throw new AmsError(
          400,
          "invalid_file",
          "Choose an AL3, DAT, PDF, XML or three-digit extension file with a simple filename.",
        );
      const sha256 = fileHash(body);
      if (source === "connector" && req.get("x-file-sha256") !== sha256)
        throw new AmsError(422, "checksum", "File digest mismatch.");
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
      res.json({ sha256, bytes });
    });
  router.post(base, raw, receive("manual"));

  // Only this write endpoint accepts an upload key. No session, tenant header
  // or caller-supplied agency id participates in selecting the destination.
  const authorize: RequestHandler = async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    const token = /^Bearer (oacf_[a-f0-9]{64})$/.exec(
      req.get("authorization") ?? "",
    )?.[1];
    const entry = token && (await store.resolve(keyHash(token)));
    if (
      !entry ||
      !(Date.parse(entry.grant.expiresAt) > Date.now()) ||
      deps.demo?.info(entry.tenant) ||
      !(await deps.enabled(entry.tenant))
    ) {
      res.status(401).json({ error: "invalid_connector" });
      return;
    }
    const member = issuer
      ? await issuer(entry.tenant, entry.grant.issuedBy)
      : (await deps.members(entry.tenant)).find(
          (m) => m.id === entry.grant.issuedBy,
        );
    if (!member?.active || !manager(member.role)) {
      res.status(403).json({ error: "inactive_connector" });
      return;
    }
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
