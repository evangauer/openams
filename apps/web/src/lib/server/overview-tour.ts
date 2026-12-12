import { configuredAppUrl } from "../request-origin";

/** Optional public walkthrough, isolated from the signed-in workspace on another origin. */
export function overviewTour(value = process.env.AMS_OVERVIEW_URL, app = configuredAppUrl()): URL | undefined {
  if (!value || !app || value.length > 1024) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.hostname.includes("*")) return;
    if (app.split(/[\s,]+/).filter(Boolean).some((origin) => new URL(origin).origin === url.origin)) return;
    return url;
  } catch {
    return undefined;
  }
}
