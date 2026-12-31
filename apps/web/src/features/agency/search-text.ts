import { recordAccount, type AmsRecord, type Book } from "./model";

/*
 * What a search box finds, the same all over the agency app: every word typed has to be in
 * what is searched. A phone or policy number is found however it was typed or saved, so
 * 555-0164, 555.0164 and 5550164 are one number. So is a name: Zoe finds Zoë, and OBrien
 * finds O'Brien.
 */

type Text = string | null | undefined;
/** Text to look in, and the numbers in it as letters and digits alone. */
type Searched = { text: string; numbers: string };

/** Text without what people leave out or write in two ways: capitals, accents, apostrophes. */
export const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\p{M}'’]/gu, "")
    .replaceAll("&", " and ")
    .toLowerCase();
const bare = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "");
export function searched(texts: Text[]): Searched {
  const lines = texts.flatMap((text) => (text ? [fold(text)] : []));
  return {
    text: lines.join("\n"),
    // One to a line, so that two never run into one. A date is not a number to look up.
    numbers: lines
      .filter((line) => /\d/.test(line) && !/^\d{4}-\d\d-\d\d/.test(line))
      .map(bare)
      .join("\n"),
  };
}

/** Fields the program keeps for itself, except for two that people do read. */
const CODES =
  /^(?!externalId$|requestedBy$).*((^i|I)ds?|(^b|B)y|(^k|K)ey|(^d|D)igest|Hash|(^v|V)ersion|(^s|S)ha256)$/;
/** What a person could read in a record: its values, not the names of its fields. */
function values(value: unknown, field = ""): string[] {
  if (CODES.test(field)) return [];
  if (typeof value === "string") return [value];
  if (typeof value === "number" && value)
    return [field.endsWith("Cents") ? (value / 100).toFixed(2) : String(value)];
  if (Array.isArray(value)) return value.flatMap((item) => values(item, field));
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([key, item]) => values(item, key));
  return [];
}
/** A saved record is never changed in place, so it is read once and not at every key. */
const read = new WeakMap<AmsRecord, Searched>();
function saved(record: AmsRecord) {
  const found = read.get(record) ?? searched(values(record.data));
  read.set(record, found);
  return found;
}

/** The 1 in front of a number copied from a phone. It is rarely saved. */
const COUNTRY_CODE = /^\+?1[\s.\p{Pd}]*(?=\(?\d{3}\)?[\s.\p{Pd}]*\d{3}[\s.\p{Pd}]*\d{4}$)/u;

/** Tells whether everything typed is somewhere in these texts and records. */
export function searchFor(query: string) {
  const trimmed = query.trim();
  const matches = searchFields(trimmed.replace(COUNTRY_CODE, ""));
  return (...places: (Text | AmsRecord)[]) =>
    !trimmed ||
    matches(
      ...places.map((place) =>
        place && typeof place === "object" ? saved(place) : searched([place]),
      ),
    );
}

/** A picker with an index and no phone numbers keeps all digits, even a leading 1. */
export function searchFields(query: string) {
  const words = fold(query.trim())
    .split(/[,;]*\s+|[,;]+$/)
    .filter(Boolean)
    .map((word) => ({
      word,
      // Part of a number, going by a digit or a dash in it.
      number: /[^\p{L}]/u.test(word) ? bare(word) : "",
    }));
  return (...found: Searched[]) =>
    words.every(({ word, number }) =>
      found.some(
        ({ text, numbers }) =>
          text.includes(word) || (number.length > 2 && numbers.includes(number)),
      ),
    );
}

/**
 * The same for one name, before it is added again. Here one match too many is better than a
 * client on file twice, so what is between the letters doesn't count: A-1 finds A1.
 */
export function searchName(query: string) {
  const finds = searchFor(query);
  const letters = bare(fold(query));
  return (...names: Text[]) =>
    finds(...names) ||
    (letters.length > 1 && names.some((name) => name && bare(fold(name)).includes(letters)));
}

/** What else people know a record by: the client's name and number, and its policies. */
export function relatedText(book: Book) {
  const accounts = new Map(
    [...(book.archivedAccounts ?? []), ...(book.accounts ?? [])].map(
      (record) => [record.id, (record as AmsRecord<"accounts">).data],
    ),
  );
  const policies = new Map(
    ((book.policies ?? []) as AmsRecord<"policies">[]).map((record) => [
      record.id,
      record.data.number,
    ]),
  );
  return (record: AmsRecord): Text[] => {
    const account = accounts.get(recordAccount(record) ?? "");
    const joined = accounts.get(account?.consolidation?.targetId ?? "");
    const { policyId, policyIds = [] } = record.data as {
      policyId?: string | null;
      policyIds?: string[];
    };
    return [
      account?.name,
      account?.phone,
      joined?.name,
      joined?.phone,
      ...[policyId, ...policyIds].map((id) => policies.get(id ?? "")),
    ];
  };
}
