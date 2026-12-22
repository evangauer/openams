import {
  amsPreviewAudience,
  amsPublicDemo,
  firebaseApiUrl,
  localAmsRequestAllowed,
} from "@/lib/server/ams-context";
import { clientAddressHeaders } from "@/lib/server/client-address";

export const runtime = "nodejs";

// Machine endpoint. No browser credentials, user-selected destination or
// workspace headers cross this boundary. Let the API authenticate before
// consuming a potentially large body.
export async function POST(request: Request) {
  const api =
    firebaseApiUrl() ??
    (!amsPublicDemo() &&
    !amsPreviewAudience() &&
    (await localAmsRequestAllowed(request))
      ? process.env.AMS_LOCAL_API_URL
      : null);
  if (!api) return new Response(null, { status: 404 });
  const headers = request.headers;
  const authorization = headers.get("authorization") ?? "";
  if (
    headers.has("origin") ||
    !/^Bearer oac[fd]_[a-f0-9]{64}$/.test(authorization)
  )
    return new Response(null, { status: 401 });
  const length = Number(headers.get("content-length"));
  if (
    !request.body ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > 20 * 1024 * 1024
  )
    return new Response(null, { status: 413 });
  if (
    headers.get("content-type") !== "application/octet-stream" ||
    headers.has("content-encoding")
  )
    return new Response(null, { status: 415 });
  try {
    const response = await fetch(api + "/carrier-files", {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(60000),
      headers: {
        authorization,
        ...clientAddressHeaders(request),
        "content-type": "application/octet-stream",
        "content-length": String(length),
        ...Object.fromEntries(
          ["x-openams-pairing", "x-delivery-id", "x-transaction-count"]
            .filter((h) => headers.has(h))
            .map((h) => [h, headers.get(h)!]),
        ),
        "x-file-name": headers.get("x-file-name") ?? "",
        "x-file-sha256": headers.get("x-file-sha256") ?? "",
      },
      body: request.body,
      duplex: "half",
    } as RequestInit);
    return new Response(response.body, {
      status: response.status,
      headers: {
        "content-type": "application/json",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
