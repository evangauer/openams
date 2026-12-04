import { effectiveApps } from "@/lib/connected-apps";
import { verifiedIdentity } from "@/lib/server/workspace-identity";
import { issueConnectedAppGrant } from "@openams/contracts/connected-app-grant";
import { NextResponse } from "next/server";
import { amsContext } from "@/lib/server/ams-context";
import { connectedAppSettings } from "@/lib/server/connected-apps";
import { hostedMutationRefusal, noStore, refuse } from "@/lib/server/hosted-request";

const issuance = new Map<string, number>();
let minute = -1;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const settings = await connectedAppSettings();
  const { id } = await params;
  const app = settings?.apps.find(entry => entry.id === id);
  if (!settings || !app) return refuse(404, "Connected app unavailable.");
  const context = await amsContext(request);
  if (!context.ok) return context.response;
  const refusal = hostedMutationRefusal(request);
  if (refusal) return refusal;
  if (request.headers.get("origin") !== settings.issuer)
    return refuse(403, "This request did not originate from this workspace.");

  const response = await fetch(`${context.url}/identity/me`, {
    headers: { Authorization: `Bearer ${context.token}` },
    cache: "no-store",
  }).catch(() => null);
  if (response?.status === 401) return refuse(401, "Sign in to continue.");
  if (response?.status === 403) return refuse(403, "Your sign-in cannot launch this app.");
  if (!response?.ok) return refuse(503, "Could not verify workspace access.");
  const identity = verifiedIdentity.safeParse(await response.json().catch(() => null));
  if (!identity.success) return refuse(503, "Could not verify workspace access.");
  const { uid, email, membership } = identity.data;
  const access = identity.data.access?.state ?? "active";
  // The agency's own rules (external access control) can narrow the registered roles.
  const [effective] = effectiveApps([app], identity.data.access);
  if (!membership?.active || !effective.roles.includes(membership.role) || access === "pending" || access === "suspended")
    return refuse(403, "You do not have access to this app.");

  const currentMinute = Math.floor(Date.now() / 60_000);
  if (currentMinute !== minute) {
    issuance.clear();
    minute = currentMinute;
  }
  const count = issuance.get(uid) ?? 0;
  if (count >= 30 || (!count && issuance.size >= 10_000)) return refuse(429, "Try again in a minute.");
  issuance.set(uid, count + 1);

  const issuedAt = Date.now();
  return NextResponse.json(settings.signer.issue({
    iss: settings.issuer, aud: app.origin, app: app.id, sub: uid,
    agency: membership.tenantId, agency_name: membership.agencyName,
    role: membership.role, email, name: membership.name, access,
    ...(app.authorization ? {
      authorization_grant: issueConnectedAppGrant(
        { app: app.id, user: uid, agency: membership.tenantId, role: membership.role },
        process.env.AMS_APPS_SIGNING_KEY!, settings.issuer, issuedAt,
      ),
    } : {}),
  }, issuedAt), { headers: noStore });
}
