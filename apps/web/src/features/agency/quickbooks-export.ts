import type { AmsLedgerAccount } from "@openams/contracts";
import {
  LEDGER_ACCOUNTS,
  ledgerAccounts,
  type BookEntry,
  type ExportLog,
} from "./ledger-model";

/**
 * Journal entries as the files QuickBooks imports. Both layouts follow Intuit's public
 * help pages: "Import journal entries in QuickBooks Online" and the IIF import kit for
 * QuickBooks Desktop.
 */
export type QuickBooksFormat = ExportLog["format"];
export const QUICKBOOKS = {
  quickbooks_online: "QuickBooks Online",
  quickbooks_desktop: "QuickBooks Desktop",
} as const satisfies Record<QuickBooksFormat, string>;
/** QuickBooks Online takes files of fewer than 1,000 rows, headings included. */
const ONLINE_ROWS = 990;
/** The longest account name QuickBooks Desktop keeps, for each level of a subaccount. */
const DESKTOP_NAME = 31;

type Names = Partial<Record<AmsLedgerAccount, string>>;
export const accountName = (names: Names, account: AmsLedgerAccount) =>
  names[account]?.trim() || LEDGER_ACCOUNTS[account].suggested;
export interface ExportFile {
  name: string;
  type: string;
  text: string;
  entries: number;
}

/** Desktop reads plain ASCII only, and neither format allows a break inside a value. */
export const plain = (text: string) =>
  text
    .replace(/[·–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .replace(/[^ -~]/g, "?")
    .trim();
const usDate = (day: string) =>
  `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`;
const amount = (cents: number) =>
  `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
/** An entry's lines, debits first, as QuickBooks lists them. */
const linesOf = ({ amounts }: BookEntry) =>
  ledgerAccounts
    .flatMap((account) =>
      amounts[account] ? [{ account, cents: amounts[account] }] : [],
    )
    .sort((a, b) => Number(b.cents > 0) - Number(a.cents > 0));

function onlineFiles(entries: BookEntry[], names: Names) {
  const quoted = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const header = [
    "Journal No.",
    "Journal Date",
    "Account Name",
    "Debits",
    "Credits",
    "Journal/Description",
  ];
  const files: { rows: string[][]; entries: number }[] = [];
  for (const entry of entries) {
    const rows = linesOf(entry).map(({ account, cents }) => [
      entry.number,
      usDate(entry.date),
      plain(accountName(names, account)),
      cents > 0 ? amount(cents) : "",
      cents < 0 ? amount(-cents) : "",
      plain(entry.memo).slice(0, 500),
    ]);
    // An entry has to balance inside its own file.
    let file = files.at(-1);
    if (!file || file.rows.length + rows.length > ONLINE_ROWS)
      files.push((file = { rows: [], entries: 0 }));
    file.rows.push(...rows);
    file.entries += 1;
  }
  return files.map(({ rows, entries: count }) => ({
    entries: count,
    text: [header, ...rows]
      .map((row) => row.map(quoted).join(","))
      .join("\r\n")
      .concat("\r\n"),
  }));
}
function desktopFile(entries: BookEntry[], names: Names) {
  const columns = ["TRNSTYPE", "DATE", "ACCNT", "AMOUNT", "DOCNUM", "MEMO"];
  const rows = [
    ["!TRNS", ...columns],
    ["!SPL", ...columns],
    ["!ENDTRNS"],
  ];
  for (const entry of entries) {
    linesOf(entry).forEach(({ account, cents }, index) =>
      rows.push([
        index ? "SPL" : "TRNS",
        "GENERAL JOURNAL",
        usDate(entry.date),
        plain(accountName(names, account)),
        amount(cents),
        entry.number,
        // A quotation mark would begin a quoted value.
        plain(entry.memo).replaceAll('"', "'").slice(0, 500),
      ]),
    );
    rows.push(["ENDTRNS"]);
  }
  return rows.map((row) => row.join("\t")).join("\r\n").concat("\r\n");
}
export function quickBooksFiles(
  format: QuickBooksFormat,
  entries: BookEntry[],
  names: Names,
  from: string,
  through: string,
): ExportFile[] {
  if (!entries.length) return [];
  const base = `openams-journal-${from}-to-${through}`;
  if (format === "quickbooks_desktop")
    return [
      {
        name: `${base}.iif`,
        type: "text/plain;charset=us-ascii",
        text: desktopFile(entries, names),
        entries: entries.length,
      },
    ];
  const files = onlineFiles(entries, names);
  return files.map((file, index) => ({
    ...file,
    name: `${base}${files.length > 1 ? `-${index + 1}-of-${files.length}` : ""}.csv`,
    type: "text/csv;charset=utf-8",
  }));
}
/** Why QuickBooks would not find these accounts by name, or nothing. */
export function nameProblem(
  format: QuickBooksFormat,
  names: Names,
  used: AmsLedgerAccount[],
) {
  const long =
    format === "quickbooks_desktop" &&
    used
      .map((account) => accountName(names, account))
      .find((name) =>
        name.split(":").some((part) => part.trim().length > DESKTOP_NAME),
      );
  return long
    ? `QuickBooks Desktop keeps ${DESKTOP_NAME} characters of an account name. Shorten “${long}”.`
    : "";
}
