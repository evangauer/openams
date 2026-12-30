import type { ComponentProps } from "react";
import { sameAccount } from "./account-identity-model";
import type { AmsRecord, Book } from "./model";

/** Whole numbers, the surest first. What stands next to one is not in it. */
const NUMBERS = [
  // From abroad, by the country code.
  /\+(?!1)\d[\d\s().-]{6,}\d/,
  // From here, with the area code.
  /(?<!\d)(?:\+?1[\s.-]*)?\(?\d{3}\)?[\s./-]*\d{3}[\s.-]*\d{4}(?!\d)/,
  // Of another length, when nothing else is written there.
  /^(?:[\s().-]*\d){10,13}$/,
  // Without the area code.
  /(?<!\d)\d{3}[\s.-]?\d{4}(?!\d)/,
];
const EXTENSION = /^[\s,;(]*(?:extension|ext|x|#)[\s.:]*(\d{1,6})/i;

/**
 * What dials a number the way someone typed it: the first number in the text, then its
 * extension after a pause. Nothing when there is no whole number in it.
 */
export function dial(text: string) {
  for (const pattern of NUMBERS) {
    const [number] = text.match(pattern) ?? [];
    if (!number) continue;
    const [, extension] =
      text.slice(text.indexOf(number) + number.length).match(EXTENSION) ?? [];
    // The zero in +44 (0)20 is only for calls inside that country.
    const digits = number.replace("(0)", "").replace(/[^\d+]/g, "");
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
  const people = ((book.contacts || []) as AmsRecord<"contacts">[])
    .filter(
      (record) =>
        !record.archivedAt &&
        sameAccount(book, record.data.accountId, account.id),
    )
    .sort((a, b) => Number(b.data.primary) - Number(a.data.primary));
  return [account, ...people]
    .flatMap(({ data }) => [
      { name: data.name, number: data.phone },
      { name: data.name, number: "mobile" in data ? data.mobile : "" },
    ])
    .find(({ number }) => dial(number));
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
  const call = clientNumber(book, account);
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
