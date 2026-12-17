import {
  amsPreviewAudience,
  amsPublicDemo,
  firebaseApiUrl,
  localAmsRequestAllowed,
} from "@/lib/server/ams-context";
import { clientAddressHeaders } from "@/lib/server/client-address";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Machine endpoint for access keys (docs/access-keys.md). No cookie, session or workspace
// header crosses this boundary: the key alone names the agency. Only a well-formed key
// and the headers the protocol defines are forwarded, and the API authenticates the key.
const LIMIT = 300 * 1024;
const PROTOCOL_HEADERS = ["mcp-protocol-version", "mcp-method", "mcp-name"];
const base = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...base, "content-type": "application/json", ...headers },
  });

/** The API, where access keys exist: a hosted deployment or local evaluation. */
async function apiUrl(request: Request) {
  return (
    firebaseApiUrl() ??
    (!amsPublicDemo() &&
    !amsPreviewAudience() &&
    (await localAmsRequestAllowed(request))
      ? process.env.AMS_LOCAL_API_URL
      : null)
  );
}

export async function POST(request: Request) {
  const api = await apiUrl(request);
  if (!api) return new Response(null, { status: 404 });
  const headers = request.headers;
  // No browser page is a client of this endpoint.
  if (headers.has("origin"))
    return json(403, {
      error: "origin_refused",
      message: "Requests from a web page are refused.",
    });
  const authorization = headers.get("authorization") ?? "";
  if (!/^Bearer oaak_[a-f0-9]{64}$/.test(authorization))
    return json(
      401,
      {
        error: "invalid_key",
        message:
          "Send a current OpenAMS access key as a bearer token. Keys are created in Settings.",
      },
      { "www-authenticate": 'Bearer realm="OpenAMS"' },
    );
  if (
    headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
      "application/json" ||
    headers.has("content-encoding")
  )
    return json(415, {
      error: "unsupported_media_type",
      message: "Send one JSON-RPC message as application/json.",
    });
  const tooLarge = () =>
    json(413, {
      error: "too_large",
      message: "Send at most 300 KB in one request.",
    });
  if (Number(headers.get("content-length") || 0) > LIMIT) return tooLarge();
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader)
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > LIMIT) {
        await reader.cancel();
        return tooLarge();
      }
      chunks.push(chunk.value);
    }
  const forwarded: Record<string, string> = {};
  for (const name of PROTOCOL_HEADERS) {
    const value = headers.get(name);
    if (value !== null && value.length <= 512) forwarded[name] = value;
  }
  try {
    const response = await fetch(api + "/mcp", {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
      headers: {
        authorization,
        accept: "application/json",
        "content-type": "application/json",
        ...clientAddressHeaders(request),
        ...forwarded,
      },
      body: Buffer.concat(chunks),
    });
    const output = new Headers(base);
    for (const name of ["content-type", "www-authenticate", "retry-after"]) {
      const value = response.headers.get(name);
      if (value) output.set(name, value);
    }
    // A notification is accepted with no body.
    return new Response(response.status === 202 ? null : response.body, {
      status: response.status,
      headers: output,
    });
  } catch {
    return json(503, {
      error: "unavailable",
      message:
        "OpenAMS is unavailable. A change may still be processing; read the record before trying again.",
    });
  }
}

// This server keeps no stream open and no session to end.
async function notAllowed(request: Request) {
  return (await apiUrl(request))
    ? new Response(null, { status: 405, headers: { ...base, allow: "POST" } })
    : new Response(null, { status: 404 });
}
export const GET = notAllowed;
export const DELETE = notAllowed;
