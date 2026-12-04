import { amsContext } from "@/lib/server/ams-context";
import { connectedAppSettings } from "@/lib/server/connected-apps";
import { applyAppRules, navigationRules, verifiedIdentity } from "@/lib/server/navigation-policy";
import { noStore, refuse } from "@/lib/server/hosted-request";

export async function GET(request: Request) {
  const context = await amsContext(request);
  if (!context.ok) return context.response;
  try {
    const identity = await fetch(`${context.url}/identity/me`, {
      headers: { Authorization: `Bearer ${context.token}` }, cache: "no-store",
    });
    if (!identity.ok) return refuse(identity.status, "Workspace access unavailable.");
    const { membership, access } = verifiedIdentity.parse(await identity.json());
    if (!membership?.active || access?.state === "pending" || access?.state === "suspended")
      return refuse(403, "Workspace access unavailable.");
    const rules = await navigationRules(membership.tenantId);
    const apps = applyAppRules(connectedAppSettings()?.apps ?? [], rules);
    const hidden = rules.filter(rule => rule.id.startsWith("tab:") && !rule.roles.includes(membership.role)).map(rule => rule.id.slice(4));
    return Response.json({ apps: apps.filter(app => app.roles.includes(membership.role)), hidden }, { headers: noStore });
  } catch {
    return refuse(503, "Navigation unavailable.");
  }
}
