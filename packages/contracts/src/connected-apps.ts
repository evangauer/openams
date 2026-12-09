// Connected app registration (AMS_APPS, or a list an outside system sets when
// AMS_APPS_SOURCE=external) and per-agency rules, shared by the web and API processes
// so both apply the same checks. docs/connected-apps.md
import { AmsRoleSchema, type AmsRole, type ConnectedAppAccessRule } from "./index.js";
import { z } from "zod";

export const ConnectedAppCoreAccessSchema = z.enum(["pending", "active", "read_only", "suspended"]);
export type ConnectedAppCoreAccess = z.infer<typeof ConnectedAppCoreAccessSchema>;

/** Sidebar icons an app can ask for; an app without one gets the first. */
export const CONNECTED_APP_ICONS = [
  "blocks", "store", "sparkles", "map-pin", "megaphone", "badge-check", "calculator", "chart-column", "mail", "phone",
] as const;
export type ConnectedAppIcon = (typeof CONNECTED_APP_ICONS)[number];

const appPreview = z.object({
  description: z.string().trim().min(1).max(240),
  demoUrl: z.string().max(1024).url().optional(),
}).strict();
export type ConnectedAppPreview = z.infer<typeof appPreview>;

const appEntry = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
  label: z.string().trim().min(1).max(40),
  url: z.string().max(1024).url(),
  position: z.number().int().min(1).max(128).optional(),
  roles: z.array(AmsRoleSchema).min(1).default(["admin", "manager", "member", "accountant"]),
  /** "listed": only agencies with their own rule for this app see it (external access control). */
  agencies: z.enum(["all", "listed"]).default("all"),
  /** The app checks current authorization with a short-lived grant (docs/connected-apps.md). */
  authorization: z.literal(true).optional(),
  /**
   * The app stays open while the agency's core access is pending, active or read_only
   * (external access control); suspension still closes it. docs/connected-apps.md
   */
  openWhilePending: z.boolean().optional(),
  /** The earlier name of `openWhilePending`, still accepted; it may not disagree with it. */
  availableWithoutPlan: z.boolean().optional(),
  /**
   * A link to the workspace with `?entry=<id>` opens this app after sign-in and hands it
   * the link's `handoff` value. docs/connected-apps.md
   */
  entryLinks: z.literal(true).optional(),
  icon: z.enum(CONNECTED_APP_ICONS).optional(),
  /**
   * People in an agency that can't open the app see it listed, locked, with this
   * description and optional demo link instead of not seeing it. docs/connected-apps.md
   */
  preview: appPreview.optional(),
}).strict().transform(({ availableWithoutPlan, openWhilePending, ...entry }, context) => {
  if (availableWithoutPlan !== undefined && openWhilePending !== undefined && availableWithoutPlan !== openWhilePending) {
    context.addIssue({ code: "custom", path: ["openWhilePending"], message: "openWhilePending and its earlier name availableWithoutPlan disagree." });
    return z.NEVER;
  }
  return { ...entry, openWhilePending: openWhilePending ?? availableWithoutPlan ?? false };
});

export type ConnectedApp = {
  id: string; label: string; url: string; origin: string; position?: number; roles: AmsRole[];
  agencies: "all" | "listed";
  authorization?: true;
  openWhilePending: boolean;
  entryLinks?: true;
  icon?: ConnectedAppIcon;
  preview?: ConnectedAppPreview;
};

export const MAX_CONNECTED_APPS = 8;
export const ConnectedAppEntriesSchema = z.array(appEntry).max(MAX_CONNECTED_APPS);
export type ConnectedAppEntry = z.input<typeof appEntry>;

/** Whether the app list comes from an outside system at run time rather than AMS_APPS alone. */
export const connectedAppsExternal = (env: Record<string, string | undefined> = process.env) =>
  env.AMS_APPS_SOURCE?.trim().toLowerCase() === "external";

export function parseConnectedApps(raw: string | undefined, appUrl: string | undefined, development: boolean) {
  if (!raw?.trim()) return [];
  return checkConnectedApps(JSON.parse(raw), appUrl, development);
}

/** Validates a list of app entries, wherever it came from; throws on the first problem. */
export function checkConnectedApps(value: unknown, appUrl: string | undefined, development: boolean) {
  const entries = ConnectedAppEntriesSchema.parse(value);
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
    const demo = entry.preview?.demoUrl ? new URL(entry.preview.demoUrl) : null;
    if (demo && (demo.protocol !== "https:" || demo.username || demo.password))
      throw new Error("A connected app's demo link must be an https URL without credentials.");
    ids.add(entry.id);
    return { ...entry, url: url.href, origin: url.origin };
  });
}

/**
 * An app as it was registered: without the origin derived from its URL, and with
 * `openWhilePending` only when it is set, so a list without such apps reads and
 * stores exactly as before the option existed.
 */
export function connectedAppEntry({ origin: _origin, openWhilePending, ...entry }: ConnectedApp): ConnectedAppEntry {
  return openWhilePending ? { ...entry, openWhilePending } : entry;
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

/** Resolves app access separately from the core gate, after applying agency rules. */
export function connectedAppAccess(
  app: ConnectedApp,
  role: AmsRole,
  view: (NonNullable<Parameters<typeof effectiveApps>[1]> & { state?: ConnectedAppCoreAccess }) | null,
): { access: "active" | "read_only"; coreAccess?: ConnectedAppCoreAccess } | null {
  const state = view?.state ?? "active";
  if (state === "suspended" || !effectiveApps([app], view)[0]!.roles.includes(role)) return null;
  if (app.openWhilePending) return { access: "active", coreAccess: state };
  return state === "pending" ? null : { access: state };
}
