import { NextResponse } from "next/server";
import { interestOrigin } from "@openams/contracts/connected-apps";
import { amsAuthorization, amsContext } from "@/lib/server/ams-context";
import { connectedAppSettings } from "@/lib/server/connected-apps";
import { hostedMutationRefusal, noStore, refuse } from "@/lib/server/hosted-request";
import { verifiedIdentity } from "@/lib/server/workspace-identity";

const issuance = new Map<string, number>();
let minute = -1;

/**
 * An assertion for an app's interest page (docs/connected-apps.md, "Showing interest"): who
 * pressed the app's interest button, for the page the workspace showed them. It is issued to
 * any active member, carries no access and no authorization grant, and its audience is the
 * interest page's origin, which is never the app's own.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const settings = await connectedAppSettings();
  const { id } = await params;
  const app = settings?.apps.find(entry => entry.id === id);
  const audience = app ? interestOrigin(app) : null;
  if (!settings || !app || !audience) return refuse(404, "This app has no interest page.");
  const context = await amsContext(request);
  if (!context.ok) return context.response;
  const refusal = hostedMutationRefusal(request);
  if (refusal) return refusal;
  if (request.headers.get("origin") !== settings.issuer)
    return refuse(403, "This request did not originate from this workspace.");

  const response = await fetch(`${context.url}/identity/me`, {
    headers: amsAuthorization(context, request),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (response?.status === 401) return refuse(401, "Sign in to continue.");
  if (response?.status === 409) return refuse(409, "The active agency changed. Reload this tab to continue.");
  if (!response?.ok) return refuse(503, "Could not verify workspace access.");
  const identity = verifiedIdentity.safeParse(await response.json().catch(() => null));
  if (!identity.success) return refuse(503, "Could not verify workspace access.");
  const { uid, email, membership } = identity.data;
  if (!membership?.active) return refuse(403, "Your sign-in cannot share interest for this agency.");

  const currentMinute = Math.floor(Date.now() / 60_000);
  if (currentMinute !== minute) {
    issuance.clear();
    minute = currentMinute;
  }
  const count = issuance.get(uid) ?? 0;
  if (count >= 10 || (!count && issuance.size >= 10_000)) return refuse(429, "Try again in a minute.");
  issuance.set(uid, count + 1);

  return NextResponse.json(settings.signer.issueInterest({
    iss: settings.issuer, aud: audience, app: app.id, sub: uid,
    agency: membership.tenantId, agency_name: membership.agencyName,
    role: membership.role, email, ...(membership.name ? { name: membership.name } : {}),
  }), { headers: noStore });
}
