import { useMemo, type ComponentProps } from "react";
import { canonicalIds } from "./account-identity-model";
import type { AmsRecord, Book } from "./model";

// Read one span of digits connected by phone punctuation. Notes such as "(9-5)"
// or " - 24/7" start outside that span.
const NUMBER = /(?:\+\d+|1[ .-]\d+|\d{2,})(?:[ .-]\d+)*/;
const DOMESTIC = /^(?:\+?1[ .-]?)?\d{3}[ .-]?\d{3}[ .-]?\d{4}(?= |$)/;
const LOCAL = /^\d{3}[ .-]?\d{4}(?=$| \d{1,2}$)/;
const INTERNATIONAL = /^(?:\+[2-9]\d{7,14}|0\d{9,12})$/;
const FINAL_GROUP = /\d{3}$|(?:[ .-]\d{2}){3}$/;
const EXTENSION = /^[ ,;(]*(?:extension|ext|x|#)[ .:=#]*(\d{1,6})(?!\d)/i;

export function dial(text: string) {
  if (!text) return;
  const source = text
    .replace(/\p{Pd}/gu, "-")
    // The zero in +44 (0)20 is only for calls inside that country.
    .replace(/(\+\d{1,3} ?)\(0\)/g, "$1")
    .replace(/\((\d{2,4})\)(?=[ ./-]*\d)/g, "$1")
    .replace(/[ \t\u00a0\u202f]+/g, " ")
    .replace(/\b(\d{3}) ?\/ ?(?=\d{3}[ .-]?\d{4}\b)/g, "$1-");
  const match = NUMBER.exec(source);
  if (!match) return;
  // Never restart in the middle of a number, even if the last seven digits fit.
  const [value] = match;
  const domestic = value.match(DOMESTIC)?.[0] ?? value.match(LOCAL)?.[0];
  const number = domestic ?? value;
  const digits = number.replace(/[^\d+]/g, "");
  // Other formats need a country or trunk prefix. Only accept a short final
  // group in a series of pairs, so an isolated suffix stays out of the link.
  if (!domestic && (!INTERNATIONAL.test(digits) || !FINAL_GROUP.test(number))) return;
  const rest = source.slice(match.index + number.length);
  // A saved dialer pause must end in a short extension, never another number or hours.
  const [, extension] = rest.match(EXTENSION) ?? rest.match(/^,(\d{1,6})\s*$/) ?? [];
  if (!extension && /^(?:[a-z]|[:/]\d)/i.test(rest)) return;
  return `tel:${digits}${extension ? `,${extension}` : ""}`;
}

/** A phone number to tap. */
export function PhoneLink({
  number,
  children = number,
  ...link
}: ComponentProps<"a"> & { number: string }) {
  const href = dial(number);
  return href ? (
    <a {...link} href={href}>
      {children}
    </a>
  ) : (
    children
  );
}

/** Who to call at a client and on what number: the client's own, or else the main contact's. */
export function clientNumber(book: Book, account: AmsRecord<"accounts">) {
  const { name, phone } = account.data;
  if (dial(phone)) return { name, number: phone };
  if (!book.contacts?.length) return;
  const canonical = canonicalIds(book);
  const id = canonical(account.id);
  let fallback: { name: string; number: string } | undefined;
  for (const { archivedAt, data } of book.contacts as AmsRecord<"contacts">[]) {
    if (archivedAt || canonical(data.accountId) !== id) continue;
    const number = [data.phone, data.mobile].find((value) => dial(value));
    if (!number) continue;
    if (data.primary) return { name: data.name, number };
    fallback ??= { name: data.name, number };
  }
  return fallback;
}

/** Who a record is about, in one tap each: their page, and the number to call. */
export function ClientLine({
  account,
  book,
  open,
}: {
  account: AmsRecord<"accounts">;
  book: Book;
  open: (record: AmsRecord) => void;
}) {
  const call = useMemo(() => clientNumber(book, account), [book, account]);
  return (
    <span className="client-line">
      <button
        type="button"
        className="agency-text-link"
        onClick={() => open(account)}
      >
        {account.data.name}
      </button>
      {call && (
        <PhoneLink number={call.number} className="agency-text-link">
          {call.number}
          {call.name !== account.data.name && ` · ${call.name}`}
        </PhoneLink>
      )}
    </span>
  );
}
