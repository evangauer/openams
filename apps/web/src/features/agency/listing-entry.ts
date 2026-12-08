import {
  cleanSuggestedName, cleanSuggestedTimeZone, linkParams, parseSetupSuggestion, withoutLinkParams,
  type SetupSuggestion,
} from "./setup-suggestion";

const KEY = "openams.listingEntry";
const SIGNED_IN_KEY = "openams.listingSignIn";
// A sign-in link often finishes in a tab that can't reach the one that asked for it: the
// first tab was closed, or a phone froze it in the background. While a sign-in is pending,
// a copy of the entry waits here for the tab that finishes it (same browser only).
const PENDING_KEY = "openams.listingEntry.pending";
const TAKEN_KEY = "openams.listingEntry.taken";
const CHANNEL = "openams.listingEntry";
const MAX_AGE = 60 * 60_000;

export type ListingEntry = SetupSuggestion & {
  savedAt: number;
  handoff?: string;
  /** The agency the listing says it is already linked to. A hint only: it binds only to one of the user's agencies. */
  tenantHint?: string;
  targetTenantId?: string;
  landedTenantId?: string;
  /** A listing visit recorded before landings were tenant-scoped. */
  landed?: true;
  /** This tab took the entry from the pending copy after finishing a sign-in. */
  recovered?: true;
};
const validToken = (value: unknown): value is string =>
  typeof value === "string" && /^[\x21-\x7e]{1,8192}$/.test(value);
const validTenant = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,128}$/.test(value);

export function listingEntryFromUrl(href: string, now: number) {
  const url = new URL(href);
  if (url.searchParams.get("entry") !== "listing") return null;
  // Prefer a fragment for new links, so the token (and the suggested email and agency) stay
  // out of the initial HTTP request.
  const params = linkParams(href);
  const token = params.get("handoff");
  const tenant = params.get("tenant");
  const suggestion = parseSetupSuggestion(params.toString());
  const entry: ListingEntry = {
    savedAt: now, ...suggestion,
    ...(validToken(token) ? { handoff: token } : {}),
    ...(validTenant(tenant) ? { tenantHint: tenant } : {}),
  };
  // Leave the suggestion for takeSetupSuggestion, which removes it in turn.
  return { entry, href: withoutLinkParams(href, ["handoff", "tenant", "entry"]) };
}

function validEntry(value: unknown): ListingEntry | null {
  const entry = value as ListingEntry | null;
  if (!entry || typeof entry.savedAt !== "number" || !Number.isFinite(entry.savedAt) ||
      entry.savedAt > Date.now() || Date.now() - entry.savedAt >= MAX_AGE) return null;
  if (entry.handoff !== undefined && !validToken(entry.handoff)) return null;
  // Recheck suggestions and routing hints that arrive from storage or another tab.
  const displayName = cleanSuggestedName(entry.displayName) ?? undefined;
  const timeZone = cleanSuggestedTimeZone(entry.timeZone);
  const tenantHint = validTenant(entry.tenantHint) ? entry.tenantHint : undefined;
  if (displayName === entry.displayName && timeZone === entry.timeZone && tenantHint === entry.tenantHint) return entry;
  return { ...entry, displayName, timeZone, tenantHint };
}

function setPending(entry: ListingEntry | null) {
  try {
    if (entry) localStorage.setItem(PENDING_KEY, JSON.stringify(entry));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // Without shared storage, only the tab-to-tab handover below can carry the entry.
  }
}

