import "server-only";
import type { NextResponse } from "next/server";

export const tenantIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function tenantCookie(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const local = process.env.NODE_ENV === "development" && url.protocol === "http:" &&
    /^(localhost|127\.0\.0\.1)$/.test(url.hostname) &&
    /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) &&
    (!forwardedHost || forwardedHost === host) && (!forwardedProto || forwardedProto === "http");
  return {
    name: local ? "openams_tenant_dev" : "__Host-openams_tenant",
    secure: !local,
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
  };
}

export function setTenantCookie(response: NextResponse, request: Request, tenantId: string | null) {
  response.cookies.set({
    ...tenantCookie(request),
    value: tenantId ?? "",
    ...(tenantId === null ? { maxAge: 0 } : {}),
  });
}
