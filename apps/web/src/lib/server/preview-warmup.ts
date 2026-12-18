import { request } from "node:https";
import { overviewTour } from "./overview-tour";
import type { ConnectedApp } from "../connected-apps";

const cooldown = new Map<string, number>();

// Use a new, anonymous HEAD request. No forwarded headers, cookies, redirects,
// video data or scripts. The operator must explicitly own and trust each URL.
function head(url: URL): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request(url, { method: "HEAD", signal: AbortSignal.timeout(8_000) }, res => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.once("error", () => resolve(false));
    req.end();
  });
}

/** Start only on a workspace visit. Never derive network targets from the catalog alone. */
export async function warmPreviews(
  tour: string | undefined, apps: Pick<ConnectedApp, "preview">[],
  setting = process.env.AMS_PREVIEW_WARMUP_URLS, send = head,
) {
  if (!setting || setting.length > 4096) return;
  let allowed: unknown;
  try { allowed = JSON.parse(setting); } catch { return; }
  if (!Array.isArray(allowed) || allowed.length > 3) return;
  const active = new Set([tour, ...apps.map(app => app.preview?.embedUrl)]);
  await Promise.allSettled(allowed.map(async value => {
    if (typeof value !== "string" || !active.has(value)) return;
    const url = overviewTour(value);
    if (!url || url.href !== value || url.port || !/\.[a-z]+$/.test(url.hostname)
      || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local")) return;
    const now = Date.now();
    if ((cooldown.get(value) ?? 0) > now) return;
    // Reserve before dispatch so concurrent visits share one attempt. A failed
    // request can retry on the next visit after 30s. There is no background timer.
    cooldown.set(value, now + 30_000);
    if (await send(url)) cooldown.set(value, Date.now() + 5 * 60_000);
  }));
}
