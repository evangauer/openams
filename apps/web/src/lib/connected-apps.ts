import { AmsRoleSchema, type AmsRole } from "@openams/contracts";
import { z } from "zod";

const appEntry = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
  label: z.string().trim().min(1).max(40),
  url: z.string().url(),
  position: z.number().int().min(1).max(128).optional(),
  roles: z.array(AmsRoleSchema).min(1).default(["admin", "manager", "member", "accountant"]),
}).strict();

export type ConnectedApp = { id: string; label: string; url: string; origin: string; position?: number; roles: AmsRole[] };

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

export function applyAppRules(apps: ConnectedApp[], policy: { id: string; position: number; roles: AmsRole[] }[]) {
  return apps.map(app => {
    const rule = policy.find(entry => entry.id === app.id);
    return rule ? { ...app, position: rule.position, roles: app.roles.filter(role => rule.roles.includes(role)) } : app;
  });
}
