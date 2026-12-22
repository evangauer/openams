"use client";
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Percent,
  Printer,
  Trash2,
} from "lucide-react";
import type { AmsData } from "@openams/contracts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAccountCommand } from "./account-command";
import { accountNamer } from "./account-identity-model";
import { exportRows } from "./csv-export";
import { Tiles } from "./financials";
import {
  dateLabel,
  human,
  money,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import { ErrorNote } from "./payment-dialog";
import {
  accountingOf,
  balanceCsv,
  lineParts,
  memberName,
  paySets,
  percent,
  producerBalances,
  producerTotals,
  rateText,
  statementCsv,
  statementNumber,
  statementsOf,
  type PayLine,
  type ProducerBalance,
  type ProducerStatement,
} from "./producer-model";
import { useRowWindow } from "./row-window";
import "./financials.css";

type Saved = (records: AmsRecord[]) => void;
interface Page {
  book: Book;
  session: AgencySession;
  navigate: (path: string) => void;
  open: (record: AmsRecord) => void;
  saved: Saved;
}
const HOME = "financials/producers";
const statusText = {
  approved: "Not paid yet",
  paid: "Paid",
  void: "Void",
};

/** What each producer has earned, their statements and their rates. */
export function ProducerPay({
  route = [],
  ...page
}: Page & { route?: string[] }) {
  const { book, session, navigate } = page;
  const [through, setThrough] = useState(() => today(session.timeZone));
  const balances = useMemo(
    () => producerBalances(book, session.members, through),
    [book, session.members, through],
  );
  const [first, id] = route;
  if (first === "statement") {
    const statement = statementsOf(book).find((record) => record.id === id);
    return (
      <Sheet back={() => navigate(HOME)}>
        {statement ? (
          <Statement key={statement.version} {...page} statement={statement} />
        ) : (
          <p className="agency-form-note">This statement isn’t here.</p>
        )}
      </Sheet>
    );
  }
  if (first) {
    const balance = balances.find((one) => one.producerId === first);
    return (
      <Sheet back={() => navigate(HOME)}>
        {balance?.lines.length ? (
          <Review
            {...page}
            balance={balance}
            through={through}
            setThrough={setThrough}
          />
        ) : (
          <>
            <Through through={through} set={setThrough} session={session} />
            <p className="agency-form-note">
              Nothing is owed for money received up to {dateLabel(through)}.
            </p>
          </>
        )}
      </Sheet>
    );
  }
  return (
    <Overview
      {...page}
      balances={balances}
      through={through}
      setThrough={setThrough}
    />
  );
}
function Sheet({ back, children }: { back: () => void; children: ReactNode }) {
  return (
    <div className="fin">
      <button className="fin-back" onClick={back}>
        <ArrowLeft size={14} /> Producer pay
      </button>
      {children}
    </div>
  );
}
function Through({
  through,
  set,
  session,
}: {
  through: string;
  set: (day: string) => void;
  session: AgencySession;
}) {
  return (
    <label className="fin-date">
      <span>Money received through</span>
      <input
        type="date"
        required
        max={today(session.timeZone)}
        value={through}
        onChange={(event) => event.target.value && set(event.target.value)}
      />
    </label>
  );
}

function Overview({
  book,
  session,
  navigate,
  saved,
  balances,
  through,
  setThrough,
}: Page & {
  balances: ProducerBalance[];
  through: string;
  setThrough: (day: string) => void;
}) {
  const [rating, setRating] = useState(false);
  const day = today(session.timeZone);
  const settings = accountingOf(book)?.data;
  const statements = statementsOf(book);
  const rows = useRowWindow(statements);
  const canWrite = session.writableKinds.includes("producerpay");
  const setsRates = ["admin", "manager"].includes(session.actor.role);
  const sum = (list: ProducerStatement[]) =>
    list.reduce((total, { data }) => total + data.totalCents, 0);
  const unpaid = statements.filter(({ data }) => data.status === "approved");
  const year = day.slice(0, 4);
  const owed = balances.filter((balance) => balance.owedCents > 0);
  return (
    <div className="fin">
      <div className="fin-actions">
        <Through through={through} set={setThrough} session={session} />
        {setsRates && (
          <button className="agency-button" onClick={() => setRating(true)}>
            <Percent size={15} /> Producer rates
          </button>
        )}
      </div>
      <Tiles
        tiles={[
          {
            label: "Owed to producers",
            cents: owed.reduce((total, one) => total + one.owedCents, 0),
            detail: "Not on a statement yet",
          },
          {
            label: "Approved, not paid",
            cents: sum(unpaid),
            detail: `${unpaid.length} ${unpaid.length === 1 ? "statement" : "statements"}`,
          },
          {
            label: `Paid in ${year}`,
            cents: sum(
              statements.filter(
                ({ data }) =>
                  data.status === "paid" && data.paidDate?.startsWith(year),
              ),
            ),
            detail: "By the date paid",
          },
        ]}
      />
      <section className="agency-panel">
        <div className="agency-section-heading">
          <div>
            <h2>To pay</h2>
            <p>
              A producer earns their share once the money is in: when the
              carrier pays a direct-bill commission, or when the client has paid
              an invoice in full. A return takes its share back. Fees are the
              agency’s.
            </p>
          </div>
        </div>
        {balances.length ? (
          <div className="agency-table-scroll">
            <table data-narrow="stack">
              <thead>
                <tr>
                  <th>Producer</th>
                  <th>Rate today</th>
                  <th className="fin-number">Transactions</th>
                  <th className="fin-number">Owed</th>
                  <th>
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {balances.map((balance) => {
                  const { producerId, owedCents, unratedCents, lines } = balance;
                  return (
                    <tr key={producerId ?? "none"}>
                      <td>
                        <strong>{balance.name}</strong>
                        {!!unratedCents && (
                          <small>
                            {money(unratedCents)} of commission has no{" "}
                            {producerId ? "rate" : "producer"}
                          </small>
                        )}
                      </td>
                      <td data-label="Rate today">
                        {producerId
                          ? rateText(settings, producerId, day) || "None set"
                          : "—"}
                      </td>
                      <td className="fin-number" data-label="Transactions">
                        {lines.length}
                      </td>
                      <td className="fin-number" data-label="Owed">
                        {money(owedCents)}
                        {owedCents < 0 && (
                          <small>Comes off what they earn next</small>
                        )}
                      </td>
                      <td className="fin-end">
                        {!!lines.length && (
                          <button
                            className="agency-button"
                            onClick={() => navigate(`${HOME}/${producerId}`)}
                          >
                            {canWrite && owedCents > 0 ? "Review" : "Open"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="agency-form-note fin-empty">
            Nothing is owed. Commission shows here once it is received
            {settings?.producers.length ? "" : " and producers have rates"}.
          </p>
        )}
      </section>
      <section className="agency-panel">
        <div className="agency-section-heading">
          <h2>Statements</h2>
        </div>
        {statements.length ? (
          <div className="agency-table-scroll">
            <table data-narrow="stack">
              <thead>
                <tr>
                  <th>Statement</th>
                  <th>Producer</th>
                  <th>Received through</th>
                  <th>Status</th>
                  <th className="fin-number">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.shown.map((record) => (
                  <tr key={record.id}>
                    <td>
                      <button
                        className="agency-text-link"
                        onClick={() => navigate(`${HOME}/statement/${record.id}`)}
                      >
                        {record.data.number}
                      </button>
                    </td>
                    <td data-label="Producer">{record.data.producerName}</td>
                    <td data-label="Received through">
                      {dateLabel(record.data.through)}
                    </td>
                    <td data-label="Status">
                      {record.data.status === "paid"
                        ? `Paid ${dateLabel(record.data.paidDate)}`
                        : statusText[record.data.status]}
                    </td>
                    <td className="fin-number" data-label="Total">
                      {money(record.data.totalCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.more}
          </div>
        ) : (
          <p className="agency-form-note fin-empty">
            No statements yet. Review what a producer is owed to make one.
          </p>
        )}
      </section>
      {rating && (
        <RatesDialog
          book={book}
          session={session}
          saved={saved}
          close={() => setRating(false)}
        />
      )}
    </div>
  );
}

/** What one producer is owed, transaction by transaction. */
function Review({
  book,
  session,
  open,
  saved,
  navigate,
  balance,
  through,
  setThrough,
}: Page & {
  balance: ProducerBalance;
  through: string;
  setThrough: (day: string) => void;
}) {
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  const [approving, setApproving] = useState<PayLine[]>();
  const rows = useRowWindow(balance.lines);
  const canWrite = session.writableKinds.includes("producerpay");
  const chosen = balance.lines.filter((line) => !out.has(line.source.id));
  const total = chosen.reduce((sum, line) => sum + line.amountCents, 0);
  return (
    <>
      <div className="fin-actions">
        <Through through={through} set={setThrough} session={session} />
        <button
          className="agency-button"
          onClick={() =>
            exportRows(
              balanceCsv(balance, through),
              `producer-pay-${through}.csv`,
            )
          }
        >
          <ArrowDownToLine size={15} /> Download CSV
        </button>
      </div>
      <section className="agency-panel">
        <div className="agency-section-heading">
          <div>
            <h2>{balance.name}</h2>
            <p>
              The share is what the policy’s term started at, unless one was set
              on the transaction. To change one, open the transaction and choose
              “Set producer share”.
            </p>
          </div>
        </div>
        <div className="agency-table-scroll">
          <table data-narrow="stack">
            <thead>
              <tr>
                {canWrite && (
                  <th>
                    <span className="sr-only">Include</span>
                  </th>
                )}
                <th>Transaction</th>
                <th>Account</th>
                <th className="fin-number">Commission received</th>
                <th className="fin-number">Share</th>
                <th className="fin-number">Owed</th>
              </tr>
            </thead>
            <tbody>
              {rows.shown.map((line) => (
                <tr key={line.source.id}>
                  {canWrite && (
                    <td className="fin-tick">
                      <input
                        type="checkbox"
                        aria-label={`Include ${line.policy?.data.number ?? "policy"} ${line.what}`}
                        checked={!out.has(line.source.id)}
                        onChange={() =>
                          setOut((previous) => {
                            const next = new Set(previous);
                            if (!next.delete(line.source.id))
                              next.add(line.source.id);
                            return next;
                          })
                        }
                      />
                    </td>
                  )}
                  <td>
                    <button
                      className="agency-text-link"
                      onClick={() => open(line.source)}
                    >
                      {line.policy?.data.number ?? "Unknown policy"}
                    </button>
                    <small>{line.what}</small>
                  </td>
                  <td data-label="Account">{line.account}</td>
                  <td className="fin-number" data-label="Commission received">
                    {money(line.commissionCents)}
                  </td>
                  <td className="fin-number" data-label="Share">
                    {percent(line.shareBps)}
                  </td>
                  <td className="fin-number" data-label="Owed">
                    {money(line.amountCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.more}
        </div>
        <div className="fin-total">
          <span>
            {chosen.length} of {balance.lines.length}{" "}
            {balance.lines.length === 1 ? "transaction" : "transactions"}
            <small>
              {total > 0
                ? "Approving makes a statement and records what the agency owes. Paying it is a separate step."
                : "There is nothing to pay. This stays here and comes off what they earn next."}
            </small>
          </span>
          <strong>{money(total)}</strong>
          {canWrite && (
            <button
              className="agency-button primary"
              disabled={total <= 0}
              onClick={() => setApproving(chosen)}
            >
              Approve statement
            </button>
          )}
        </div>
      </section>
      {approving && (
        <ApproveDialog
          book={book}
          session={session}
          balance={balance}
          lines={approving}
          through={through}
          saved={saved}
          close={(id) => {
            setApproving(undefined);
            if (id) navigate(`${HOME}/statement/${id}`);
          }}
        />
      )}
    </>
  );
}

function ApproveDialog({
  book,
  session,
  balance,
  lines,
  through,
  saved,
  close,
}: {
  book: Book;
  session: AgencySession;
  balance: ProducerBalance;
  lines: PayLine[];
  through: string;
  saved: Saved;
  close: (statementId?: string) => void;
}) {
  // What the person reviewed stays put while a long list is saved in parts.
  const [{ sets, name, producerId }] = useState(() => ({
    sets: paySets(lines),
    name: balance.name,
    producerId: balance.producerId,
  }));
  const [number, setNumber] = useState(() =>
    statementNumber(book, name, through),
  );
  const [date, setDate] = useState(() => today(session.timeZone));
  const [notes, setNotes] = useState("");
  const [done, setDone] = useState(0);
  const [running, setRunning] = useState(false);
  const made = useRef<string>(undefined);
  const mutation = useAccountCommand((records) => {
    made.current = records.find((record) => record.kind === "producerpay")?.id;
    saved(records);
  });
  const locked = running || mutation.busy || mutation.uncertain;
  const total = sets.reduce((sum, set) => sum + set.total, 0);
  async function save() {
    setRunning(true);
    try {
      for (let next = done; next < sets.length; next += 1) {
        const ok = await mutation.run(() => ({
          id: crypto.randomUUID(),
          kind: "producerpay",
          action: "producerpay.approve",
          data: {
            producerId,
            number:
              sets.length > 1
                ? `${number.trim()} (${next + 1} of ${sets.length})`
                : number.trim(),
            through,
            date,
            notes,
            lines: sets[next].lines.map(({ source, amountCents }) => ({
              kind: source.kind,
              recordId: source.id,
              version: source.version,
              amountCents,
            })),
          },
          reason: "",
        }));
        if (!ok) return;
        setDone(next + 1);
      }
    } finally {
      setRunning(false);
    }
    // The last statement opens. Any others are in the list behind it.
    close(made.current);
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
          <DialogTitle>Approve producer statement</DialogTitle>
          <DialogDescription>
            Records {money(total)} as commission the agency owes {name}. No money
            is sent.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={locked || done > 0} className="agency-form-grid">
            <label className="agency-field agency-span">
              <span>Statement number</span>
              <input
                required
                maxLength={480}
                value={number}
                onChange={(event) => setNumber(event.target.value)}
              />
            </label>
            <label className="agency-field">
              <span>Statement date</span>
              <input
                type="date"
                required
                max={today(session.timeZone)}
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
              <small>The day it enters the ledger.</small>
            </label>
            <label className="agency-field agency-span">
              <span>Notes</span>
              <textarea
                rows={2}
                maxLength={2000}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </label>
          </fieldset>
          <div className="fin-result" role="status">
            <span>
              {lines.length} {lines.length === 1 ? "transaction" : "transactions"}
              {sets.length > 1 && (
                <small>
                  Saved as {sets.length} statements:{" "}
                  {sets.map((set) => money(set.total)).join(", ")}.
                  {done > 0 && ` ${done} saved.`}
                </small>
              )}
            </span>
            <strong>{money(total)}</strong>
          </div>
          <ErrorNote mutation={mutation} />
          <footer className="agency-form-footer">
            <button
              type="button"
              className="agency-button"
              disabled={locked}
              onClick={() => close()}
            >
              {done ? "Close" : "Cancel"}
            </button>
            <button
              type="submit"
              className="agency-button primary"
              disabled={running || mutation.busy || !number.trim() || !date}
            >
              {running
                ? "Saving…"
                : mutation.uncertain
                  ? "Retry same statement"
                  : done
                    ? "Approve the rest"
                    : "Approve"}
            </button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A statement as approved: to pay, print or take back. */
function Statement({
  book,
  session,
  open,
  saved,
  statement,
}: Page & { statement: ProducerStatement }) {
  const { data } = statement;
  const [doing, setDoing] = useState<"pay" | "void">();
  const canWrite = session.writableKinds.includes("producerpay");
  const nameOf = accountNamer(book);
  const find = (line: (typeof data.lines)[number]) =>
    (book[line.kind] || []).find((record) => record.id === line.recordId);
  return (
    <>
      <div className="fin-actions">
        {canWrite && data.status === "approved" && (
          <button
            className="agency-button primary"
            onClick={() => setDoing("pay")}
          >
            Record that it was paid
          </button>
        )}
        <button className="agency-button" onClick={() => window.print()}>
          <Printer size={15} /> Print
        </button>
        <button
          className="agency-button"
          onClick={() =>
            exportRows(statementCsv(book, statement), `producer-statement-${data.through}.csv`)
          }
        >
          <ArrowDownToLine size={15} /> Download CSV
        </button>
        {canWrite && data.status !== "void" && (
          <button className="agency-button" onClick={() => setDoing("void")}>
            Void
          </button>
        )}
      </div>
      <section className="agency-panel fin-print">
        <div className="agency-section-heading">
          <div>
            <h2>{data.number}</h2>
            <p>
              Commission for {data.producerName}, dated {dateLabel(data.date)},
              on money received through{" "}
              {dateLabel(data.through)}.{" "}
              {data.status === "paid"
                ? `Paid ${dateLabel(data.paidDate)} by ${methods[data.method ?? "other"].toLowerCase()}${data.reference ? `, ${data.reference}` : ""}.`
                : data.status === "void"
                  ? "Void: its transactions are owed again."
                  : "Not paid yet."}
            </p>
            {data.notes && <p>{data.notes}</p>}
          </div>
        </div>
        <div className="agency-table-scroll">
          <table data-narrow="stack">
            <thead>
              <tr>
                <th>Transaction</th>
                <th>Account</th>
                <th className="fin-number">Commission received</th>
                <th className="fin-number">Share</th>
                <th className="fin-number">Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.lines.map((line) => {
                const [policy, what] = lineParts(line.description);
                const record = find(line);
                return (
                  <tr key={line.recordId}>
                    <td>
                      {record ? (
                        <button
                          className="agency-text-link"
                          onClick={() => open(record)}
                        >
                          {policy}
                        </button>
                      ) : (
                        policy
                      )}
                      <small>{human(what)}</small>
                    </td>
                    <td data-label="Account">
                      {nameOf(line.accountId) ?? "Unknown account"}
                    </td>
                    <td className="fin-number" data-label="Commission received">
                      {money(line.commissionCents)}
                    </td>
                    <td className="fin-number" data-label="Share">
                      {percent(line.shareBps)}
                    </td>
                    <td className="fin-number" data-label="Amount">
                      {money(line.amountCents)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="fin-total">
          <span>
            Total
            <small>
              {data.lines.length}{" "}
              {data.lines.length === 1 ? "transaction" : "transactions"}
            </small>
          </span>
          <strong>{money(data.totalCents)}</strong>
        </div>
      </section>
      {doing && (
        <SettleDialog
          statement={statement}
          action={doing}
          session={session}
          saved={saved}
          close={() => setDoing(undefined)}
        />
      )}
    </>
  );
}
type Method = NonNullable<AmsData<"producerpay">["method"]>;
const methods: Record<Method, string> = {
  check: "Check",
  ach: "ACH",
  wire: "Wire",
  payroll: "Payroll",
  other: "Other",
};
/** Records that a statement was paid, or takes it back. */
function SettleDialog({
  statement,
  action,
  session,
  saved,
  close,
}: {
  statement: ProducerStatement;
  action: "pay" | "void";
  session: AgencySession;
  saved: Saved;
  close: () => void;
}) {
  const { data } = statement;
  const paying = action === "pay";
  const [date, setDate] = useState(() => today(session.timeZone));
  const [method, setMethod] = useState<Method>("check");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  async function save() {
    if (
      await mutation.run(() => ({
        id: crypto.randomUUID(),
        kind: "producerpay",
        action: paying ? "producerpay.pay" : "producerpay.void",
        recordId: statement.id,
        expectedVersion: statement.version,
        data: paying ? { date, method, reference: reference.trim() } : { date },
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
          <DialogTitle>
            {paying ? "Record that it was paid" : "Void this statement"}
          </DialogTitle>
          <DialogDescription>
            {paying
              ? `${money(data.totalCents)} to ${data.producerName}, out of the operating account. Pay it first. This only records it.`
              : `Its transactions are owed again.${data.status === "paid" ? " Its payment is taken back too, so void it only if the money came back or never left." : ""}`}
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
              <span>{paying ? "Date paid" : "Date it is taken back"}</span>
              <input
                type="date"
                required
                min={(!paying && data.paidDate) || data.date}
                max={today(session.timeZone)}
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </label>
            {paying ? (
              <>
                <label className="agency-field">
                  <span>Method</span>
                  <select
                    value={method}
                    onChange={(event) => setMethod(event.target.value as Method)}
                  >
                    {Object.entries(methods).map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="agency-field agency-span">
                  <span>
                    {method === "check" ? "Check number" : "Reference"}
                  </span>
                  <input
                    maxLength={500}
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                  />
                </label>
              </>
            ) : (
              <label className="agency-field agency-span">
                <span>Reason</span>
                <textarea
                  required
                  rows={2}
                  maxLength={2000}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
            )}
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
                  : paying
                    ? "Record payment"
                    : "Void statement"}
            </button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface RateRow {
  key: string;
  producerId: string;
  from: string;
  sale: string;
  renewal: string;
}
const toBps = (value: string) => Math.round(Number(value) * 100);
/** Every producer's share of commission, and from which policy terms it applies. */
function RatesDialog({
  book,
  session,
  saved,
  close,
}: {
  book: Book;
  session: AgencySession;
  saved: Saved;
  close: () => void;
}) {
  const current = accountingOf(book);
  const [rows, setRows] = useState<RateRow[]>(() =>
    (current?.data.producers ?? []).map((rate, index) => ({
      key: String(index),
      producerId: rate.producerId,
      from: rate.from ?? "",
      sale: String(rate.newShareBps / 100),
      renewal: String(rate.renewalShareBps / 100),
    })),
  );
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  // Whoever has a rate stays in the list, even once they have left.
  const people = [
    ...new Set([
      ...session.members.flatMap((member) => (member.active ? [member.id] : [])),
      ...(current?.data.producers ?? []).map((rate) => rate.producerId),
    ]),
  ].map((id) => ({ id, name: memberName(session.members, id) }));
  const set = (key: string, change: Partial<RateRow>) =>
    setRows((previous) =>
      previous.map((row) => (row.key === key ? { ...row, ...change } : row)),
    );
  const starts = rows.map((row) => `${row.producerId} ${row.from}`);
  const twice = new Set(starts).size !== starts.length;
  async function save() {
    if (
      await mutation.run(() => ({
        id: crypto.randomUUID(),
        kind: "accounting",
        action: "accounting.configure",
        ...(current && {
          recordId: current.id,
          expectedVersion: current.version,
        }),
        data: {
          producers: rows.map((row) => ({
            producerId: row.producerId,
            from: row.from || null,
            newShareBps: toBps(row.sale),
            renewalShareBps: toBps(row.renewal),
          })),
        },
        reason: "",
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
          <DialogTitle>Producer rates</DialogTitle>
          <DialogDescription>
            Each producer’s share of the commission the agency receives. For a
            raise, add a second rate with the day it starts: terms that began
            earlier keep the old one. What is already on a statement never
            changes.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={locked} className="fin-rates">
            {rows.map((row) => (
              <div key={row.key} role="group" aria-label="Rate">
                <label className="agency-field">
                  <span>Producer</span>
                  <select
                    required
                    value={row.producerId}
                    onChange={(event) =>
                      set(row.key, { producerId: event.target.value })
                    }
                  >
                    <option value="">Choose</option>
                    {people.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name}
                      </option>
                    ))}
                  </select>
                </label>
                {(
                  [
                    ["sale", "New business"],
                    ["renewal", "Renewals"],
                  ] as const
                ).map(([field, label]) => (
                  <label key={field} className="agency-field">
                    <span>{label}</span>
                    <span className="agency-amount" data-unit="%">
                      <input
                        type="number"
                        inputMode="decimal"
                        required
                        min={0}
                        max={100}
                        step="0.01"
                        value={row[field]}
                        onChange={(event) =>
                          set(row.key, { [field]: event.target.value })
                        }
                      />
                    </span>
                  </label>
                ))}
                <label className="agency-field">
                  <span>For terms starting</span>
                  <input
                    type="date"
                    value={row.from}
                    onChange={(event) =>
                      set(row.key, { from: event.target.value })
                    }
                  />
                </label>
                <button
                  type="button"
                  className="agency-icon-button"
                  aria-label="Remove this rate"
                  onClick={() =>
                    setRows((previous) =>
                      previous.filter((one) => one.key !== row.key),
                    )
                  }
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="agency-button"
              onClick={() =>
                setRows((previous) => [
                  ...previous,
                  {
                    key: crypto.randomUUID(),
                    producerId: "",
                    from: "",
                    sale: "",
                    renewal: "",
                  },
                ])
              }
            >
              Add a rate
            </button>
          </fieldset>
          <p className="agency-form-note">
            Leave the date empty for a rate that covers every term. If
            producers were already paid elsewhere, give the first rate a date:
            older terms then stay out of this.
          </p>
          {twice && (
            <p className="fin-problem" role="alert">
              A producer has two rates that start on the same day.
            </p>
          )}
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
              disabled={mutation.busy || twice}
            >
              {mutation.busy
                ? "Saving…"
                : mutation.uncertain
                  ? "Retry same save"
                  : "Save rates"}
            </button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Commission by producer since the beginning, on the Reports page. */
export function ProducerReport({
  book,
  session,
  navigate,
}: Pick<Page, "book" | "session" | "navigate">) {
  const totals = useMemo(
    () => producerTotals(book, session.members),
    [book, session.members],
  );
  return (
    <div className="fin agency-producer-report">
      <section className="agency-panel">
        <div className="agency-section-heading">
          <div>
            <h2>Producer commission</h2>
            <p>
              Commission received on direct bill, and on invoices clients have
              paid in full, less returns.
            </p>
          </div>
          <button onClick={() => navigate(HOME)}>
            Producer pay <ArrowRight size={14} />
          </button>
        </div>
        {totals.length ? (
          <div className="agency-table-scroll">
            <table data-narrow="stack">
              <thead>
                <tr>
                  <th>Producer</th>
                  <th className="fin-number">Agency commission</th>
                  <th className="fin-number">Producer’s share</th>
                  <th className="fin-number">On statements</th>
                  <th className="fin-number">Still owed</th>
                </tr>
              </thead>
              <tbody>
                {totals.map(([id, row]) => (
                  <tr key={id ?? "none"}>
                    <td>{row.name}</td>
                    <td className="fin-number" data-label="Agency commission">
                      {money(row.commission)}
                    </td>
                    <td className="fin-number" data-label="Producer’s share">
                      {money(row.share)}
                    </td>
                    <td className="fin-number" data-label="On statements">
                      {money(row.share - row.owed)}
                    </td>
                    <td className="fin-number" data-label="Still owed">
                      {money(row.owed)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="agency-form-note fin-empty">
            No commission has been received yet.
          </p>
        )}
      </section>
    </div>
  );
}
