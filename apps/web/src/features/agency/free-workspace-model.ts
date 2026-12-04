import type { ConnectedApp } from "@/lib/connected-apps";

export function freeWorkspaceRoute(hash: string, apps: Pick<ConnectedApp, "id">[], previews: readonly string[]) {
  const route = hash.replace(/^#\/?/, "").split("?")[0];
  if (route === "team" || previews.includes(route) || apps.some(({ id }) => route === `app/${id}`))
    return route;
  const fallback = apps.find(({ id }) => id === "listing") ?? apps[0];
  return fallback ? `app/${fallback.id}` : "team";
}

export const ACTIVATION_POLL_MS = 3_000;
export const ACTIVATION_POLL_LIMIT = 20;
