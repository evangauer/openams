import { linkParams, parseSetupSuggestion, withoutLinkParams } from "./setup-suggestion";

const KEY = "openams.listingEntry";
const SIGNED_IN_KEY = "openams.listingSignIn";
const CHANNEL = "openams.listingEntry";
const MAX_AGE = 60 * 60_000;

export type ListingEntry = {
  savedAt: number;
  email?: string;
  agencyName?: string;
  handoff?: string;
  /** The agency the listing says it is already linked to. A hint only: it binds only to one of the user's agencies. */
  tenantHint?: string;
  targetTenantId?: string;
  landedTenantId?: string;
  /** A listing visit recorded before landings were tenant-scoped. */
  landed?: true;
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
  if (entry.tenantHint !== undefined && !validTenant(entry.tenantHint)) return { ...entry, tenantHint: undefined };
  return entry;
}

function save(entry: ListingEntry | null) {
  try {
    if (entry) sessionStorage.setItem(KEY, JSON.stringify(entry));
    else sessionStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}

function read(): ListingEntry | null {
  try {
    const stored = sessionStorage.getItem(KEY);
    const entry = validEntry(JSON.parse(stored ?? "null"));
    if (stored && !entry) save(null);
    return entry;
  } catch {
    return null;
  }
}

/** Whether this deployment registered the app that listing links open. */
export const takesListingEntry = (apps: { id: string; availableWithoutPlan: boolean }[]) =>
  apps.some(({ id, availableWithoutPlan }) => id === "listing" && availableWithoutPlan);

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
  else if (entry.targetTenantId === tenantId) save({ ...entry, handoff: undefined });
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
  if (entry && !entry.email) save({ ...entry, email });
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
  if (read() || typeof BroadcastChannel === "undefined") return;
  await new Promise<void>((resolve) => {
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

export function sendListingContext(
  target: Pick<Window, "postMessage">,
  app: { id: string; origin: string; availableWithoutPlan: boolean },
  theme: "dark" | "light",
  email?: string,
  tenantId?: string,
) {
  const handoff = listingHandoffFor(app, email, tenantId);
  target.postMessage({ openams: 1, type: "context", theme, ...(handoff ? { handoff } : {}) }, app.origin);
}
