import {
  cleanSuggestedName, cleanSuggestedTimeZone, linkParams, parseSetupSuggestion, withoutLinkParams,
  type SetupSuggestion,
} from "./setup-suggestion";

// Entry links (docs/connected-apps.md): a link to the workspace with `?entry=<app id>` opens
// that connected app after sign-in, and hands it the link's `handoff` value, when the app is
// registered with `entryLinks`. The entry waits in this browser until then.
const KEY = "openams.appEntry";
const SIGNED_IN_KEY = "openams.appEntrySignIn";
// A sign-in link often finishes in a tab that can't reach the one that asked for it: the
// first tab was closed, or a phone froze it in the background. While a sign-in is pending,
// a copy of the entry waits here for the tab that finishes it (same browser only).
const PENDING_KEY = "openams.appEntry.pending";
const TAKEN_KEY = "openams.appEntry.taken";
const CHANNEL = "openams.appEntry";
const MAX_AGE = 60 * 60_000;

export type AppEntry = SetupSuggestion & {
  /** The connected app the link opens. */
  appId: string;
  savedAt: number;
  handoff?: string;
  /** The agency the app says it is already linked to. A hint only: it binds only to one of the user's agencies. */
  tenantHint?: string;
  targetTenantId?: string;
  landedTenantId?: string;
  /** This tab took the entry from the pending copy after finishing a sign-in. */
  recovered?: true;
};
type EntryApp = { id: string; entryLinks?: true };

const validToken = (value: unknown): value is string =>
  typeof value === "string" && /^[\x21-\x7e]{1,8192}$/.test(value);
const validTenant = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,128}$/.test(value);
/** The connected app id format (packages/contracts/src/connected-apps.ts). */
const validAppId = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9-]{1,31}$/.test(value);

export function appEntryFromUrl(href: string, now: number) {
  const url = new URL(href);
  const appId = url.searchParams.get("entry");
  if (!validAppId(appId)) return null;
  // Prefer a fragment for new links, so the token (and the suggested email and agency) stay
  // out of the initial HTTP request.
  const params = linkParams(href);
  const token = params.get("handoff");
  const tenant = params.get("tenant");
  const suggestion = parseSetupSuggestion(params.toString());
  const entry: AppEntry = {
    appId, savedAt: now, ...suggestion,
    ...(validToken(token) ? { handoff: token } : {}),
    ...(validTenant(tenant) ? { tenantHint: tenant } : {}),
  };
  // Leave the suggestion for takeSetupSuggestion, which removes it in turn.
  return { entry, href: withoutLinkParams(href, ["handoff", "tenant", "entry"]) };
}

function validEntry(value: unknown): AppEntry | null {
  const entry = value as AppEntry | null;
  if (!entry || !validAppId(entry.appId) || typeof entry.savedAt !== "number" || !Number.isFinite(entry.savedAt) ||
      entry.savedAt > Date.now() || Date.now() - entry.savedAt >= MAX_AGE) return null;
  if (entry.handoff !== undefined && !validToken(entry.handoff)) return null;
  // Recheck suggestions and routing hints that arrive from storage or another tab.
  const displayName = cleanSuggestedName(entry.displayName) ?? undefined;
  const timeZone = cleanSuggestedTimeZone(entry.timeZone);
  const tenantHint = validTenant(entry.tenantHint) ? entry.tenantHint : undefined;
  if (displayName === entry.displayName && timeZone === entry.timeZone && tenantHint === entry.tenantHint) return entry;
  return { ...entry, displayName, timeZone, tenantHint };
}

function setPending(entry: AppEntry | null) {
  try {
    if (entry) localStorage.setItem(PENDING_KEY, JSON.stringify(entry));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // Without shared storage, only the tab-to-tab handover below can carry the entry.
  }
}

function save(entry: AppEntry | null) {
  try {
    if (entry) sessionStorage.setItem(KEY, JSON.stringify(entry));
    else {
      sessionStorage.removeItem(KEY);
      setPending(null);
    }
    return true;
  } catch {
    return false;
  }
}

