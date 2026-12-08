import { AmsTimeZone } from "@openams/contracts";

/**
 * Suggested values for signing in and creating an agency, carried on a link into the app:
 * `/?agency=Harbor%20Agency&email=sam%40example.com&name=Sam%20Lee&tz=America/New_York`
 * (and `&scheme=`, see theme.ts). The optional `tz` is an IANA time zone the runtime
 * recognizes. The values only prefill the forms; the person still reviews and submits them.
 *
 * Sign-in finishes from an emailed link, often in another tab, so the values are kept in
 * this browser's storage for a day and cleared once an agency exists.
 */
export interface SetupSuggestion {
  agencyName?: string;
  email?: string;
  /** The person's own name (`name`), for "Your name". */
  displayName?: string;
  /** The time zone (`tz`), for "Agency time zone". */
  timeZone?: string;
}

export const SETUP_SUGGESTION_KEY = "openams.setupSuggestion";
/** After creating an agency, continue to the access page once (see AccessGate). */
export const CONTINUE_ACCESS_KEY = "openams.continueAccess";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const EMAIL = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
/** A suggested name is cut to this length rather than dropped. */
export const SUGGESTED_NAME_MAX = 120;

/** Printable text, trimmed and collapsed. */
function printable(value: string | null) {
  return (value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Printable text only, trimmed and collapsed; null when nothing usable is left or it is too long. */
function clean(value: string | null, max: number) {
  const text = printable(value);
  return text && text.length <= max ? text : null;
}

/** The first `max` characters, without half of a character or trailing space at the cut. */
export function capText(text: string, max: number) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return (/[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut).trimEnd();
}

/** A person's name from a link or storage: printable, trimmed, collapsed and capped; null when empty. */
export function cleanSuggestedName(value: unknown) {
  return typeof value === "string" ? capText(printable(value), SUGGESTED_NAME_MAX) || null : null;
}

export function cleanSuggestedTimeZone(value: unknown) {
  const zone = typeof value === "string" ? value.trim() : "";
  // Intl also accepts numeric UTC offsets, which aren't IANA time-zone names.
  if (!zone || /^[+-]/.test(zone)) return;
  const parsed = AmsTimeZone.safeParse(zone);
  return parsed.success ? parsed.data : undefined;
}

/** Reads the suggestion from a URL's query string. Anything malformed is ignored. */
export function parseSetupSuggestion(search: string): SetupSuggestion | null {
  const params = new URLSearchParams(search);
  const agencyName = clean(params.get("agency"), 120);
  const address = clean(params.get("email"), 254)?.toLowerCase();
  const email = address && EMAIL.test(address) ? address : null;
  const displayName = cleanSuggestedName(params.get("name"));
  const timeZone = cleanSuggestedTimeZone(params.get("tz"));
  if (!agencyName && !email && !displayName && !timeZone) return null;
  return {
    ...(agencyName ? { agencyName } : {}),
    ...(email ? { email } : {}),
    ...(displayName ? { displayName } : {}),
    ...(timeZone ? { timeZone } : {}),
  };
}

/** What to store, and what was stored: a suggestion older than a day is dropped. */
export function encodeSetupSuggestion(suggestion: SetupSuggestion, now: number) {
  return JSON.stringify({ ...suggestion, savedAt: now });
}
export function decodeSetupSuggestion(stored: string | null, now: number): SetupSuggestion | null {
  if (!stored) return null;
  try {
    const value = JSON.parse(stored) as Record<string, unknown>;
    if (typeof value.savedAt !== "number" || now - value.savedAt > MAX_AGE_MS || value.savedAt > now + 60_000)
      return null;
    const params = new URLSearchParams();
    if (typeof value.agencyName === "string") params.set("agency", value.agencyName);
    if (typeof value.email === "string") params.set("email", value.email);
    if (typeof value.displayName === "string") params.set("name", value.displayName);
    if (typeof value.timeZone === "string") params.set("tz", value.timeZone);
    return parseSetupSuggestion(params.toString());
  } catch {
    return null;
  }
}

/**
 * A link's parameters. Newer links carry them in the fragment, which never reaches HTTP
 * logs or a Referer; the fragment wins over the query. A route fragment ("#app/listing")
 * has no parameters.
 */
export function linkParams(href: string) {
  const url = new URL(href);
  const params = new URLSearchParams(url.search);
  const hash = url.hash.slice(1);
  if (hash.includes("=")) for (const [key, value] of new URLSearchParams(hash)) params.set(key, value);
  return params;
}

/** The same URL without the given link parameters, from both the query and the fragment. */
export function withoutLinkParams(href: string, keys: readonly string[]) {
  const url = new URL(href);
  for (const key of keys) url.searchParams.delete(key);
  const hash = url.hash.slice(1);
  if (hash.includes("=")) {
    const fragment = new URLSearchParams(hash);
    for (const key of keys) fragment.delete(key);
    url.hash = fragment.toString();
  }
  return url.toString();
}

/** The same URL without the suggestion, so it isn't bookmarked, shared or sent as a referrer. */
export function withoutSetupSuggestion(href: string) {
  return withoutLinkParams(href, ["agency", "email", "name", "tz"]);
}

/**
 * Browser only. Takes a suggestion from the address bar (removing it from there), keeps it
 * for the sign-in round trip, and returns the current one, if any.
 */
export function takeSetupSuggestion(): SetupSuggestion | null {
  if (typeof window === "undefined") return null;
  try {
    const fromLink = parseSetupSuggestion(linkParams(window.location.href).toString());
    if (fromLink) {
      window.localStorage.setItem(SETUP_SUGGESTION_KEY, encodeSetupSuggestion(fromLink, Date.now()));
      window.history.replaceState(window.history.state, "", withoutSetupSuggestion(window.location.href));
      return fromLink;
    }
    return decodeSetupSuggestion(window.localStorage.getItem(SETUP_SUGGESTION_KEY), Date.now());
  } catch {
    return null;
  }
}

export function clearSetupSuggestion() {
  try {
    window.localStorage.removeItem(SETUP_SUGGESTION_KEY);
  } catch {
    // Nothing was kept.
  }
}
