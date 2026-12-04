import { NextResponse } from "next/server";
import { connectedAppSettings } from "@/lib/server/connected-apps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * External access control entry point (Firebase deployment, AMS_ACCESS_CONTROL=external).
 * The API verifies the Google-signed ID token, its audience and the access service
 * account, and answers 404 when access control is off. This route forwards only the
 * bearer token, the agency id and a small JSON body.
 */
const path = /^v1\/agencies\/[A-Za-z0-9_-]{1,128}(?:\/invitation-lifetime|\/apps)?$/;
const BODY_LIMIT = 4 * 1024;

async function forward(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const apiUrl = process.env.AMS_API_URL;
  if (process.env.AMS_AUTH_MODE !== "firebase" || !apiUrl || !/^http:\/\/127\.0\.0\.1:\d+$/.test(apiUrl))
    return NextResponse.json({ message: "Not found." }, { status: 404 });
  const target = (await context.params).path.join("/");
  if (!path.test(target)) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const authorization = request.headers.get("authorization");
  const headers = new Headers({ Accept: "application/json" });
  if (authorization && authorization.length <= 4096 && /^Bearer [^\s]+$/.test(authorization))
    headers.set("Authorization", authorization);
  let body: string | undefined;
  if (request.method === "PUT") {
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
      return NextResponse.json({ message: "Unsupported request format." }, { status: 415 });
    body = await request.text();
    if (body.length > BODY_LIMIT) return NextResponse.json({ message: "This request is too large." }, { status: 413 });
    if (target.endsWith("/apps")) {
      const unknown = unregisteredApps(body);
      if (unknown.length) {
        // Say so only to the authorized caller: anyone else gets the API's own answer
        // (404 when access control is off or the caller isn't the service account).
        const verifyHeaders = new Headers(headers);
        verifyHeaders.delete("Content-Type");
        const verified = await fetch(`${apiUrl}/internal/access/${target.replace(/\/apps$/, "")}`, {
          headers: verifyHeaders, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000),
        }).catch(() => null);
        if (!verified) return NextResponse.json({ message: "Access control unavailable." }, { status: 503 });
        if (!verified.ok)
          return new Response(verified.body, {
            status: verified.status,
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
          });
        return NextResponse.json({
          error: "unknown_app",
          message: `Not registered in AMS_APPS: ${unknown.join(", ")}.`,
        }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
    }
    headers.set("Content-Type", "application/json");
  }
  try {
    const upstream = await fetch(`${apiUrl}/internal/access/${target}`, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ message: "Access control unavailable." }, { status: 503 });
  }
}
/**
 * Rule ids that name no registered app. Only this process reads AMS_APPS, so it refuses
 * them here rather than letting a mistyped id be stored and silently do nothing.
 * A body that isn't the expected shape passes through for the API to refuse.
 */
function unregisteredApps(body: string): string[] {
  let rules: unknown;
  try {
    rules = (JSON.parse(body) as { apps?: unknown })?.apps;
  } catch {
    return [];
  }
  if (!Array.isArray(rules)) return [];
  const registered = new Set((connectedAppSettings()?.apps ?? []).map(app => app.id));
  return [...new Set(rules.map(rule => (rule as { id?: unknown })?.id)
    .filter((id): id is string => typeof id === "string" && !registered.has(id)))].map(id => id.slice(0, 32));
}

export const GET = forward;
export const PUT = forward;
