import { NextResponse } from "next/server";
import { setTenantCookie, tenantIdPattern } from "@/lib/server/tenant-cookie";
import { amsAuthorization, amsContext, firebaseAuthMode } from "@/lib/server/ams-context";
import { clientAddressHeaders } from "@/lib/server/client-address";
import {
  hostedMutationRefusal,
  noStore,
  readLimitedBody,
  refuse,
} from "@/lib/server/hosted-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Hosted identity proxy (AMS_AUTH_MODE=firebase only). Session minting and sign-out
// have their own routes under /api/auth because they set and clear the cookie.
const id = "[A-Za-z0-9_-]{1,128}";
const readPath = /^(me|members|invitations)$/;
const writePath = new RegExp(
  `^(agencies|access-link|invitations|invitations/(accept|preview|decline)|invitations/${id}/(revoke|resend)|members/${id}/(role|deactivate|reactivate|reset-mfa))$`,
);
async function proxy(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  if (!firebaseAuthMode()) return refuse(404, "Not found.");
  const path = (await context.params).path.join("/");
  if (!(request.method === "GET" ? readPath : writePath).test(path))
    return refuse(404, "Not found.");
  if (request.method === "POST") {
    const refusal = hostedMutationRefusal(request);
    if (refusal) return refusal;
  }
  const ctx = await amsContext(request);
  if (!ctx.ok) return ctx.response;
  const headers = new Headers({
    ...amsAuthorization(ctx, request),
    Accept: "application/json",
    ...clientAddressHeaders(request),
  });
  let body: Uint8Array | undefined;
  if (request.method === "POST") {
    const read = await readLimitedBody(request);
    if (!read) return refuse(413, "This request is too large.");
    body = read;
    headers.set("Content-Type", "application/json");
  }
  try {
    const upstream = await fetch(`${ctx.url}/identity/${path}`, {
      method: request.method,
      headers,
      body: body as BodyInit | undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    const output = new Headers(noStore);
    const reference = upstream.headers.get("x-request-id");
    if (reference) output.set("x-request-id", reference);
    const type = upstream.headers.get("content-type");
    if (type) output.set("content-type", type);
    const response = new NextResponse(upstream.body, { status: upstream.status, headers: output });
    if (upstream.ok && (path === "agencies" || path === "invitations/accept")) {
      const result = await response.clone().json().catch(() => null);
      const tenantId: unknown = result?.membership?.tenantId;
      if (typeof tenantId === "string" && tenantIdPattern.test(tenantId))
        setTenantCookie(response, request, tenantId);
    }
    if (path === "me" && ctx.tenantId && upstream.status === 403) {
      const result = await response.clone().json().catch(() => null);
      if (result?.error === "tenant_not_allowed") setTenantCookie(response, request, null);
    }
    return response;
  } catch {
    return refuse(
      503,
      "The sign-in service is unavailable. Retry to check whether your change was saved.",
    );
  }
}
export const GET = proxy;
export const POST = proxy;