/** Whether another tab finished the sign-in and took this entry from the pending copy. */
function takenElsewhere(entry: AppEntry) {
  try {
    return !entry.recovered && localStorage.getItem(TAKEN_KEY) === String(entry.savedAt);
  } catch {
    return false;
  }
}

function read(): AppEntry | null {
  try {
    const stored = sessionStorage.getItem(KEY);
    const entry = validEntry(JSON.parse(stored ?? "null"));
    if (stored && (!entry || takenElsewhere(entry))) {
      sessionStorage.removeItem(KEY);
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

/** Moves the pending copy into this tab, for the user it was kept for. */
function takePending(email: string) {
  try {
    const entry = validEntry(JSON.parse(localStorage.getItem(PENDING_KEY) ?? "null"));
    if (!entry) return setPending(null);
    if (entry.email !== email || !save({ ...entry, recovered: true })) return;
    localStorage.removeItem(PENDING_KEY);
    localStorage.setItem(TAKEN_KEY, String(entry.savedAt));
  } catch {
    // Nothing to take.
  }
}

/** The registered app that takes entry links with this id, if any. */
export function entryApp<T extends EntryApp>(apps: readonly T[], appId: string | undefined) {
  return apps.find(({ id, entryLinks }) => entryLinks && id === appId);
}

/** The registered app to name on the sign-in card while an entry is waiting. */
export function waitingEntryApp<T extends EntryApp>(apps: readonly T[]) {
  const entry = read();
  if (entry && !entry.landedTenantId) return entryApp(apps, entry.appId);
}

/**
 * Keeps an entry link for after sign-in. A link for an app that isn't registered with
 * `entryLinks` only loses its parameters, and an entry kept for an app that no longer
 * takes them is dropped.
 */
export function captureAppEntry(apps: readonly EntryApp[]) {
  const current = appEntryFromUrl(window.location.href, Date.now());
  if (current) window.history.replaceState(window.history.state, "", current.href);
  const kept = read();
  if (kept && !entryApp(apps, kept.appId)) save(null);
  if (current && entryApp(apps, current.entry.appId) && (current.entry.handoff || !read()?.handoff)) save(current.entry);
}

export function clearAppEntry() {
  save(null);
}

export function appEntryFor(email: string) {
  const entry = read();
  return entry && (!entry.email || entry.email === email) ? entry : null;
}

/** The email a waiting entry link was sent to, when a different user is signed in. */
export function appEntryOtherEmail(email: string) {
  const entry = read();
  return entry && !entry.landedTenantId && entry.email && entry.email !== email ? entry.email : undefined;
}

export function bindAppEntryTenant(email: string, tenantId: string, chosen = false) {
  const entry = appEntryFor(email);
  if (entry && (entry.handoff || (chosen && !entry.landedTenantId)) && !entry.targetTenantId) save({ ...entry, email, targetTenantId: tenantId });
}

export function clearAppHandoff(email: string, tenantId?: string) {
  const entry = appEntryFor(email);
  if (!entry?.handoff) return;
  // A dismissal drops the whole entry. An acknowledgement keeps the landing state.
  if (tenantId === undefined) save(null);
  else if (entry.targetTenantId === tenantId) {
    save({ ...entry, handoff: undefined });
    setPending(null);
  }
}

export function shouldEnterApp(email: string, tenantId: string) {
  const entry = appEntryFor(email);
  if (!entry) return false;
  if (entry.targetTenantId) return entry.targetTenantId === tenantId && entry.landedTenantId !== tenantId;
  return !entry.handoff && !entry.landedTenantId;
}

export function markAppLanded(email: string, tenantId: string) {
  const entry = appEntryFor(email);
  if (entry) save({ ...entry, landedTenantId: tenantId });
}

export function rememberEntrySignInEmail(email: string) {
  const entry = read();
  if (!entry) return;
  if (!entry.email) save({ ...entry, email });
  // The sign-in link may open in another tab: leave a copy for it.
  if (!entry.email || entry.email === email) setPending({ ...entry, email });
}

export function markSignInCompleted() {
  try {
    sessionStorage.setItem(SIGNED_IN_KEY, "1");
  } catch {
    // A same-tab sign-in still uses its original entry.
  }
}

/** A sign-in link can finish in a second tab. The original tab keeps the secret in session storage. */
export function shareAppEntry() {
  if (!read()?.email || typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  let offered: { requestId: string; entry: AppEntry } | undefined;
  channel.onmessage = ({ data }) => {
    const entry = read();
    if (!entry?.email || data?.email !== entry.email || typeof data.requestId !== "string") return;
    if (data.type === "request") {
      offered = { requestId: data.requestId, entry };
      channel.postMessage({ type: "entry", ...offered });
    }
    if (data.type === "received" && offered && offered.requestId === data.requestId &&
        offered.entry.savedAt === entry.savedAt && offered.entry.handoff === entry.handoff &&
        offered.entry.targetTenantId === entry.targetTenantId) clearAppEntry();
  };
  return () => channel.close();
}

export async function recoverAppEntry(email: string) {
  try {
    if (!sessionStorage.getItem(SIGNED_IN_KEY)) return;
    sessionStorage.removeItem(SIGNED_IN_KEY);
  } catch {
    return;
  }
  // This tab asked for the link itself: nothing to recover, and no copy needs to wait.
  if (read()) return setPending(null);
  if (typeof BroadcastChannel !== "undefined") await new Promise<void>((resolve) => {
    const channel = new BroadcastChannel(CHANNEL);
    const requestId = crypto.randomUUID();
    const close = () => { channel.close(); resolve(); };
    const timer = window.setTimeout(close, 350);
    channel.onmessage = ({ data }) => {
      if (data?.type !== "entry" || data.requestId !== requestId) return;
      const entry = validEntry(data.entry);
      if (!entry || entry.email !== email || !save(entry)) return;
      channel.postMessage({ type: "received", email, requestId });
      window.clearTimeout(timer);
      close();
    };
    channel.postMessage({ type: "request", email, requestId });
  });
  // The tab that asked is closed or frozen: use the copy it left.
  if (!read()) takePending(email);
}

/** The handoff for this app in this agency: only the app the link named, once the agency is chosen. */
export function appHandoffFor(app: EntryApp, email?: string, tenantId?: string) {
  if (!app.entryLinks || !email || !tenantId) return;
  const entry = appEntryFor(email);
  if (entry?.appId === app.id && entry.targetTenantId === tenantId) return entry.handoff;
}

const appearanceTokens = {
  ink: ["--color-ink"],
  muted: ["--color-ink-muted"],
  canvas: ["--color-bg"],
  surface: ["--color-surface"],
  line: ["--color-border"],
  accent: ["--color-accent"],
  onAccent: ["--s-on-accent", "--color-ink-inverse"],
  accentSoft: ["--color-accent-soft"],
  link: ["--portal-teal-ink", "--color-accent-ink"],
  positive: ["--color-success"],
  danger: ["--color-danger"],
};

function workspaceAppearance() {
  if (typeof document === "undefined" || typeof CSS === "undefined") return;
  const style = getComputedStyle(document.documentElement);
  const colors: Partial<Record<keyof typeof appearanceTokens, string>> = {};
  for (const name of Object.keys(appearanceTokens) as (keyof typeof appearanceTokens)[]) {
    for (const token of appearanceTokens[name]) {
      const value = style.getPropertyValue(token).trim();
      if (!value || value.toLowerCase() === "currentcolor" || !CSS.supports("color", value)) continue;
      colors[name] = value;
      break;
    }
  }
  if (Object.keys(colors).length) return { colors };
}

export function sendAppContext(
  target: Pick<Window, "postMessage">,
  app: EntryApp & { origin: string },
  theme: "dark" | "light",
  email?: string,
  tenantId?: string,
) {
  const handoff = appHandoffFor(app, email, tenantId);
  const appearance = workspaceAppearance();
  target.postMessage({
    openams: 1, type: "context", theme,
    ...(appearance ? { appearance } : {}),
    ...(handoff ? { handoff } : {}),
  }, app.origin);
}
