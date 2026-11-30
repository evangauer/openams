import "server-only";
import { createHash } from "node:crypto";
import { firebaseApiUrl, firebaseAuthMode } from "./ams-context";
import type { PortalBrand } from "@openams/contracts";

export const portalHosted = () =>
  firebaseAuthMode() &&
  process.env.AMS_PORTAL_ENABLED === "1" &&
  !process.env.AMS_PREVIEW;
export const portalSite = (site: string) =>
  /^[a-z][a-z0-9-]{2,39}$/.test(site) && site !== "team";
export const portalCookie = (site: string) =>
  `__Host-openams_portal_${createHash("sha256").update(site).digest("hex").slice(0, 16)}`;
export function portalOrigin() {
  try {
    const url = new URL(process.env.AMS_APP_URL || "");
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
      ? url.origin
      : null;
  } catch {
    return null;
  }
}
/** Only the configured public host; forwarded host headers cannot select an agency. */
export function portalHostAllowed(host: string | null) {
  const origin = portalOrigin();
  return Boolean(
    origin && host?.toLowerCase() === new URL(origin).host.toLowerCase(),
  );
}
export async function portalBrand(
  site: string,
  host: string | null,
): Promise<PortalBrand | null> {
  if (!portalHosted() || !portalSite(site) || !portalHostAllowed(host))
    return null;
  const url = firebaseApiUrl();
  if (!url) return null;
  const response = await fetch(`${url}/portal/brand`, {
    headers: { "x-portal-site": site },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  return response.ok ? ((await response.json()) as PortalBrand) : null;
}
