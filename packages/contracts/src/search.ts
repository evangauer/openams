/**
 * How agency-wide search splits and matches words. The API decides with these, and the
 * workspace marks matches with them, so both always agree on what a match is.
 */
const WORD = /[\p{L}\p{N}]+/gu;
const fold = (text: string) => text.normalize("NFC").toLocaleLowerCase("en-US");
/** Shorter searches match whole words only. */
export const SEARCH_PREFIX_MIN = 3;

/** The different words in a text, lower case. */
export const searchWords = (text: string): string[] => [
  ...new Set(fold(text).match(WORD) ?? []),
];
/** Whether a searched word finds a word in the text. Both come from searchWords. */
export const searchWordMatches = (term: string, word: string) =>
  [...term].length < SEARCH_PREFIX_MIN ? word === term : word.startsWith(term);

export interface SearchSegment {
  text: string;
  hit: boolean;
}
/**
 * The part of a text that best answers a search, split where words match. `length` is
 * the most characters to show; the text is cut between words, with an ellipsis.
 */
export function searchExcerpt(
  source: string,
  search: string,
  length = Infinity,
): SearchSegment[] {
  const text = source.normalize("NFC").replace(/\s+/g, " ").trim();
  const terms = searchWords(search);
  const words = [...text.matchAll(WORD)].map((match) => {
    const word = fold(match[0]);
    return {
      from: match.index,
      to: match.index + match[0].length,
      terms: terms.filter((term) => searchWordMatches(term, word)),
    };
  });
  const hits = words.filter((word) => word.terms.length);
  let from = 0;
  let to = text.length;
  if (to > length) {
    // Start where the most different search words fall inside the space there is.
    const lead = Math.floor(length / 5);
    let most = 0;
    let start = 0;
    let end = 0;
    const inside = new Map<string, number>();
    for (const hit of hits) {
      while (end < hits.length && hits[end].to <= hit.from + length - lead)
        for (const term of hits[end++].terms)
          inside.set(term, (inside.get(term) ?? 0) + 1);
      if (inside.size > most) {
        most = inside.size;
        start = hit.from;
      }
      for (const term of hit.terms)
        if (inside.get(term) === 1) inside.delete(term);
        else if (inside.has(term)) inside.set(term, inside.get(term)! - 1);
    }
    from = Math.max(0, Math.min(start - lead, text.length - length));
    to = Math.min(text.length, from + length);
    const next = text.indexOf(" ", from);
    if (from > 0 && next >= 0 && next < (start || to)) from = next + 1;
    const last = text.lastIndexOf(" ", to);
    if (to < text.length && last > Math.max(from, start)) to = last;
  }
  const segments: SearchSegment[] = [];
  const add = (piece: string, hit: boolean) => {
    if (piece) segments.push({ text: piece, hit });
  };
  let at = from;
  for (const hit of hits) {
    if (hit.from < from || hit.to > to) continue;
    add(text.slice(at, hit.from), false);
    add(text.slice(hit.from, hit.to), true);
    at = hit.to;
  }
  add(text.slice(at, to), false);
  if (from > 0) segments.unshift({ text: "… ", hit: false });
  if (to < text.length) segments.push({ text: " …", hit: false });
  return segments;
}
