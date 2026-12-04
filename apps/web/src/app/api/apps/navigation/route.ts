import { amsContext } from "@/lib/server/ams-context";
import { connectedAppSettings } from "@/lib/server/connected-apps";
import { agencyApps, verifiedIdentity } from "@/lib/server/navigation-policy";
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
    const apps = await agencyApps(connectedAppSettings()?.apps ?? [], membership.tenantId);
    return Response.json(apps.filter(app => app.roles.includes(membership.role)), { headers: noStore });
  } catch {
    return refuse(503, "Navigation unavailable.");
  }
}
