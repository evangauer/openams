/** Optional, deployment-owned rollout selection; no operator surface in the app. */
export function portalConfig(
  env: Record<string, string | undefined> = process.env,
) {
  if (env.AMS_PORTAL_ENABLED !== "1") return null;
  if (env.AMS_AUTH_MODE !== "firebase" || env.AMS_PREVIEW)
    throw new Error(
      "Hosted portals require Firebase identity and cannot run in preview mode.",
    );
  const origin = new URL(env.AMS_APP_URL || "");
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new Error("Hosted portals require a canonical HTTPS AMS_APP_URL.");
  const agencies = (env.AMS_PORTAL_AGENCIES || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (
    !agencies.length ||
    agencies.some((v) => !/^[A-Za-z0-9_-]{1,128}$/.test(v))
  )
    throw new Error(
      "AMS_PORTAL_AGENCIES must explicitly name the agencies in this rollout.",
    );
  return {
    origin: origin.origin,
    agencies,
    enabled: (tenant: string) => agencies.includes(tenant),
  };
}
