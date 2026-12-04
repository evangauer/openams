import "server-only";
import { AmsRoleSchema } from "@openams/contracts";
import { z } from "zod";
import type { ConnectedApp } from "../connected-apps";

const rules = z.array(z.object({
  id: z.string(), position: z.number().int().min(1).max(128),
  roles: z.array(AmsRoleSchema),
})).max(32);

export async function navigationRules(agency: string) {
  const endpoint = process.env.AMS_NAVIGATION_POLICY_URL;
  if (!endpoint) return [];
  const url = new URL(endpoint);
  const secret = process.env.AMS_NAVIGATION_POLICY_SECRET;
  if (url.protocol !== "https:" || !secret) throw new Error("Invalid navigation policy configuration");
  url.searchParams.set("agency", agency);
  const response = await fetch(url, { headers: { Authorization: `Bearer ${secret}` },
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error("Navigation policy unavailable");
  return rules.parse(await response.json());
}

export function applyAppRules(apps: ConnectedApp[], policy: z.infer<typeof rules>) {
  return apps.map(app => {
    const rule = policy.find(entry => entry.id === app.id);
    return rule ? { ...app, position: rule.position, roles: app.roles.filter(role => rule.roles.includes(role)) } : app;
  });
}

export const verifiedIdentity = z.object({
  uid: z.string().min(1),
  email: z.string().min(1),
  membership: z.object({
    tenantId: z.string().min(1),
    name: z.string(),
    agencyName: z.string(),
    role: AmsRoleSchema,
    active: z.boolean(),
  }).nullable(),
  access: z.object({ state: z.enum(["active", "read_only", "pending", "suspended"]) }).nullable(),
});

