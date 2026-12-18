// The deployment's connected apps (docs/connected-apps.md).
//
// By default the list is AMS_APPS and never changes while the process runs. With
// AMS_APPS_SOURCE=external, the outside system that already sets agency access
// (docs/external-access.md) can also replace the list at run time, through
// PUT /internal/access/v1/apps. The list is stored in this deployment's database;
// until one is stored, AMS_APPS applies. A stored list that can't be read turns every
// connected app off (fail closed) until it is replaced.
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import {
  checkConnectedApps, connectedAppEntry, connectedAppsExternal, parseConnectedApps, type ConnectedApp,
} from "@openams/contracts/connected-apps";

export const APP_REGISTRY_COLLECTION = "deployment_settings";
export const APP_REGISTRY_DOC = "connected_apps";
export const APP_REGISTRY_PATH = "/internal/access/v1/apps";
/** Loopback only: how the web process in the same container learns the list. */
export const APP_REGISTRY_LOCAL_PATH = "/internal/connected-apps";
const CACHE_MS = 30_000;

export interface AppRegistryConfig {
  /** An outside system may replace the list at run time. */
  external: boolean;
  appUrl: string | undefined;
  development: boolean;
  /** The apps from AMS_APPS: the whole list, or the starting list when external. */
  environment: ConnectedApp[];
}

/** Reads and validates the settings; throws on a malformed or incomplete configuration. */
export function appRegistryFromEnv(env: Record<string, string | undefined> = process.env): AppRegistryConfig {
  const external = connectedAppsExternal(env);
  const appUrl = env.AMS_APP_URL?.trim() || undefined;
  const development = env.NODE_ENV === "development";
  const environment = parseConnectedApps(env.AMS_APPS, appUrl, development);
  if (external) {
    const problems: string[] = [];
    if (env.AMS_ACCESS_CONTROL?.trim().toLowerCase() !== "external") problems.push("AMS_ACCESS_CONTROL=external");
    if (!appUrl) problems.push("AMS_APP_URL");
    if (!env.AMS_APPS_SIGNING_KEY) problems.push("AMS_APPS_SIGNING_KEY");
    if (problems.length) throw new Error(`AMS_APPS_SOURCE=external needs ${problems.join(", ")}.`);
  }
  return { external, appUrl, development, environment };
}

export interface AppRegistryView {
  apps: ConnectedApp[];
  /** 0 until an outside system has stored a list. */
  revision: number;
  /** Present when the stored list can't be read: every connected app is off until replaced. */
  unavailable?: true;
}

export function createAppRegistry(deps: { db: Firestore; config: AppRegistryConfig }) {
  const { config } = deps;
  const ref = () => deps.db.collection(APP_REGISTRY_COLLECTION).doc(APP_REGISTRY_DOC);
  let cached: { at: number; value: AppRegistryView } | null = null;
  const stored = (apps: unknown, revision: number): AppRegistryView => {
    try {
      return { apps: checkConnectedApps(apps, config.appUrl, config.development), revision };
    } catch {
      console.warn("The stored connected-app list can't be read; connected apps are off until it is replaced.");
      return { apps: [], revision, unavailable: true };
    }
  };
  async function read(fresh = false): Promise<AppRegistryView> {
    if (!config.external) return { apps: config.environment, revision: 0 };
    if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.value;
    const snapshot = await ref().get();
    const value = snapshot.exists
      ? stored(snapshot.get("apps"), snapshot.get("revision") ?? 0)
      : { apps: config.environment, revision: 0 };
    cached = { at: Date.now(), value };
    return value;
  }
  return {
    config,
    read,
    ref,
    stored,
    /** Drop the cached list so a change applies at once on this instance. */
    forget: () => { cached = null; },
  };
}
export type AppRegistry = ReturnType<typeof createAppRegistry>;

/** The endpoints for the outside system, and the loopback one for the web process. */
export function createAppRegistryApi(deps: {
  registry: AppRegistry;
  db: Firestore;
  /** External access control is on. */
  enabled: boolean;
  authorize: RequestHandler;
  now?: () => Date;
}): Router {
  const router = Router();
  const { registry } = deps;
  const { config } = registry;
  const now = deps.now ?? (() => new Date());
  const off: RequestHandler = (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    if (!deps.enabled) {
      response.status(404).json({ error: "not_found", message: "Not found." });
      return;
    }
    next();
  };
  const view = (value: AppRegistryView) => ({
    apps: value.apps.map(connectedAppEntry),
    revision: value.revision,
    managed: config.external,
    ...(value.unavailable ? { unavailable: true } : {}),
  });

  // The web process renders the list into the workspace page, so it holds nothing secret.
  router.get(APP_REGISTRY_LOCAL_PATH, async (request, response, next) => {
    try {
      response.setHeader("Cache-Control", "no-store");
      const value = await registry.read(request.query.fresh === "1");
      response.json({ apps: value.apps.map(connectedAppEntry) });
    } catch (error) {
      next(error);
    }
  });

  router.get(APP_REGISTRY_PATH, off, deps.authorize, async (_request, response, next) => {
    try {
      response.json(view(await registry.read(true)));
    } catch (error) {
      next(error);
    }
  });

  router.put(APP_REGISTRY_PATH, off, deps.authorize, async (request, response, next) => {
    try {
      if (!config.external) {
        response.status(409).json({
          error: "apps_not_managed",
          message: "This deployment's connected apps are set in AMS_APPS. Set AMS_APPS_SOURCE=external to set them here.",
        });
        return;
      }
      const body = z.object({ apps: z.array(z.unknown()), expectedRevision: z.number().int().min(0).optional() })
        .strict().safeParse(request.body);
      let apps: ConnectedApp[] | null = null;
      let problem = "Send { apps: [{ id, label, url, roles?, position?, agencies?, authorization?, openWhilePending?, entryLinks?, icon?, preview? }] } with up to 8 unique apps, and optionally expectedRevision.";
      if (body.success) {
        try {
          apps = checkConnectedApps(body.data.apps, config.appUrl, config.development);
        } catch (error) {
          if (!(error instanceof z.ZodError) && error instanceof Error) problem = error.message;
        }
      }
      if (!body.success || !apps) {
        response.status(400).json({ error: "invalid_request", message: problem });
        return;
      }
      const entries = apps.map(connectedAppEntry);
      const result = await deps.db.runTransaction(async (tx) => {
        const before = await tx.get(registry.ref());
        const current: number = before.exists ? (before.get("revision") ?? 0) : 0;
        // Optional compare-and-set: a caller that read revision N refuses to overwrite a newer one.
        if (body.data.expectedRevision !== undefined && body.data.expectedRevision !== current)
          return { conflict: current };
        const revision = current + 1;
        tx.set(registry.ref(), { apps: entries, revision, updatedAt: Timestamp.fromDate(now()) });
        return { revision };
      });
      if ("conflict" in result) {
        response.status(409).json({
          error: "apps_conflict",
          message: "The app list changed since it was read. Read it again before setting it.",
          revision: result.conflict,
        });
        return;
      }
      registry.forget();
      console.info(`Connected apps set by external access control (revision ${result.revision}): ${entries.map((app) => app.id).join(", ") || "none"}.`);
      response.json({ apps: entries, revision: result.revision, managed: true });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
