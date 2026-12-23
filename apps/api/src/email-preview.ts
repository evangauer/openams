import { convert } from "html-to-text";
import { Parser } from "htmlparser2";

const MAX_HTML = 2_000_000;
const MAX_PREVIEW = 20_000;
/** Far more than any real email has open at once, or of drawings and formulas in all. */
const MAX_OPEN = 1_000;
/** The parser also keeps a list of these, and doesn't always shorten it when they close. */
const FOREIGN = new Set([
  "svg",
  "math",
  "mi",
  "mo",
  "mn",
  "ms",
  "mtext",
  "annotation-xml",
  "foreignobject",
  "desc",
  "title",
]);
const OMITTED = "[Additional content omitted]";

/**
 * Throws when an email was made to keep the server busy: converting one takes time with
 * the square of how many elements are open. Reading it this far costs next to nothing.
 */
function checkOpen(html: string) {
  let open = 0;
  let foreign = 0;
  new Parser({
    onopentagname: (name) => {
      if (FOREIGN.has(name)) foreign++;
      if (++open > MAX_OPEN || foreign > MAX_OPEN)
        throw new Error("Too many open elements to convert.");
    },
    onclosetag: () => {
      open--;
    },
  }).end(html);
}

/** Everything an email says, as plain text. */
export function emailText(mail: { text?: string; html?: string | false }) {
  let text = mail.text?.trim() ? mail.text : "";
  let shortened = false;
  // Some multipart HTML-only messages have no generated `mail.text`, even
  // when MailParser's skipHtmlToText option is false.
  if (!text && mail.html) {
    shortened = mail.html.length > MAX_HTML;
    try {
      const html = mail.html.slice(0, MAX_HTML);
      checkOpen(html);
      text = convert(html, {
        wordwrap: false,
        limits: {
          maxInputLength: MAX_HTML,
          maxDepth: 100,
          maxChildNodes: 5000,
          maxBaseElements: 100,
          ellipsis: OMITTED,
        },
        selectors: [
          { selector: "img", format: "skip" },
          { selector: "script", format: "skip" },
          { selector: "style", format: "skip" },
        ],
      });
      shortened ||= text.includes(OMITTED);
    } catch {
      // Preview conversion must not discard the original or its attachments.
      // The UI directs staff to the original whenever no preview is available.
      return { text: "", shortened: false };
    }
  }
  return { text, shortened };
}
/** Plain text only. Original MIME bytes remain the authoritative source. */
export function emailPreview(mail: Parameters<typeof emailText>[0]) {
  const { text, shortened } = emailText(mail);
  return {
    body: text.slice(0, MAX_PREVIEW).replace(/[\uD800-\uDBFF]$/, ""),
    bodyTruncated: shortened || text.length > MAX_PREVIEW,
  };
}
