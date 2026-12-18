import { NextResponse } from "next/server";
import { clientAddressHeaders } from "@/lib/server/client-address";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Read-only instance status (Firebase deployment only), for uptime monitoring. The API
 * verifies the Google-signed ID token, its audience and the status service account, and
 * answers 404 when none is configured. This route forwards only the bearer token and the
 * client address for admission limits.
 */
export async function GET(request: Request) {
  const apiUrl = process.env.AMS_API_URL;
  if (process.env.AMS_AUTH_MODE !== "firebase" || !apiUrl || !/^http:\/\/127\.0\.0\.1:\d+$/.test(apiUrl))
    return NextResponse.json({ message: "Not found." }, { status: 404, headers: NO_STORE });
  const authorization = request.headers.get("authorization");
  if (!authorization || authorization.length > 4096 || !/^Bearer [^\s]+$/.test(authorization))
    return NextResponse.json({ message: "Not found." }, { status: 404, headers: NO_STORE });
  try {
    const upstream = await fetch(`${apiUrl}/internal/status/v1`, {
      method: "GET",
      headers: { Authorization: authorization, Accept: "application/json", ...clientAddressHeaders(request) },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    const headers = new Headers({ "Content-Type": "application/json", ...NO_STORE });
    const retry = upstream.headers.get("retry-after");
    if (retry) headers.set("Retry-After", retry);
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return NextResponse.json({ message: "Status unavailable." }, { status: 503, headers: NO_STORE });
  }
}
