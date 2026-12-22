import type { AmsData, AmsLedgerAccount } from "@openams/contracts";
import { accountNamer } from "./account-identity-model";
import type { AmsRecord, Book } from "./model";

type Journal = AmsRecord<"journals">;
/**
 * The ledger accounts, in the order of a balance sheet and then of an income statement.
 * `suggested` is the name in other accounting software until the agency gives its own,
 * and `type` the QuickBooks account type to make it with. QuickBooks wants a customer or
 * vendor on every line of an A/R or A/P account, so those are ordinary current accounts.
 */
export const LEDGER_ACCOUNTS: Record<
  AmsLedgerAccount,
  { name: string; suggested: string; type: string }
> = {
  trust_cash: {
    name: "Trust account",
    suggested: "Premium trust account",
    type: "Bank",
  },
  operating_cash: {
    name: "Operating account",
    suggested: "Operating account",
    type: "Bank",
  },
  accounts_receivable: {
    name: "Owed by clients",
    suggested: "Client premiums receivable",
    type: "Other Current Asset",
  },
  commission_receivable: {
    name: "Commission receivable",
    suggested: "Commissions receivable",
    type: "Other Current Asset",
  },
  carrier_payable: {
    name: "Owed to carriers",
    suggested: "Premiums payable to carriers",
    type: "Other Current Liability",
  },
  tax_payable: {
    name: "Premium taxes owed",
    suggested: "Premium taxes payable",
    type: "Other Current Liability",
  },
  producer_payable: {
    name: "Owed to producers",
    suggested: "Producer commissions payable",
    type: "Other Current Liability",
  },
  commission_income: {
    name: "Commission income",
    suggested: "Commission income",
    type: "Income",
  },
  fee_income: {
    name: "Fee income",
    suggested: "Agency fee income",
    type: "Income",
  },
  producer_expense: {
    name: "Producer commission",
    suggested: "Producer commissions",
    type: "Expense",
  },
};
export const ledgerAccounts = Object.keys(LEDGER_ACCOUNTS) as AmsLedgerAccount[];
const journalsOf = (book: Book) => (book.journals || []) as Journal[];

/** One bank movement, or one posting that moved no money, with everything it did. */
export interface BookEntry {
  /** The same for as long as the entry exists, so it is recognized in another file. */
  number: string;
  date: string;
  memo: string;
  /** Net debits by account; below zero a credit. They add up to nothing. */
  amounts: Partial<Record<AmsLedgerAccount, number>>;
  journals: Journal[];
}
/** 11 characters at most: QuickBooks Desktop keeps no more of a journal number. */
export function entryNumber(key: string) {
  let one = 0xdeadbeef,
    two = 0x41c6ce57;
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index);
    one = Math.imul(one ^ code, 2654435761);
    two = Math.imul(two ^ code, 1597334677);
  }
  one = Math.imul(one ^ (one >>> 16), 2246822507) ^ Math.imul(two ^ (two >>> 13), 3266489909);
  two = Math.imul(two ^ (two >>> 16), 2246822507) ^ Math.imul(one ^ (one >>> 13), 3266489909);
  const hash = 4294967296 * (2097151 & two) + (one >>> 0);
  return `AM${(hash % 36 ** 9).toString(36).toUpperCase().padStart(9, "0")}`;
}
/**
 * The ledger between two days, oldest first. A carrier pays a whole statement at once,
 * so the rows of one file that share a payment date are one entry, as on the bank
 * statement.
 */
