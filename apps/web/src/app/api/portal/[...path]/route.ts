import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  localAmsEnabled,
  localAmsRequestAllowed,
  localAmsTokens,
  firebaseApiUrl,
} from "@/lib/server/ams-context";
import { mutationOriginAllowed } from "@/lib/request-origin";
import { clientAddressHeaders } from "@/lib/server/client-address";
import {
  portalCookie,
  portalHosted,
  portalHostAllowed,
  portalOrigin,
  portalSite,
} from "@/lib/server/portal-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const COOKIE = "openams_portal_local";
async function proxy(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const hosted = portalHosted();
  if (
    !hosted &&
    (process.env.AMS_PORTAL_LOCAL_ENABLED !== "1" ||
      process.env.AMS_PREVIEW ||
      !localAmsEnabled() ||
      !(await localAmsRequestAllowed(request)))
  )
    return NextResponse.json(
      { message: "The local portal is not enabled." },
      { status: 404 },
    );
  const segments = (await context.params).path;
  const site = hosted ? segments[0] : "";
  if (
    hosted &&
    (!portalSite(site) || !portalHostAllowed(request.headers.get("host")))
  )
    return NextResponse.json({ message: "Portal not found." }, { status: 404 });
  const path = (hosted ? segments.slice(1) : segments).join("/");
  const cookie = hosted ? portalCookie(site) : COOKIE;
  const apiUrl = hosted ? firebaseApiUrl() : process.env.AMS_LOCAL_API_URL;
  if (!apiUrl)
    return NextResponse.json(
      { message: "Portal unavailable." },
      { status: 503 },
    );
  if (
    !(
      request.method === "GET"
        ? /^(snapshot|accounts|export|documents\/[A-Za-z0-9_-]{1,128}\/content|id-cards\/[A-Za-z0-9_-]{1,128})$/
        : /^(sign-in-link|session|account|demo|logout|requests|requests\/[A-Za-z0-9_-]{1,128}\/reply|certificates\/[A-Za-z0-9_-]{1,128}\/copy|documents)$/
    ).test(path)
  )
    return NextResponse.json({ message: "Not found." }, { status: 404 });
  const jar = await cookies();
  if (hosted && path === "demo")
    return NextResponse.json({ message: "Not found." }, { status: 404 });
  let token = jar.get(cookie)?.value ?? "";
  if (path === "demo") token = localAmsTokens().admin;
  if (
    path !== "demo" &&
    path !== "session" &&
    path !== "sign-in-link" &&
    !/^[A-Za-z0-9_-]{43}$/.test(token)
  )
    return NextResponse.json(
      { message: "Open your invitation to sign in." },
      { status: 401 },
    );
  const headers = new Headers({
    Authorization: `Bearer ${token}`,
    ...clientAddressHeaders(request),
  });
  if (hosted) {
    headers.set("x-portal-site", site);
    const check = request.headers.get("x-firebase-appcheck");
    if (check && check.length <= 4096)
      headers.set("x-firebase-appcheck", check);
  }
  let body: Buffer | undefined;
  if (request.method === "POST") {
    if (
      hosted
        ? request.headers.get("origin") !== portalOrigin() ||
          request.headers.get("sec-fetch-site") === "cross-site"
        : !mutationOriginAllowed(request)
    )
      return NextResponse.json(
        { message: "Request refused." },
        { status: 403 },
      );
    const binary = path === "documents";
    const type = binary ? "application/octet-stream" : "application/json";
    if (request.headers.get("content-type")?.split(";")[0] !== type)
      return NextResponse.json(
        { message: "Unsupported request format." },
        { status: 415 },
      );
    const limit = binary ? 20 * 1024 * 1024 : 300 * 1024;
    if (Number(request.headers.get("content-length") ?? 0) > limit)
      return NextResponse.json(
        { message: "File is too large." },
        { status: 413 },
      );
    if (binary && hosted) {
      try {
        const admission = await fetch(`${apiUrl}/portal/upload-check`, {
          method: "POST",
          headers,
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        });
        if (!admission.ok) {
          const denied = new NextResponse(admission.body, {
            status: admission.status,
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "private, no-store",
            },
          });
          if (admission.status === 401)
            denied.cookies.set(cookie, "", {
              httpOnly: true,
              sameSite: "strict",
              secure: true,
              path: "/",
              maxAge: 0,
            });
          return denied;
        }
      } catch {
        return NextResponse.json(
          {
            message: "Uploads are temporarily unavailable. Try again shortly.",
          },
          { status: 503 },
        );
      }
    }
    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (reader)
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value.length;
        if (total > limit) {
          await reader.cancel();
          return NextResponse.json(
            { message: "File is too large." },
            { status: 413 },
          );
        }
        chunks.push(chunk.value);
      }
    body = Buffer.concat(chunks);
    headers.set("Content-Type", type);
    if (binary)
      headers.set("x-file-name", request.headers.get("x-file-name") ?? "");
  }
  try {
    const upstream = await fetch(
      `${apiUrl}/portal/${path}${new URL(request.url).search}`,
      {
        method: request.method,
        headers,
        body: body as BodyInit | undefined,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(60000),
      },
    );
    if (
      (path === "session" || path === "demo" || path === "account") &&
      upstream.ok
    ) {
      const data = (await upstream.json()) as { token: string };
      if (!/^[A-Za-z0-9_-]{43}$/.test(data.token))
        throw new Error("Invalid session response");
      const response = NextResponse.json(
        { ok: true },
        { headers: { "Cache-Control": "private, no-store" } },
      );
      response.cookies.set(cookie, data.token, {
        httpOnly: true,
        sameSite: "strict",
        secure: hosted,
        path: hosted ? "/" : "/api/portal",
        maxAge: (hosted ? 8 : 12) * 3600,
      });
      return response;
    }
    const output = new Headers({
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    for (const name of ["content-type", "content-disposition", "retry-after"]) {
      const value = upstream.headers.get(name);
      if (value) output.set(name, value);
    }
    const response = new NextResponse(upstream.body, {
      status: upstream.status,
      headers: output,
    });
    if ((path === "logout" && upstream.ok) || upstream.status === 401)
      response.cookies.set(cookie, "", {
        httpOnly: true,
        sameSite: "strict",
        secure: hosted,
        path: hosted ? "/" : "/api/portal",
        maxAge: 0,
      });
    return response;
  } catch {
    return NextResponse.json(
      {
        message:
          "The portal is unavailable. Your save may have completed; retry the same action to check safely.",
      },
      { status: 503 },
    );
  }
}
let activeUploads = 0;
export const GET = proxy;
export async function POST(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const path = (await context.params).path;
  if (path.at(-1) !== "documents") return proxy(request, context);
  if (activeUploads >= 2)
    return NextResponse.json(
      { message: "Uploads are busy. Retry shortly." },
      {
        status: 503,
        headers: { "Retry-After": "2" },
      },
    );
  activeUploads++;
  try {
    return await proxy(request, context);
  } finally {
    activeUploads--;
  }
}
