import { NextResponse } from "next/server";
import { z } from "zod";
import { amsContext, firebaseAuthMode } from "@/lib/server/ams-context";
import { hostedMutationRefusal, noStore, readLimitedBody, refuse } from "@/lib/server/hosted-request";
import { setTenantCookie, tenantIdPattern } from "@/lib/server/tenant-cookie";

const bodySchema = z.strictObject({ tenantId: z.string().regex(tenantIdPattern).nullable() });

export async function POST(request: Request) {
  if (!firebaseAuthMode()) return refuse(404, "Not found.");
  const refusal = hostedMutationRefusal(request);
  if (refusal) return refusal;
  const context = await amsContext(request);
  if (!context.ok) return context.response;
  const raw = await readLimitedBody(request);
  if (!raw) return refuse(413, "This request is too large.");
  const body = bodySchema.safeParse(await new Response(Buffer.from(raw)).json().catch(() => null));
  if (!body.success) return refuse(400, "Choose an agency to open.");

  const { tenantId } = body.data;
  if (tenantId === null) {
    const response = NextResponse.json({ ok: true }, { headers: noStore });
    setTenantCookie(response, request, null);
    return response;
  }

  const upstream = await fetch(`${context.url}/identity/active-tenant`, {
    method: "POST",
    headers: { Authorization: `Bearer ${context.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ tenantId }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!upstream) return refuse(503, "Could not switch agencies. Try again.");
  if (!upstream.ok) {
    const failure = await upstream.json().catch(() => null);
    return refuse(upstream.status, failure?.message ?? "Could not switch agencies.", failure?.error);
  }
  const result = await upstream.json().catch(() => null);
  if (result?.activeTenantId !== tenantId) return refuse(502, "Could not verify the selected agency.");
  const response = NextResponse.json({ activeTenantId: tenantId }, { headers: noStore });
  setTenantCookie(response, request, tenantId);
  return response;
}
