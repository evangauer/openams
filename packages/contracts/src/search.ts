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

/** A phone number, however it is spaced, apart from the 1 in front of it. Ten digits are one. */
const PHONE =
  /(?<!\S)(?:\+?1[\s.\p{Pd}]*)?\(?(\d{3})\)?[\s.\p{Pd}]*(\d{3})[\s.\p{Pd}]*(\d{4})(?![\p{L}\p{N}]|[\p{Pd}./]\d)/gu;
/**
 * What a search asks for. Each thing typed is a list of ways to find it, any of which will
 * do, and a way is the phrases that all have to be in the text. A phrase is a word, or the
 * parts of a number with a dash between them: those follow each other in the text with or
 * without something in between, so a phone or policy number is found however it is written.
 */
export function searchTerms(search: string): string[][][] {
  const terms: string[][][] = [];
  const rest = search.replace(PHONE, (_, area: string, exchange: string, line: string) => {
    const phone = `${area}-${exchange}-${line}`;
    terms.push([[phone], [`1-${phone}`]]);
    return " ";
  });
  for (const typed of rest.split(/\s+/)) {
    const words = fold(typed).match(WORD) ?? [];
    if (!words.length) continue;
    const all = words.join("");
    const ways: string[][] = [words];
    // A short amount or date stays as it is: $25.00 isn't 2500, and 1/1/2026 isn't 11/2026.
    if (/\d/.test(all) && all.length >= (/\D/.test(all) ? 5 : 7)) {
      // Typed without a dash it can have them anywhere. Typed with one it has no others
      // between two digits: 1/12/2026 isn't 11/2/2026.
      const parts =
        words.length === 1 && all.length >= 7 ? [...all] : words.flatMap((word) => word.match(/\d+|\D/gu)!);
      ways.push([parts.join("-")]);
    }
    terms.push(ways);
  }
  return terms;
}
const LETTER = "[\\p{L}\\p{N}]";
/** Finds a phrase from the beginning of a word in the text to the end of its last word. */
export function searchPattern(phrase: string, flags = "u") {
  const short = [...phrase.replaceAll("-", "")].length < SEARCH_PREFIX_MIN;
  return new RegExp(
    `(?<!${LETTER})${phrase.replaceAll("-", "[^\\p{L}\\p{N}]*")}${short ? `(?!${LETTER})` : `${LETTER}*`}`,
    flags,
  );
}
/** Every phrase of a search, for marking them and finding where most of them are. */
export const searchPhrases = (search: string) => [...new Set(searchTerms(search).flat(2))];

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
  const hits: { from: number; to: number; terms: string[] }[] = [];
  for (const next of searchPhrases(search)
    .flatMap((phrase) =>
      [...text.matchAll(searchPattern(phrase, "giu"))].map((match) => ({
        from: match.index,
        to: match.index + match[0].length,
        terms: [phrase],
      })),
    )
    .sort((a, b) => a.from - b.from)) {
    const last = hits.at(-1);
    if (!last || next.from >= last.to) hits.push(next);
    else {
      // A number and its parts are one mark.
      last.to = Math.max(last.to, next.to);
      last.terms.push(...next.terms);
    }
  }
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
