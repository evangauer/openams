import { NextResponse } from "next/server";
import { clientAddressHeaders } from "@/lib/server/client-address";
import {
  connectedAppSettings,
  connectedAppsChange,
  environmentAppSettings,
  forgetConnectedApps,
} from "@/lib/server/connected-apps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * External access control entry point (Firebase deployment, AMS_ACCESS_CONTROL=external).
 * The API verifies the Google-signed ID token, its audience and the access service
 * account, and answers 404 when access control is off. This route forwards only the
 * bearer token, the client address for admission limits, the agency id and a small JSON
 * body. `v1/apps` is the deployment's own app list (AMS_APPS_SOURCE=external,
 * docs/connected-apps.md).
 */
const path = /^v1\/(?:apps|agencies\/[A-Za-z0-9_-]{1,128}(?:\/invitation-lifetime|\/apps)?)$/;
const APP_LIST = "v1/apps";
const BODY_LIMIT = 4 * 1024;
const APP_LIST_BODY_LIMIT = 16 * 1024;
const NO_STORE = { "Cache-Control": "no-store" };

function upstreamResponse(upstream: Response): Response {
  const headers = new Headers({ "Content-Type": "application/json", ...NO_STORE });
  const retry = upstream.headers.get("retry-after");
  if (retry) headers.set("Retry-After", retry);
  return new Response(upstream.body, { status: upstream.status, headers });
}

/** Reads at most `limit` UTF-8 bytes; returns null when the request body exceeds `limit`. */
async function readLimitedText(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") || 0) > limit) return null;
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk.value);
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function forward(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const apiUrl = process.env.AMS_API_URL;
  if (process.env.AMS_AUTH_MODE !== "firebase" || !apiUrl || !/^http:\/\/127\.0\.0\.1:\d+$/.test(apiUrl))
    return NextResponse.json({ message: "Not found." }, { status: 404, headers: NO_STORE });
  const target = (await context.params).path.join("/");
  if (!path.test(target)) return NextResponse.json({ message: "Not found." }, { status: 404, headers: NO_STORE });
  const authorization = request.headers.get("authorization");
  if (!authorization || authorization.length > 4096 || !/^Bearer [^\s]+$/.test(authorization))
    return NextResponse.json({ message: "Not found." }, { status: 404, headers: NO_STORE });
  const headers = new Headers({
    Authorization: authorization,
    Accept: "application/json",
    ...clientAddressHeaders(request),
  });
  let body: string | undefined;
  if (request.method === "PUT") {
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
      return NextResponse.json({ message: "Unsupported request format." }, { status: 415, headers: NO_STORE });
    const text = await readLimitedText(request, target === APP_LIST ? APP_LIST_BODY_LIMIT : BODY_LIMIT);
    if (text === null)
      return NextResponse.json({ message: "This request is too large." }, { status: 413, headers: NO_STORE });
    body = text;
    if (target !== APP_LIST && target.endsWith("/apps")) {
      const ids = ruleAppIds(body);
      if (ids.length) {
        if (connectedAppsChange()) {
          // Verify the caller before reading the run-time registry from the API/Firestore,
          // so unauthenticated or forged requests cannot trigger uncached registry reads.
          const verified = await verifyAgencyAccess(apiUrl, target, headers);
          if (!verified) return NextResponse.json({ message: "Access control unavailable." }, { status: 503, headers: NO_STORE });
          if (!verified.ok) return upstreamResponse(verified);
          const unknown = unknownRuleIds(ids, (await connectedAppSettings({ fresh: true }))?.apps ?? []);
          if (unknown.length) return unknownAppsResponse(unknown);
        } else {
          const unknown = unknownRuleIds(ids, environmentAppSettings()?.apps ?? []);
          if (unknown.length) {
            // Say so only to the authorized caller: anyone else gets the API's own answer
            // (404 when access control is off or the caller isn't the service account).
            const verified = await verifyAgencyAccess(apiUrl, target, headers);
            if (!verified) return NextResponse.json({ message: "Access control unavailable." }, { status: 503, headers: NO_STORE });
            if (!verified.ok) return upstreamResponse(verified);
            return unknownAppsResponse(unknown);
          }
        }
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
    if (target === APP_LIST && request.method === "PUT" && upstream.ok) forgetConnectedApps();
    return upstreamResponse(upstream);
  } catch {
    return NextResponse.json({ message: "Access control unavailable." }, { status: 503, headers: NO_STORE });
  }
}

function verifyAgencyAccess(apiUrl: string, target: string, headers: Headers): Promise<Response | null> {
  const verifyHeaders = new Headers(headers);
  verifyHeaders.delete("Content-Type");
  return fetch(`${apiUrl}/internal/access/${target.replace(/\/apps$/, "")}`, {
    headers: verifyHeaders, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
}

function unknownAppsResponse(unknown: string[]) {
  return NextResponse.json({
    error: "unknown_app",
    message: `Not a registered connected app: ${unknown.join(", ")}.`,
  }, { status: 400, headers: NO_STORE });
}

/**
 * Extracts string app ids from `{ apps: [...] }`. A body that isn't the expected shape
 * returns none and passes through for the API to refuse.
 */
function ruleAppIds(body: string): string[] {
  let rules: unknown;
  try {
    rules = (JSON.parse(body) as { apps?: unknown })?.apps;
  } catch {
    return [];
  }
  if (!Array.isArray(rules)) return [];
  return [...new Set(rules.map(rule => (rule as { id?: unknown })?.id)
    .filter((id): id is string => typeof id === "string"))];
}

/** Rule ids that name no registered app, refused before storing rules that silently do nothing. */
function unknownRuleIds(ids: string[], apps: readonly { id: string }[]): string[] {
  const registered = new Set(apps.map(app => app.id));
  return ids.filter(id => !registered.has(id)).map(id => id.slice(0, 32));
}

export const GET = forward;
export const PUT = forward;
