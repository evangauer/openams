import { z } from "zod";
import { checkConnectedApps, connectedAppsExternal, parseConnectedApps, type ConnectedApp } from "../connected-apps";
import { configuredAppUrl } from "../request-origin";
import { connectedAppSigner } from "./connected-app-signing";

const CACHE_MS = 30_000;
/** How long the last list read keeps applying while the API can't be reached. */
const STALE_MS = 5 * 60_000;
const development = () => process.env.NODE_ENV === "development";
const hosted = () => process.env.AMS_AUTH_MODE === "firebase";

let signer: { pem: string | undefined; value: ReturnType<typeof connectedAppSigner> } | null = null;
function signerFor(pem: string | undefined) {
  if (!signer || signer.pem !== pem) signer = { pem, value: connectedAppSigner(pem) };
  return signer.value;
}
function settings(apps: ConnectedApp[], appUrl: string | undefined) {
  return { apps, issuer: new URL(appUrl!).origin, signer: signerFor(process.env.AMS_APPS_SIGNING_KEY) };
}

/** The app list can change at run time (AMS_APPS_SOURCE=external, docs/connected-apps.md). */
export const connectedAppsChange = () => hosted() && connectedAppsExternal();

/**
 * The apps in AMS_APPS, read without waiting. With a run-time list this is only what the
 * deployment starts with: use connectedAppSettings() to learn what is registered now.
 */
export function environmentAppSettings() {
  if (!hosted()) return null;
  const appUrl = configuredAppUrl();
  const apps = parseConnectedApps(process.env.AMS_APPS, appUrl, development());
  return apps.length ? settings(apps, appUrl) : null;
}

let cached: { at: number; apps: ConnectedApp[] } | null = null;
let pending: Promise<ConnectedApp[]> | null = null;
async function load(fresh: boolean): Promise<ConnectedApp[]> {
  const api = process.env.AMS_API_URL;
  if (!api || !/^http:\/\/127\.0\.0\.1:\d+$/.test(api)) return [];
  try {
    const response = await fetch(`${api}/internal/connected-apps${fresh ? "?fresh=1" : ""}`, {
      headers: { Accept: "application/json" }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const body = z.object({ apps: z.array(z.unknown()) }).parse(await response.json());
    const apps = checkConnectedApps(body.apps, configuredAppUrl(), development());
    cached = { at: Date.now(), apps };
    return apps;
  } catch {
    // Keep the last list for a short while; with none, or after that, no app is shown.
    return cached && Date.now() - cached.at < STALE_MS ? cached.apps : [];
  }
}

/** Drop the cached list so a change made through this instance applies at once. */
export function forgetConnectedApps() {
  cached = null;
}

/**
 * The registered apps and how to sign for them, or null when the deployment has none.
 * `fresh` skips this process's cache (30 seconds) and the API's.
 */
export async function connectedAppSettings(options: { fresh?: boolean } = {}) {
  if (!connectedAppsChange()) return environmentAppSettings();
  let apps: ConnectedApp[];
  if (!options.fresh && cached && Date.now() - cached.at < CACHE_MS) apps = cached.apps;
  else if (options.fresh) apps = await load(true);
  else apps = await (pending ??= load(false).finally(() => { pending = null; }));
  // The signing key is published even before the first app is registered.
  return settings(apps, configuredAppUrl());
}

/** Refuses a malformed configuration at startup rather than on first use. */
export function checkConnectedAppConfig() {
  const environment = environmentAppSettings();
  if (connectedAppsChange() && !environment) settings([], configuredAppUrl());
}
