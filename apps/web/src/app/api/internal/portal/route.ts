import { NextResponse } from "next/server";
import { clientAddressHeaders } from "@/lib/server/client-address";
import { firebaseApiUrl } from "@/lib/server/ams-context";
import { portalHosted } from "@/lib/server/portal-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The API verifies this scheduler's OIDC identity and the portal-specific audience. */
export async function POST(request: Request) {
  const api = firebaseApiUrl();
  const authorization = request.headers.get("authorization");
  if (
    !portalHosted() ||
    !api ||
    !authorization ||
    authorization.length > 4096 ||
    !/^Bearer [^\s]+$/.test(authorization)
  )
    return NextResponse.json({ message: "Not found." }, { status: 404 });
  try {
    const response = await fetch(`${api}/internal/portal/run`, {
      method: "POST",
      headers: {
        Authorization: authorization,
        ...clientAddressHeaders(request),
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(240000),
    });
    return new Response(response.body, {
      status: response.status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { message: "Portal background work unavailable." },
      { status: 503 },
    );
  }
}
