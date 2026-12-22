"use client";
import { useMemo, useState } from "react";
import { ArrowDownToLine, Lock, LockOpen } from "lucide-react";
import type { AmsLedgerAccount } from "@openams/contracts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAccountCommand } from "./account-command";
import { download, exportRows } from "./csv-export";
import {
  LEDGER_ACCOUNTS,
  accountTotals,
  bookEntries,
  dayAfter,
  earlierExports,
  entryDebits,
  ledgerAccounts,
  monthAround,
  naturalSide,
  openWork,
  type BookEntry,
} from "./ledger-model";
import {
  dateLabel,
  money,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import { ErrorNote } from "./payment-dialog";
import { Choice } from "./picker";
import { accountingOf, memberName } from "./producer-model";
import {
  QUICKBOOKS,
  accountName,
  nameProblem,
  quickBooksFiles,
  type ExportFile,
  type QuickBooksFormat,
} from "./quickbooks-export";
import { useRowWindow } from "./row-window";
import "./financials.css";

interface Page {
  book: Book;
  session: AgencySession;
  open: (record: AmsRecord) => void;
  navigate: (path: string) => void;
  saved: (records: AmsRecord[]) => void;
}
type Period = { from: string; through: string };
const monthName = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
/** A whole month by its name, or the days. */
const periodName = ({ from, through }: Period) => {
  const month = monthAround(from);
  return month.from === from && month.through === through
    ? monthName(from)
    : `${dateLabel(from)} to ${dateLabel(through)}`;
};
const accountingRef = (book: Book) => {
  const current = accountingOf(book);
  return current && { recordId: current.id, expectedVersion: current.version };
};

/** A month of the ledger: what the bank should show, closing it and exporting it. */
export function Books(page: Page) {
  const { book, session } = page;
  const day = today(session.timeZone);
  // The first month still open is the one to work on, until it is this month.
  const [period, setPeriod] = useState<Period>(() => {
    const closed = accountingOf(book)?.data.closedThrough;
    const last = monthAround(day, -1);
    return closed && closed >= last.through ? monthAround(day) : last;
  });
  const { from, through } = period;
  const valid = from <= through;
  const entries = useMemo(
    () => (valid ? bookEntries(book, from, through) : []),
    [book, from, through, valid],
  );
  const totals = useMemo(
    () => (valid ? accountTotals(book, from, through) : []),
    [book, from, through, valid],
  );
  const canWrite = session.writableKinds.includes("accounting");
  const set = (change: Partial<Period>) =>
    setPeriod((previous) => ({ ...previous, ...change }));
  return (
    <div className="fin">
      <div className="fin-actions">
        <label className="fin-date">
          <span>From</span>
          <input
            type="date"
            value={from}
            onChange={(event) =>
              event.target.value && set({ from: event.target.value })
            }
          />
        </label>
        <label className="fin-date">
          <span>Through</span>
          <input
            type="date"
            value={through}
            onChange={(event) =>
              event.target.value && set({ through: event.target.value })
            }
          />
        </label>
        <button
          className="agency-button"
          onClick={() => setPeriod(monthAround(from, -1))}
        >
          Month before
        </button>
        <button
          className="agency-button"
          disabled={from >= monthAround(day).from}
          onClick={() => setPeriod(monthAround(from, 1))}
        >
          Month after
        </button>
      </div>
      {!valid && (
        <p className="fin-problem" role="alert">
          The first day is after the last one.
        </p>
      )}
      <section className="agency-panel">
        <div className="agency-section-heading">
          <div>
            <h2>{periodName(period)}</h2>
            <p>
              Everything posted here with a date in these days. Opening balances
              from before OpenAMS are not in it.
            </p>
          </div>
        </div>
        {totals.length ? (
          <div className="agency-table-scroll">
            <table data-narrow="stack">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="fin-number">Before</th>
                  <th className="fin-number">Change</th>
                  <th className="fin-number">After</th>
                </tr>
              </thead>
              <tbody>
                {totals.map(({ account, opening, change, closing }) => {
                  const side = naturalSide(account);
                  return (
                    <tr key={account}>
                      <td>{LEDGER_ACCOUNTS[account].name}</td>
                      <td className="fin-number" data-label="Before">
                        {money(side * opening || 0)}
                      </td>
                      <td className="fin-number" data-label="Change">
                        {money(side * change || 0)}
                      </td>
                      <td className="fin-number" data-label="After">
                        {money(side * closing || 0)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="agency-form-note fin-empty">
            Nothing is posted through {dateLabel(through)}.
          </p>
        )}
      </section>
      <Bank {...page} entries={entries} period={period} totals={totals} />
      <Close {...page} through={through} canWrite={canWrite} day={day} />
      {valid && (
        <Export
          key={`${from} ${through}`}
          {...page}
          entries={entries}
          period={period}
          canWrite={canWrite}
          day={day}
        />
      )}
    </div>
  );
}

/** Each deposit and withdrawal, to tick off against the bank statement. */
function Bank({
  entries,
  period,
  totals,
  open,
}: Page & {
  entries: BookEntry[];
  period: Period;
  totals: ReturnType<typeof accountTotals>;
}) {
  const [account, setAccount] = useState<AmsLedgerAccount>("trust_cash");
  const moves = entries.filter((entry) => entry.amounts[account]);
  const rows = useRowWindow(moves);
  const balance = totals.find((row) => row.account === account);
  return (
    <section className="agency-panel">
      <div className="agency-section-heading">
        <div>
          <h2 id="books-bank">Bank activity</h2>
          <p>
            One line for each deposit or withdrawal, as the bank shows it. A
            check can clear later than it was recorded.
          </p>
        </div>
        {!!moves.length && (
          <button
            onClick={() =>
              exportRows(
                [
                  ["Date", "What", "Amount"],
                  ...moves.map((entry) => [
                    entry.date,
                    entry.memo,
                    entry.amounts[account]! / 100,
                  ]),
                ],
                `${account.replace("_cash", "")}-account-${period.from}-to-${period.through}.csv`,
              )
            }
          >
            <ArrowDownToLine size={14} /> CSV
          </button>
        )}
      </div>
      <div className="fin-pad">
        <Choice
          labelledBy="books-bank"
          value={account}
          options={[
            { id: "trust_cash", label: "Trust account" },
            { id: "operating_cash", label: "Operating account" },
          ]}
          onChange={(id) => setAccount(id as AmsLedgerAccount)}
        />
      </div>
      {moves.length ? (
        <div className="agency-table-scroll">
          <table data-narrow="stack">
            <thead>
              <tr>
                <th>Date</th>
                <th>What</th>
                <th className="fin-number">Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.shown.map((entry) => (
                <tr key={entry.number}>
                  <td>{dateLabel(entry.date)}</td>
                  <td data-label="What">
                    <button
                      className="agency-text-link"
                      onClick={() => open(entry.journals[0])}
                    >
                      {entry.memo}
                    </button>
                    {entry.journals.length > 1 && (
                      <small>{entry.journals.length} postings</small>
                    )}
                  </td>
                  <td className="fin-number" data-label="Amount">
                    {money(entry.amounts[account]!)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.more}
        </div>
      ) : (
        <p className="agency-form-note fin-empty">
          No money moved in this account in these days.
        </p>
      )}
      {balance && (
        <div className="fin-total">
          <span>
            Balance on {dateLabel(period.through)}
            <small>
              {money(balance.opening)} before, {money(balance.change)} in these
              days
            </small>
          </span>
          <strong>{money(balance.closing)}</strong>
        </div>
      )}
    </section>
  );
}

function Close({
  book,
  session,
  saved,
  navigate,
  through,
  canWrite,
  day,
}: Page & { through: string; canWrite: boolean; day: string }) {
  const settings = accountingOf(book)?.data;
  const closed = settings?.closedThrough ?? null;
  const [reopening, setReopening] = useState(false);
  const mutation = useAccountCommand(saved);
  const work = openWork(book, through);
  const already = !!closed && through <= closed;
  const early = through >= day;
  const left = [
    work.drafts && {
      text: `${work.drafts} draft ${work.drafts === 1 ? "invoice" : "invoices"} dated by then`,
      path: "invoices",
    },
    work.rows && {
      text: `${work.rows} carrier statement ${work.rows === 1 ? "row" : "rows"} not posted`,
      path: "statements",
    },
    work.unpaid && {
      text: `${work.unpaid} producer ${work.unpaid === 1 ? "statement" : "statements"} approved but not paid`,
      path: "financials/producers",
    },
  ].filter((item) => !!item);
  const last = settings?.closes.at(-1);
  return (
    <section className="agency-panel">
      <div className="agency-section-heading">
        <div>
          <h2>
            {closed
              ? `Closed through ${dateLabel(closed)}`
              : "The books are open"}
          </h2>
          <p>
            {closed ? "Nothing" : "Once a month is closed, nothing"} can be
            posted, changed or taken back on its days. A correction is dated
            later instead, so the month you reported stays as it was.
            {last &&
              ` Last ${last.action === "close" ? "closed" : "reopened"} by ${memberName(session.members, last.by)} on ${dateLabel(last.at.slice(0, 10))}${last.reason ? `: ${last.reason}` : ""}.`}
          </p>
        </div>
        {closed && ["admin", "manager"].includes(session.actor.role) && (
          <button onClick={() => setReopening(true)}>
            <LockOpen size={14} /> Reopen
          </button>
        )}
      </div>
      {!already && canWrite && (
        <div className="fin-pad">
          {!!left.length && (
            <ul className="fin-list">
              {left.map((item) => (
                <li key={item.path}>
                  <button
                    className="agency-text-link"
                    onClick={() => navigate(item.path)}
                  >
                    {item.text}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p>
            {early
              ? "You can close through a day once it has passed."
              : left.length
                ? "You can close anyway. What is posted later needs a later date."
                : "Compare the trust balance with your bank statement first."}
          </p>
          <button
            className="agency-button"
            disabled={early || mutation.busy}
            onClick={() =>
              void mutation.run(() => ({
                id: crypto.randomUUID(),
                kind: "accounting",
                action: "accounting.close",
                ...accountingRef(book),
                data: { through },
                reason: "",
              }))
            }
          >
            <Lock size={15} />{" "}
            {mutation.busy
              ? "Closing…"
              : mutation.uncertain
                ? "Retry closing"
                : `Close through ${dateLabel(through)}`}
          </button>
          <ErrorNote mutation={mutation} />
        </div>
      )}
      {reopening && closed && (
        <ReopenDialog
          book={book}
          closed={closed}
          saved={saved}
          close={() => setReopening(false)}
        />
      )}
    </section>
  );
}
function ReopenDialog({
  book,
  closed,
  saved,
  close,
}: Pick<Page, "book" | "saved"> & { closed: string; close: () => void }) {
  // As it was before the last close.
  const [through, setThrough] = useState(
    () =>
      accountingOf(book)
        ?.data.closes.filter(
          (one) =>
            one.action === "close" && !!one.through && one.through < closed,
        )
        .at(-1)?.through ?? "",
  );
  const [reason, setReason] = useState("");
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  async function save() {
    if (
      await mutation.run(() => ({
        id: crypto.randomUUID(),
        kind: "accounting",
        action: "accounting.reopen",
        ...accountingRef(book),
        data: { through: through || null },
        reason,
      }))
    )
      close();
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !locked) close();
      }}
    >
      <DialogContent
        className="agency-dialog"
        data-brand="openams"
        showClose={!locked}
      >
        <DialogHeader>
          <DialogTitle>Reopen the books</DialogTitle>
          <DialogDescription>
            They are closed through {dateLabel(closed)}. If those days were
            already exported or reported, tell whoever keeps the agency’s books.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={locked} className="agency-form-grid">
            <label className="agency-field">
              <span>Keep closed through</span>
              <input
                type="date"
                max={dayAfter(closed, -1)}
                value={through}
                onChange={(event) => setThrough(event.target.value)}
              />
              <small>Leave it empty to open every day.</small>
            </label>
            <label className="agency-field agency-span">
              <span>Reason</span>
              <textarea
                required
                rows={2}
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          </fieldset>
          <ErrorNote mutation={mutation} />
          <footer className="agency-form-footer">
            <button
              type="button"
              className="agency-button"
              disabled={locked}
              onClick={close}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="agency-button primary"
              disabled={mutation.busy}
            >
              {mutation.busy
                ? "Saving…"
                : mutation.uncertain
                  ? "Retry same save"
                  : "Reopen"}
            </button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Export({
  book,
  session,
  saved,
  entries,
  period,
  canWrite,
  day,
}: Page & {
  entries: BookEntry[];
  period: Period;
  canWrite: boolean;
  day: string;
}) {
  const { from, through } = period;
  const settings = accountingOf(book)?.data;
  const log = useMemo(() => settings?.exports ?? [], [settings]);
  const [format, setFormat] = useState<QuickBooksFormat>(
    log.at(-1)?.format ?? "quickbooks_online",
  );
  const [files, setFiles] = useState<ExportFile[]>([]);
  const mutation = useAccountCommand(saved);
  const names = settings?.accountNames ?? {};
  const used = ledgerAccounts.filter((account) =>
    entries.some((entry) => entry.amounts[account]),
  );
  const earlier = useMemo(
    () => earlierExports(book, log, from, through),
    [book, log, from, through],
  );
  const problem = nameProblem(format, names, used);
  const open = !settings?.closedThrough || settings.closedThrough < through;
  const debits = entryDebits(entries);
  const save = (file: ExportFile) => download(file.text, file.name, file.type);
  async function run() {
    const made = quickBooksFiles(format, entries, names, from, through);
    const ok = await mutation.run(() => ({
      id: crypto.randomUUID(),
      kind: "accounting",
      action: "accounting.export",
      ...accountingRef(book),
      data: {
        format,
        from,
        through,
        entries: entries.length,
        debitCents: debits,
      },
      reason: "",
    }));
    if (!ok) return;
    setFiles(made);
    if (made.length === 1) save(made[0]);
  }
  return (
    <section className="agency-panel">
      <div className="agency-section-heading">
        <div>
          <h2 id="books-export">QuickBooks export</h2>
          <p>
            Journal entries for {periodName(period)}, one for each bank movement
            or posting, to import into QuickBooks. Nothing is sent: you download
            a file and import it yourself.
          </p>
        </div>
      </div>
      <div className="fin-pad">
        <Choice
          labelledBy="books-export"
          value={format}
          options={Object.entries(QUICKBOOKS).map(([id, label]) => ({
            id,
            label,
          }))}
          onChange={(id) => {
            setFormat(id as QuickBooksFormat);
            setFiles([]);
          }}
        />
        {earlier.map(({ file, entries: count, changed }) => (
          <div className="fin-warning" key={file.at} role="status">
            <strong>
              {dateLabel(file.from)} to {dateLabel(file.through)} was exported
              for {QUICKBOOKS[file.format]} on {dateLabel(file.at.slice(0, 10))}
              .
            </strong>
            <span>
              {changed
                ? `Those days changed since: ${file.entries} ${file.entries === 1 ? "entry" : "entries"} of ${money(file.debitCents)} then, ${count} now. If that file was imported, correct or remove its entries in QuickBooks before you import them again.`
                : "Importing the same days twice records them twice."}
            </span>
          </div>
        ))}
        {open && !!entries.length && (
          <p>
            {through >= day ? "These days aren’t over" : "These days are open"},
            so what is in the file can still change. Close them first to keep
            both books the same.
          </p>
        )}
        {!!entries.length && canWrite && (
          <button
            className="agency-button primary"
            disabled={mutation.busy || !!problem}
            onClick={() => void run()}
          >
            <ArrowDownToLine size={15} />{" "}
            {mutation.busy
              ? "Preparing…"
              : mutation.uncertain
                ? "Retry export"
                : `Export ${entries.length.toLocaleString("en-US")} ${entries.length === 1 ? "entry" : "entries"} · ${money(debits)}`}
          </button>
        )}
        {!entries.length && <p>Nothing was posted in these days.</p>}
        {problem && (
          <p className="fin-problem" role="alert">
            {problem}
          </p>
        )}
        <ErrorNote mutation={mutation} />
        {!!files.length && (
          <div className="fin-files" role="status">
            <strong>
              {files.length === 1
                ? "Your file is downloaded."
                : `QuickBooks Online takes fewer than 1,000 rows at a time, so there are ${files.length} files. Download and import each one once.`}
            </strong>
            {files.map((file) => (
              <button
                key={file.name}
                className="agency-text-link"
                onClick={() => save(file)}
              >
                {file.name} · {file.entries}{" "}
                {file.entries === 1 ? "entry" : "entries"}
              </button>
            ))}
            <span>
              {format === "quickbooks_online"
                ? "In QuickBooks Online, turn account numbers off, then choose Settings, Import data, Journal entries. Dates are month/day/year. The accounts below have to exist first. An entry keeps its number, so with “Warn if duplicate journal number is used” on, QuickBooks can refuse one it already has."
                : "In QuickBooks Desktop, back up the company file, then import the IIF file. The accounts below have to exist first: Desktop makes a bank account out of any name it doesn’t know."}{" "}
              Try it in a test company before your real one.
            </span>
          </div>
        )}
      </div>
      <AccountNames
        key={accountingOf(book)?.version ?? "new"}
        book={book}
        saved={saved}
        canWrite={canWrite && session.writableKinds.includes("accounting")}
      />
    </section>
  );
}
function AccountNames({
  book,
  saved,
  canWrite,
}: Pick<Page, "book" | "saved"> & { canWrite: boolean }) {
  const current = accountingOf(book)?.data.accountNames ?? {};
  const [names, setNames] = useState<Partial<Record<AmsLedgerAccount, string>>>(
    () =>
      Object.fromEntries(
        ledgerAccounts.map((account) => [account, accountName(current, account)]),
      ),
  );
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  const changed = ledgerAccounts.some(
    (account) =>
      accountName(names, account) !== accountName(current, account),
  );
  return (
    <details className="fin-names">
      <summary>Account names in QuickBooks</summary>
      <p>
        Type each name exactly as in your chart of accounts. For a subaccount,
        write Parent:Subaccount. The types are what we suggest for new accounts:
        QuickBooks asks for a customer or vendor on every line of an Accounts
        Receivable or Accounts Payable account, and this file has none.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void mutation.run(() => ({
            id: crypto.randomUUID(),
            kind: "accounting",
            action: "accounting.configure",
            ...accountingRef(book),
            data: {
              accountNames: Object.fromEntries(
                ledgerAccounts
                  .filter(
                    (account) =>
                      accountName(names, account) !==
                      LEDGER_ACCOUNTS[account].suggested,
                  )
                  .map((account) => [account, names[account]!.trim()]),
              ),
            },
            reason: "",
          }));
        }}
      >
        <fieldset disabled={!canWrite || locked}>
          {ledgerAccounts.map((account) => (
            <label key={account} className="agency-field">
              <span>
                {LEDGER_ACCOUNTS[account].name}
                <small>{LEDGER_ACCOUNTS[account].type}</small>
              </span>
              <input
                maxLength={100}
                placeholder={LEDGER_ACCOUNTS[account].suggested}
                value={names[account] ?? ""}
                onChange={(event) =>
                  setNames((previous) => ({
                    ...previous,
                    [account]: event.target.value,
                  }))
                }
              />
            </label>
          ))}
        </fieldset>
        <ErrorNote mutation={mutation} />
        {canWrite && (
          <button
            className="agency-button"
            disabled={mutation.busy || (!changed && !mutation.uncertain)}
          >
            {mutation.busy
              ? "Saving…"
              : mutation.uncertain
                ? "Retry same save"
                : "Save names"}
          </button>
        )}
      </form>
    </details>
  );
}
