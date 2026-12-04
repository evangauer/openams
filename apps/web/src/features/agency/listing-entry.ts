import { parseSetupSuggestion } from "./setup-suggestion";

const KEY = "openams.listingEntry";
const SIGNED_IN_KEY = "openams.listingSignIn";
const CHANNEL = "openams.listingEntry";
const MAX_AGE = 60 * 60_000;

type ListingEntry = { savedAt: number; email?: string; handoff?: string; landed?: true };
const validToken = (value: unknown): value is string =>
  typeof value === "string" && /^[\x21-\x7e]{1,8192}$/.test(value);

export function listingEntryFromUrl(href: string, now: number) {
  const url = new URL(href);
  if (url.searchParams.get("entry") !== "listing") return null;
  // Prefer a fragment for new links, so the token stays out of the initial HTTP request.
  const fragment = new URLSearchParams(url.hash.slice(1));
  const inFragment = fragment.get("handoff");
  const token = inFragment ?? url.searchParams.get("handoff");
  const email = parseSetupSuggestion(url.search)?.email;
  const entry: ListingEntry = { savedAt: now, ...(email ? { email } : {}), ...(validToken(token) ? { handoff: token } : {}) };
  url.searchParams.delete("handoff");
  url.searchParams.delete("entry");
  if (inFragment !== null) url.hash = "";
  return { entry, href: url.href };
}

function validEntry(value: unknown): ListingEntry | null {
  const entry = value as ListingEntry | null;
  if (!entry || typeof entry.savedAt !== "number" || !Number.isFinite(entry.savedAt) ||
      entry.savedAt > Date.now() || Date.now() - entry.savedAt > MAX_AGE) return null;
  if (entry.handoff !== undefined && !validToken(entry.handoff)) return null;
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
    return validEntry(JSON.parse(sessionStorage.getItem(KEY) ?? "null"));
  } catch {
    return null;
  }
}

export function captureListingEntry() {
  const current = listingEntryFromUrl(window.location.href, Date.now());
  if (!current) return;
  window.history.replaceState(window.history.state, "", current.href);
  save(current.entry);
}

export function clearListingEntry() {
  save(null);
}

export function listingEntryFor(email: string) {
  const entry = read();
  return entry && (!entry.email || entry.email === email) ? entry : null;
}

export function markListingLanded(email: string) {
  const entry = listingEntryFor(email);
  if (entry) save({ ...entry, landed: true });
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
  channel.onmessage = ({ data }) => {
    const entry = read();
    if (!entry?.email || data?.email !== entry.email || typeof data.requestId !== "string") return;
    if (data.type === "request") channel.postMessage({ type: "entry", requestId: data.requestId, entry });
    if (data.type === "received") clearListingEntry();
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

export function sendListingContext(
  target: Pick<Window, "postMessage">,
  app: { id: string; origin: string; availableWithoutPlan: boolean },
  theme: "dark" | "light",
  email?: string,
) {
  const entry = app.id === "listing" && app.availableWithoutPlan && email ? listingEntryFor(email) : null;
  const handoff = entry?.handoff;
  target.postMessage({ openams: 1, type: "context", theme, ...(handoff ? { handoff } : {}) }, app.origin);
  if (entry && handoff) save({ ...entry, handoff: undefined });
}