export function bookEntries(book: Book, from: string, through: string) {
  const files = new Map(
    ((book.statements || []) as AmsRecord<"statements">[]).map((statement) => [
      statement.id,
      statement.data,
    ]),
  );
  const groups = new Map<string, Journal[]>();
  for (const journal of journalsOf(book)) {
    const { date, movementId } = journal.data;
    if (date < from || date > through) continue;
    const key = movementId
      ? `${files.get(movementId)?.sourceSha256 || movementId} ${date}`
      : journal.id;
    const group = groups.get(key);
    if (group) group.push(journal);
    else groups.set(key, [journal]);
  }
  const nameOf = accountNamer(book);
  const entries: BookEntry[] = [];
  for (const [key, journals] of groups) {
    const amounts: BookEntry["amounts"] = {};
    for (const { data } of journals)
      for (const { ledgerAccount, debitCents, creditCents } of data.entries)
        amounts[ledgerAccount] =
          (amounts[ledgerAccount] ?? 0) + debitCents - creditCents;
    // Rows that cancel each other out moved nothing.
    if (!Object.values(amounts).some(Boolean)) continue;
    const { data } = journals[0];
    const file = data.movementId && files.get(data.movementId);
    entries.push({
      number: entryNumber(key),
      date: data.date,
      memo: file
        ? `Carrier commission statement ${file.reference} · ${file.carrier}`
        : [data.description, nameOf(data.accountId)].filter(Boolean).join(" · "),
      amounts,
      journals,
    });
  }
  return entries.sort(
    (a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number),
  );
}
export const entryDebits = (entries: BookEntry[]) =>
  entries.reduce(
    (total, { amounts }) =>
      total +
      Object.values(amounts).reduce((sum, cents) => sum + Math.max(0, cents), 0),
    0,
  );

export interface AccountTotals {
  account: AmsLedgerAccount;
  /** Net debits: assets and expenses above zero, debts and income below. */
  opening: number;
  change: number;
  closing: number;
}
/** Every account with anything in it: before the days, over them and after them. */
export function accountTotals(
  book: Book,
  from: string,
  through: string,
): AccountTotals[] {
  const totals = Object.fromEntries(
    ledgerAccounts.map((account) => [
      account,
      { account, opening: 0, change: 0, closing: 0 },
    ]),
  ) as Record<AmsLedgerAccount, AccountTotals>;
  for (const { data } of journalsOf(book)) {
    if (data.date > through) continue;
    for (const { ledgerAccount, debitCents, creditCents } of data.entries) {
      const row = totals[ledgerAccount];
      const net = debitCents - creditCents;
      if (data.date < from) row.opening += net;
      else row.change += net;
      row.closing += net;
    }
  }
  return ledgerAccounts
    .map((account) => totals[account])
    .filter((row) => row.opening || row.change || row.closing);
}
const incomeAccounts: AmsLedgerAccount[] = ["commission_income", "fee_income"];
/** Accounts that grow on the credit side are shown as the amounts people expect. */
export const naturalSide = (account: AmsLedgerAccount) =>
  incomeAccounts.includes(account) || account.endsWith("_payable") ? -1 : 1;

const lastOf = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
/** The first and last day of a month, counted from the one a day is in. */
export function monthAround(day: string, step = 0) {
  const [year, month] = day.split("-").map(Number);
  const through = lastOf(year, month + step);
  return { from: `${through.slice(0, 8)}01`, through };
}
/** The day after, or before. */
export const dayAfter = (day: string, step = 1) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + step * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** What to look at before the books are closed through a day. */
export function openWork(book: Book, through: string) {
  const drafts = ((book.invoices || []) as AmsRecord<"invoices">[]).filter(
    ({ data, archivedAt }) =>
      !archivedAt && data.status === "draft" && data.issueDate <= through,
  );
  const rows = ((book.statements || []) as AmsRecord<"statements">[])
    .filter(({ data }) => data.statementDate <= through)
    .flatMap(({ data }) => data.rows)
    .filter((row) => row.status !== "posted");
  const unpaid = (
    (book.producerpay || []) as AmsRecord<"producerpay">[]
  ).filter(({ data }) => data.status === "approved" && data.date <= through);
  return { drafts: drafts.length, rows: rows.length, unpaid: unpaid.length };
}
export type ExportLog = AmsData<"accounting">["exports"][number];
/** Earlier exports that cover any of these days, and whether their days changed since. */
export function earlierExports(
  book: Book,
  log: ExportLog[],
  from: string,
  through: string,
) {
  return log
    .filter((file) => file.from <= through && file.through >= from)
    .map((file) => {
      const now = bookEntries(book, file.from, file.through);
      return {
        file,
        entries: now.length,
        changed:
          now.length !== file.entries || entryDebits(now) !== file.debitCents,
      };
    })
    .reverse();
}
