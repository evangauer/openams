/**
 * The agency switcher's avatar and keyboard rules (AgencySwitcher in workspace.tsx). Agencies
 * have no picture of their own, so each gets its initials on one of a few colors from the
 * workspace's scheme, chosen by its tenant ID so it stays the same everywhere.
 */

/** Words that don't make an agency recognizable on their own. */
const SKIPPED_WORDS = new Set(["the", "and", "of", "&"]);

/** One or two letters for an agency's avatar: "Gulf Breeze Insurance Group (Demo)" → "GB". */
export function agencyInitials(name: string) {
  const words = name
    // A note in parentheses ("(Demo)") isn't part of the name.
    .replace(/\([^)]*\)/g, " ")
    .split(/[\s\-–—/]+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+/u, ""))
    .filter((word) => word && !SKIPPED_WORDS.has(word.toLowerCase()));
  const letters = words.slice(0, 2).map((word) => Array.from(word)[0]!);
  return letters.join("").toLocaleUpperCase() || "?";
}

/** How many avatar colors the stylesheet defines (.agency-switcher-avatar[data-tone]). */
export const AGENCY_TONES = 6;

/** The avatar color for an agency: the same tenant ID always gets the same one (FNV-1a). */
export function agencyTone(tenantId: string, tones = AGENCY_TONES) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < tenantId.length; index++) {
    hash ^= tenantId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % tones;
}

/**
 * Where focus goes in the open menu for a key, or null for a key the menu doesn't handle.
 * Arrows wrap around; Home and End go to the first and last item.
 */
export function menuFocusIndex(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowDown":
      return current < 0 ? 0 : (current + 1) % count;
    case "ArrowUp":
      return current < 0 ? count - 1 : (current - 1 + count) % count;
    case "Home":
    case "PageUp":
      return 0;
    case "End":
    case "PageDown":
      return count - 1;
    default:
      return null;
  }
}

/** The next item, after `current`, whose label starts with the typed letters (type-ahead). */
export function menuTypeaheadIndex(labels: string[], typed: string, current: number) {
  const query = typed.toLocaleLowerCase();
  if (!query) return null;
  for (let step = 1; step <= labels.length; step++) {
    const index = (Math.max(current, -1) + step) % labels.length;
    if (labels[index]!.toLocaleLowerCase().startsWith(query)) return index;
  }
  return null;
}
