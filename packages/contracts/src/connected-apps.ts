// Connected app registration (AMS_APPS) and per-agency rules, shared by the web and API
// processes so both apply the same checks. docs/connected-apps.md
import { AmsRoleSchema, type AmsRole, type ConnectedAppAccessRule } from "./index.js";
import { z } from "zod";

const appEntry = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
  label: z.string().trim().min(1).max(40),
  url: z.string().url(),
  position: z.number().int().min(1).max(128).optional(),
  roles: z.array(AmsRoleSchema).min(1).default(["admin", "manager", "member", "accountant"]),
  /** "listed": only agencies with their own rule for this app see it (external access control). */
  agencies: z.enum(["all", "listed"]).default("all"),
  /** The app checks current authorization with a short-lived grant (docs/connected-apps.md). */
  authorization: z.literal(true).optional(),
}).strict();

export type ConnectedApp = {
  id: string; label: string; url: string; origin: string; position?: number; roles: AmsRole[];
  agencies: "all" | "listed";
  authorization?: true;
};

export function parseConnectedApps(raw: string | undefined, appUrl: string | undefined, development: boolean) {
  if (!raw?.trim()) return [];
  const entries = z.array(appEntry).max(8).parse(JSON.parse(raw));
  if (!entries.length) return [];
  if (!appUrl) throw new Error("AMS_APP_URL is required for connected apps.");
  const host = new URL(appUrl);
  const ids = new Set<string>();
  return entries.map((entry): ConnectedApp => {
    const url = new URL(entry.url);
    const loopback = development && url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((url.protocol !== "https:" && !loopback) || url.username || url.password ||
        url.search || url.hash || url.origin === host.origin)
      throw new Error("Connected app URLs must use an allowed separate origin and contain no credentials, query, or fragment.");
    if (ids.has(entry.id)) throw new Error("Connected app IDs must be unique.");
    ids.add(entry.id);
    return { ...entry, url: url.href, origin: url.origin };
  });
}

/**
 * Applies one agency's rules (external access control) to the registered apps. A rule
 * can move an app or narrow its roles, never widen them; rules for unknown apps do nothing.
 * An app registered for listed agencies only is off for an agency without a rule.
 */
/**
 * The apps one agency may use, from its access record: its own rules, or every app off
 * when its stored rules can't be read (fail closed).
 */
export function effectiveApps(
  apps: ConnectedApp[],
  access: { apps?: ConnectedAppAccessRule[] | null; appsUnavailable?: boolean } | null | undefined,
) {
  if (access?.appsUnavailable) return apps.map(app => ({ ...app, roles: [] }));
  return applyAppRules(apps, access?.apps ?? []);
}

export function applyAppRules(apps: ConnectedApp[], rules: ConnectedAppAccessRule[]) {
  return apps.map(app => {
    const rule = rules.find(entry => entry.id === app.id);
    if (!rule) return app.agencies === "listed" ? { ...app, roles: [] } : app;
    return {
      ...app,
      position: rule.position ?? app.position,
      roles: app.roles.filter(role => rule.roles.includes(role)),
    };
  });
}
