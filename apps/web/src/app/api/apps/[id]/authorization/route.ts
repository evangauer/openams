import { ConnectedAppCoreAccessSchema } from "@openams/contracts/connected-apps";
import { NextResponse } from "next/server";
import { readConnectedAppGrant } from "@openams/contracts/connected-app-grant";
import { z } from "zod";
import { firebaseApiUrl } from "@/lib/server/ams-context";
import { connectedAppSettings } from "@/lib/server/connected-apps";
import { noStore, refuse } from "@/lib/server/hosted-request";

const authorizationSchema = z.object({
  access: z.enum(["active", "read_only"]),
  coreAccess: ConnectedAppCoreAccessSchema.optional(),
});
const bodySchema = z.strictObject({ grant: z.string().max(640) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const settings = await connectedAppSettings();
  const app = settings?.apps.find((entry) => entry.id === id && entry.authorization);
  const api = firebaseApiUrl();
  if (!settings || !app || !api) return refuse(404, "Connected app authorization unavailable.");

  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return refuse(400, "An app grant is required.");
  const grant = readConnectedAppGrant(body.data.grant, id, process.env.AMS_APPS_SIGNING_KEY!, settings.issuer);
  if (!grant || !app.roles.includes(grant.role)) return refuse(401, "App authorization denied.");
  const result = await fetch(`${api}/identity/connected-apps/${id}/authorization`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body.data),
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  if (result?.status === 401 || result?.status === 403) return refuse(result.status, "App authorization denied.");
  if (!result?.ok) return refuse(503, "Could not verify app authorization.");
  const state = authorizationSchema.safeParse(await result.json().catch(() => null));
  if (!state.success) return refuse(503, "Could not verify app authorization.");
  return NextResponse.json(state.data, { headers: noStore });
}
