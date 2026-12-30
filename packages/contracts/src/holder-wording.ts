import type { AmsData } from "./index.js";

/*
 * What on a certificate belongs to its holder alone: their name, and any status given to
 * them. It would be wrong on anyone else's, so it never carries over by itself, neither
 * to a client's own copy nor to the next certificate staff make for the same policies.
 */

type Holder = Pick<
  AmsData<"certificates">,
  "holderName" | "holderAddress" | "holderEmail"
>;
type Field = Pick<
  AmsData<"certificatetemplates">["fields"][number],
  "pdfKey" | "label"
>;

/** Letters and digits only, so "Named Holder, Inc." and "named holder inc" compare equal. */
export const plainWords = (value: string) =>
  value
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const says = (text: string, phrase: string) =>
  Boolean(phrase) && ` ${plainWords(text)} `.includes(` ${phrase} `);
/** "riverbend commons llc" as people shorten it. A single word is too little to go by. */
const shortName = (name: string) => {
  const short = name.replace(
    /^the | (llc|l l c|inc|incorporated|corp|corporation|co|company|ltd|limited|lp|l p|llp|pllc|pc|plc)$/g,
    "",
  );
  return short.includes(" ") ? short : name;
};
/** Whether a text names this holder, their street or their email address. */
export const namesHolder = (
  text: string,
  { holderName, holderAddress, holderEmail }: Holder,
) =>
  says(text, shortName(plainWords(holderName))) ||
  says(text, plainWords(holderAddress.line1)) ||
  Boolean(
    holderEmail && text.toLowerCase().includes(holderEmail.toLowerCase()),
  );

/** Wording that gives whoever holds the certificate a status, abbreviated or not. */
const STATUS_WORDS = new RegExp(
  `\\b(${[
    "(?<!policy )holders?",
    "lien ?holders?",
    "mortgagees?",
    "lenders?",
    "loss pay(ees?|able)",
    "add(itional(ly)?|[nt]?l?)( l)?( named)? (ins(d|r|ured)s?|interests?)",
    "as (an? )?insureds?",
    "waive(rs?|d|s)?",
    "wos",
    "subrogation",
    "non ?contributory",
    "required (by|in|under)( an?| the| any)?( written)? (contracts?|agreements?)",
    "cg ?(20 ?\\d\\d|24 ?04)",
  ].join("|")})\\b`,
);
/** Whether a text gives the holder a status, such as additional insured or loss payee. */
export const saysHolderStatus = (
  text: string,
  /** The insured's own names, which are not wording about the holder. */
  insured: readonly string[],
) =>
  STATUS_WORDS.test(
    insured
      .map(plainWords)
      .filter(Boolean)
      .reduce(
        (left, name) => left.replaceAll(` ${name} `, " | "),
        ` ${plainWords(text)} `,
      ),
  );

/** Boxes that ask for one, by their name with everything but its letters left out. */
const STATUS_BOX =
  /add(itional(ly)?|[nt]?l?)(named)?(ins(d|r|ured)|interest)|subr|wvd|waiv|losspay|payee|mortgagee|lienholder|lender/;
/** Names that may ask for one. There, only a tick or a "Y" counts as a yes. */
const TICK = /addl|additional|insd|insured/;
const SHORT_ANSWER = /addl|additional|insd/;
const NO = new Set(
  ["", "n", "no", "na", "none", "nil", "not", "applicable", "0", "off", "false"],
);
/** Blank, "N", "N/A" or a dash: nothing was given. */
const declined = (answer: string) =>
  answer
    .toLowerCase()
    .replace(/\bn\s*[/.]\s*a\b\.?/g, "na")
    .split(/[\s/,;.–—-]+/)
    .every((word) => NO.has(word));
/** Whether an answer to a box about the holder's status gives them one. */
export function marksHolderStatus(
  { pdfKey, label }: Field,
  answer: string | boolean | undefined,
) {
  const name = `${pdfKey} ${label}`.toLowerCase().replace(/[^a-z]/g, "");
  if (typeof answer !== "string")
    return answer === true && (STATUS_BOX.test(name) || TICK.test(name));
  if (declined(answer)) return false;
  return (
    STATUS_BOX.test(name) ||
    (SHORT_ANSWER.test(name) && /^[a-z]{1,3}$/i.test(answer.trim()))
  );
}