function save(entry: ListingEntry | null) {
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
function takenElsewhere(entry: ListingEntry) {
  try {
    return !entry.recovered && localStorage.getItem(TAKEN_KEY) === String(entry.savedAt);
  } catch {
    return false;
  }
}

function read(): ListingEntry | null {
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

function listingEntryApp<T extends { id: string; availableWithoutPlan: boolean }>(apps: readonly T[]) {
  return apps.find(({ id, availableWithoutPlan }) => id === "listing" && availableWithoutPlan);
}

/** Whether this deployment registered the app that listing links open. */
export const takesListingEntry = (apps: readonly { id: string; availableWithoutPlan: boolean }[]) =>
  Boolean(listingEntryApp(apps));

/** The registered app to name on the sign-in card while a listing entry is waiting. */
export function waitingListingApp<T extends { id: string; availableWithoutPlan: boolean }>(apps: readonly T[]) {
  const entry = read();
  if (entry && !entry.landedTenantId && !entry.landed) return listingEntryApp(apps);
}

/**
 * Keeps a listing link's entry for after sign-in. A deployment without the app
 * (`enabled` false) only removes the link's parameters and keeps nothing.
 */
export function captureListingEntry(enabled: boolean) {
  const current = listingEntryFromUrl(window.location.href, Date.now());
  if (current) window.history.replaceState(window.history.state, "", current.href);
  if (!enabled) save(null);
  else if (current && (current.entry.handoff || !read()?.handoff)) save(current.entry);
}

export function clearListingEntry() {
  save(null);
}

export function listingEntryFor(email: string) {
  const entry = read();
  return entry && (!entry.email || entry.email === email) ? entry : null;
}

/** The email a waiting listing link was sent to, when a different user is signed in. */
export function listingEntryOtherEmail(email: string) {
  const entry = read();
  return entry?.handoff && entry.email && entry.email !== email ? entry.email : undefined;
}

export function bindListingEntryTenant(email: string, tenantId: string) {
  const entry = listingEntryFor(email);
  if (entry?.handoff && !entry.targetTenantId) save({ ...entry, email, targetTenantId: tenantId });
}

export function clearListingHandoff(email: string, tenantId?: string) {
  const entry = listingEntryFor(email);
  if (!entry?.handoff) return;
  // A dismissal drops the whole entry. An acknowledgement keeps the landing state.
  if (tenantId === undefined) save(null);
  else if (entry.targetTenantId === tenantId) {
    save({ ...entry, handoff: undefined });
    setPending(null);
  }
}

export function shouldEnterListing(email: string, tenantId: string) {
  const entry = listingEntryFor(email);
  if (!entry) return false;
  if (entry.targetTenantId) return entry.targetTenantId === tenantId && entry.landedTenantId !== tenantId;
  return !entry.handoff && !entry.landedTenantId && !entry.landed;
}

export function markListingLanded(email: string, tenantId: string) {
  const entry = listingEntryFor(email);
  if (entry) save({ ...entry, landedTenantId: tenantId });
}

export function rememberListingSignInEmail(email: string) {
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
export function shareListingEntry() {
  if (!read()?.email || typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  let offered: { requestId: string; entry: ListingEntry } | undefined;
  channel.onmessage = ({ data }) => {
    const entry = read();
    if (!entry?.email || data?.email !== entry.email || typeof data.requestId !== "string") return;
    if (data.type === "request") {
      offered = { requestId: data.requestId, entry };
      channel.postMessage({ type: "entry", ...offered });
    }
    if (data.type === "received" && offered && offered.requestId === data.requestId &&
        offered.entry.savedAt === entry.savedAt && offered.entry.handoff === entry.handoff &&
        offered.entry.targetTenantId === entry.targetTenantId) clearListingEntry();
  };
  return () => channel.close();
}

export async function recoverListingEntry(email: string) {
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

export function listingHandoffFor(
  app: { id: string; availableWithoutPlan: boolean },
  email?: string,
  tenantId?: string,
) {
  if (app.id !== "listing" || !app.availableWithoutPlan || !email || !tenantId) return;
  const entry = listingEntryFor(email);
  if (entry?.targetTenantId === tenantId) return entry.handoff;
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

export function sendListingContext(
  target: Pick<Window, "postMessage">,
  app: { id: string; origin: string; availableWithoutPlan: boolean },
  theme: "dark" | "light",
  email?: string,
  tenantId?: string,
) {
  const handoff = listingHandoffFor(app, email, tenantId);
  const appearance = workspaceAppearance();
  target.postMessage({
    openams: 1, type: "context", theme,
    ...(appearance ? { appearance } : {}),
    ...(handoff ? { handoff } : {}),
  }, app.origin);
}
