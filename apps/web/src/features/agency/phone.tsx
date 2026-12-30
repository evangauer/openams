import { useMemo, type ComponentProps } from "react";
import { canonicalIds } from "./account-identity-model";
import type { AmsRecord, Book } from "./model";

// A number can span spaces, but a new line, a second + or a label starts another one.
const NUMBER = /\+?\(?\d[\d ().-]*\d/g;
const DOMESTIC = /^(?:\+?1[ .-]*)?\(?\d{3}\)?[ .-]*\d{3}[ .-]*\d{4}$/;
const LOCAL = /^\d{3}[ .-]?\d{4}$/;
const EXTENSION = /^[ ,;(]*(?:extension|ext|x|#)[ .:]*(\d{1,6})(?!\d)/i;

/** Where two numbers share a space, split only at a recognizable boundary. */
function firstNumber(value: string) {
  for (const { index } of value.matchAll(/ +/g)) {
    const first = value.slice(0, index);
    const second = value.slice(index).trim();
    if (DOMESTIC.test(first) && (DOMESTIC.test(second) || LOCAL.test(second)))
      return first;
    if (LOCAL.test(first) && /^\d{1,2}$/.test(second)) return first;
  }
  return value;
}

/** Read numbers in order. Never dial a local seven-digit fragment of a longer number. */
export function dial(text: string) {
  if (!text) return;
  const source = text
    .replace(/[\t\u00a0\u202f]/g, " ")
    .replace(/\b(\d{3})\/(?=\d{3}[ .-]?\d{4}\b)/g, "$1-")
    // Keep hours beside a phone number out of the digits.
    .replace(/\b\d{1,2}(?::\d{2}(?: *[ap]m)?| *[ap]m)\b/gi, ",")
    .replace(/\b(?:after|before|until) +\d{1,2}\b|\b\d{1,2} +to +\d{1,2}\b/gi, ",");
  for (const { 0: value, index } of source.matchAll(NUMBER)) {
    const number = firstNumber(value);
    // The zero in +44 (0)20 is only for calls inside that country.
    const digits = (number.startsWith("+") ? number.replace("(0)", "") : number)
      .replace(/[^\d+]/g, "");
    if (digits.length < 7) continue;
    if (
      !LOCAL.test(number) &&
      !DOMESTIC.test(number) &&
      !/^\+[2-9]\d{7,14}$/.test(digits) &&
      !/^\d{10,13}$/.test(digits)
    ) return;
    const [, extension] = source.slice(index + number.length).match(EXTENSION) ?? [];
    return `tel:${digits}${extension ? `,${extension}` : ""}`;
  }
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
