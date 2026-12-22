"use client";
import { useMemo, useState } from "react";
import {
  PAYMENT_PARTIES,
  invoiceDue,
  type PaymentParty,
} from "@openams/contracts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAccountCommand } from "./account-command";
import {
  PAYMENT_PARTS,
  applyAmount,
  openItems,
  openPayees,
  paymentParts,
  transferSets,
  trustAfter,
  trustSummary,
  type OpenItem,
} from "./books-model";
import {
  dateLabel,
  findAccount,
  money,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import { Choice, Picker } from "./picker";
import "./financials.css";

type Party = Exclude<PaymentParty, "operating">;
const METHODS = {
  check: "Check",
  ach: "ACH",
  card: "Card",
  wire: "Wire",
  other: "Other",
};
type Method = keyof typeof METHODS;
/** Where the payment screen opens: a party, one client or carrier, or one invoice. */
export interface PaymentStart {
  party?: Party;
  payeeId?: string;
  invoice?: AmsRecord<"invoices">;
}

/** Dollars and cents typed by hand, or nothing. */
export function MoneyInput({
  label,
  id,
  cents,
  set,
  disabled,
}: {
  label?: string;
  id?: string;
  cents: number | undefined;
  set: (cents: number | undefined) => void;
  disabled?: boolean;
}) {
  return (
    <div className="agency-amount" data-unit="$">
      <input
        id={id}
        aria-label={label}
        type="number"
        inputMode="decimal"
        step="0.01"
        placeholder="0.00"
        disabled={disabled}
        value={cents === undefined ? "" : cents / 100}
        onChange={(event) =>
          set(
            event.target.value === ""
              ? undefined
              : Math.round(Number(event.target.value) * 100),
          )
        }
      />
    </div>
  );
}
export function ErrorNote({
  mutation,
}: {
  mutation: ReturnType<typeof useAccountCommand>;
}) {
  return mutation.error ? (
    <div className="agency-form-error" role="alert">
      {mutation.error}
    </div>
  ) : null;
}
/** Date, method and reference, as the bank shows the money. */
function BankDetails({
  value,
  set,
}: {
  value: { date: string; method: Method; reference: string };
  set: (next: Partial<{ date: string; method: Method; reference: string }>) => void;
}) {
  return (
    <>
      <label className="agency-field">
        <span>Date the money moved</span>
        <input
          type="date"
          required
          value={value.date}
          onChange={(event) => set({ date: event.target.value })}
        />
      </label>
      <label className="agency-field">
        <span>Method</span>
        <select
          value={value.method}
          onChange={(event) => set({ method: event.target.value as Method })}
        >
          {Object.entries(METHODS).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="agency-field agency-span">
        <span>
          {value.method === "check" ? "Check number" : "Bank reference"}
        </span>
        <input
          required
          maxLength={500}
          value={value.reference}
          onChange={(event) => set({ reference: event.target.value })}
        />
      </label>
    </>
  );
}
const WORDS: Record<
  Party,
  { who: string; to: string; from: string; pick: string; none: string }
> = {
  client: {
    who: "Client",
    from: "Received from the client",
    to: "Paid back to the client",
    pick: "Choose a client",
    none: "No client owes or is owed anything.",
  },
  carrier: {
    who: "Carrier or MGA",
    from: "Received back from the carrier",
    to: "Paid to the carrier",
    pick: "Choose a carrier or MGA",
    none: "Nothing is owed to or by a carrier.",
  },
  tax: {
    who: "Tax authority",
    from: "Taxes received back",
    to: "Taxes paid",
    pick: "Taxes",
    none: "No taxes are open.",
  },
};

/** Records one check, deposit or withdrawal against everything it settled. */
export function PaymentDialog({
  start,
  book,
  session,
  saved,
  close,
}: {
  start: PaymentStart;
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
  close: () => void;
}) {
  const [party, setParty] = useState<Party>(() => {
    if (start.party) return start.party;
    const due = start.invoice && invoiceDue(start.invoice.data);
    return due && !due.client ? (due.carrier ? "carrier" : "tax") : "client";
  });
  const open = useMemo(() => openItems(book, party), [book, party]);
  const payees = useMemo(() => openPayees(open), [open]);
  const opening = start.invoice
    ? open.find((item) => item.invoice.id === start.invoice!.id)
    : undefined;
  const [chosen, setChosen] = useState<string | null>(
    () => opening?.payee.id ?? start.payeeId ?? null,
  );
  const payeeId =
    chosen && payees.some((payee) => payee.id === chosen)
      ? chosen
      : payees.length === 1
        ? payees[0].id
        : null;
  const items = open.filter((item) => item.payee.id === payeeId);
  const [amount, setAmount] = useState<number>();
  const [applied, setApplied] = useState<Record<string, number>>(() =>
    opening ? { [opening.invoice.id]: opening.due } : {},
  );
  const [bank, setBank] = useState({
    date: today(session.timeZone),
    method: "check" as Method,
    reference: "",
  });
  const [keepCredit, setKeepCredit] = useState(false);
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;

  const total = items.reduce(
    (sum, item) => sum + (applied[item.invoice.id] ?? 0),
    0,
  );
  const left = amount === undefined ? 0 : amount - Math.abs(total);
  const settled = items.filter((item) => applied[item.invoice.id]);
  // A client can pay more than they owe; the rest waits on their last invoice.
  const creditOn =
    party === "client" && left > 0 && total > 0
      ? settled.filter((item) => item.due > 0).at(-1)
      : undefined;
  const allowed =
    creditOn && keepCredit
      ? {
          ...applied,
          [creditOn.invoice.id]: applied[creditOn.invoice.id] + left,
        }
      : applied;
  const parts = paymentParts(items, allowed);
  const after = trustAfter(book, party, parts);
  const over = items.find(({ invoice, due }) => {
    const part = applied[invoice.id] ?? 0;
    return (
      part && (Math.sign(part) !== Math.sign(due) || Math.abs(part) > Math.abs(due))
    );
  });
  const problem = !payeeId
    ? ""
    : over
      ? `${over.invoice.data.number} has ${money(Math.abs(over.due))} open. Enter that much or less.`
      : parts.length > PAYMENT_PARTS
        ? `One entry settles up to ${PAYMENT_PARTS} invoices. Record the rest as a second entry with the same reference.`
        : left && !(creditOn && keepCredit)
          ? left > 0
            ? creditOn
              ? ""
              : `${money(left)} of the amount is not applied to an invoice yet.`
            : `The invoices come to ${money(-left)} more than the amount.`
          : "";
  const ready =
    !!parts.length &&
    !problem &&
    (!left || (!!creditOn && keepCredit)) &&
    !!bank.reference.trim() &&
    !!bank.date;

  function restart(next: { party?: Party; payeeId?: string | null }) {
    if (next.party) setParty(next.party);
    setChosen(next.payeeId ?? null);
    setAmount(undefined);
    setApplied({});
    setKeepCredit(false);
  }
  function typeAmount(cents: number | undefined) {
    setAmount(cents);
    setKeepCredit(false);
    if (cents !== undefined) setApplied(applyAmount(items, cents).applied);
  }
  const setPart = (id: string, cents: number | undefined) =>
    setApplied((previous) => ({ ...previous, [id]: cents ?? 0 }));
  async function save() {
    if (
      await mutation.run(() => ({
        id: crypto.randomUUID(),
        kind: "payments",
        action: "payment.recordMany",
        data: {
          party,
          ...bank,
          reference: bank.reference.trim(),
          allowCredit: !!creditOn && keepCredit,
          parts,
        },
        reason: "",
      }))
    )
      close();
  }
  const words = WORDS[party];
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
          <DialogTitle>Record a payment</DialogTitle>
          <DialogDescription>
            One check, deposit or withdrawal, and the invoices it settled. This
            records money that has already moved. Nothing is sent or charged.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (ready || mutation.uncertain) void save();
          }}
        >
          <fieldset disabled={locked} className="agency-form-grid">
            <div className="agency-field agency-span">
              <span id="payment-party">Who paid, or was paid?</span>
              <Choice
                labelledBy="payment-party"
                value={party}
                options={(["client", "carrier", "tax"] as const).map((id) => ({
                  id,
                  label: PAYMENT_PARTIES[id],
                }))}
                onChange={(value) => restart({ party: value as Party })}
              />
            </div>
            {party !== "tax" && (
              <div className="agency-field">
                <label htmlFor="payment-payee" id="payment-payee-label">
                  {words.who}
                </label>
                <Picker
                  id="payment-payee"
                  labelledBy="payment-payee-label"
                  label={words.who}
                  value={payeeId}
                  options={payees.map((payee) => ({
                    id: payee.id,
                    label: payee.name,
                    detail: owes(payee.due, party),
                  }))}
                  onChange={(id) => restart({ payeeId: id })}
                  placeholder={words.pick}
                  empty={words.none}
                  disabled={!payees.length}
                />
              </div>
            )}
            <div className="agency-field">
              <label htmlFor="payment-amount">
                {party === "client" ? "Amount received" : "Amount paid"}
              </label>
              <MoneyInput
                id="payment-amount"
                cents={amount}
                set={typeAmount}
                disabled={!payeeId}
              />
              <small>Fills in the oldest invoices first. Or tick them below.</small>
            </div>
            <BankDetails
              value={bank}
              set={(next) => setBank((previous) => ({ ...previous, ...next }))}
            />
          </fieldset>
          {payeeId ? (
            <OpenItems
              items={items}
              applied={applied}
              party={party}
              setPart={setPart}
              disabled={locked}
            />
          ) : (
            <p className="agency-form-note">
              {payees.length ? `${words.pick} to see what is open.` : words.none}
            </p>
          )}
          {creditOn && !over && (
            <label className="fin-check">
              <input
                type="checkbox"
                checked={keepCredit}
                disabled={locked}
                onChange={(event) => setKeepCredit(event.target.checked)}
              />
              <span>
                The client paid {money(left)} more than these invoices. Keep it
                as their credit on {creditOn.invoice.data.number}.
              </span>
            </label>
          )}
          {!!parts.length && (
            <div className="fin-result" role="status">
              <span>
                {after.moved
                  ? after.moved > 0
                    ? words.from
                    : words.to
                  : "No bank movement: the credit covers the invoices"}
                <small>
                  {parts.length} {parts.length === 1 ? "invoice" : "invoices"} ·
                  Trust balance after this {money(after.balance)}
                </small>
              </span>
              <strong>{money(Math.abs(after.moved))}</strong>
            </div>
          )}
          <TrustWarning after={after} />
          {problem && (
            <p className="fin-problem" role="alert">
              {problem}
            </p>
          )}
          <ErrorNote mutation={mutation} />
          <footer className="agency-form-footer">
            <button
              type="button"
              className="agency-button"
              onClick={close}
              disabled={locked}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="agency-button primary"
              disabled={mutation.busy || (!ready && !mutation.uncertain)}
            >
              {mutation.busy
                ? "Saving…"
                : mutation.uncertain
                  ? "Retry same payment"
                  : after.moved || !parts.length
                    ? "Record payment"
                    : "Apply credit"}
            </button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}
/** What someone's open invoices come to, in words. */
export function owes(due: number, party: Party) {
  if (!due) return "Invoices and credits even out";
  const amount = money(Math.abs(due));
  if (party === "client")
    return due > 0 ? `Owes ${amount}` : `Is owed ${amount}`;
  return due > 0 ? `${amount} to pay` : `${amount} to receive back`;
}
function OpenItems({
  items,
  applied,
  party,
  setPart,
  disabled,
}: {
  items: OpenItem[];
  applied: Record<string, number>;
  party: Party;
  setPart: (id: string, cents: number | undefined) => void;
  disabled: boolean;
}) {
  const all = items.every((item) => applied[item.invoice.id] === item.due);
  return (
    <div className="fin-items" role="group" aria-label="Open invoices">
      <div className="fin-items-head">
        <span>
          {items.length} open {items.length === 1 ? "invoice" : "invoices"}
        </span>
        {items.length > 1 && (
          <button
            type="button"
            className="agency-text-link"
            disabled={disabled}
            onClick={() =>
              items.forEach((item) =>
                setPart(item.invoice.id, all ? 0 : item.due),
              )
            }
          >
            {all ? "Clear all" : "Choose all"}
          </button>
        )}
      </div>
      <ul>
        {items.map((item) => {
          const { invoice, due } = item;
          const part = applied[invoice.id] ?? 0;
          const back = due < 0;
          return (
            <li key={invoice.id} data-on={part ? "" : undefined}>
              <label>
                <input
                  type="checkbox"
                  checked={!!part}
                  disabled={disabled}
                  onChange={(event) =>
                    setPart(invoice.id, event.target.checked ? due : 0)
                  }
                />
                <span>
                  <strong>
                    {invoice.data.type === "return" ? "Return " : ""}
                    {invoice.data.number}
                  </strong>
                  <small>
                    {party === "client"
                      ? item.policy
                      : `${item.account} · ${item.policy}`}{" "}
                    · {back ? "Dated" : "Due"} {dateLabel(invoice.data.dueDate)}
                  </small>
                </span>
              </label>
              <span className="fin-open">
                {back ? "Credit " : ""}
                {money(Math.abs(due))}
              </span>
              {part ? (
                <MoneyInput
                  label={`Amount for ${invoice.data.number}`}
                  cents={Math.abs(part)}
                  set={(cents) =>
                    setPart(invoice.id, back ? -(cents ?? 0) : cents)
                  }
                  disabled={disabled}
                />
              ) : (
                <span aria-hidden="true" />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
function TrustWarning({ after }: { after: ReturnType<typeof trustAfter> }) {
  if (!after.short.length) return null;
  const shown = after.short.slice(0, 3);
  return (
    <div className="fin-warning" role="status">
      <strong>
        {after.balance < 0
          ? "The trust account would be below zero."
          : "This uses other clients’ money in the trust account."}
      </strong>
      {shown.map((row) => (
        <span key={row.policyId}>
          {row.policy} would be {money(row.cents)} short: more was paid out for
          it than came in.
        </span>
      ))}
      {after.short.length > shown.length && (
        <span>And {after.short.length - shown.length} more policies.</span>
      )}
      <span>
        You can still record it if the money has moved. Trust rules differ by
        state, so check yours.
      </span>
    </div>
  );
}

/** Moves earned commission and fees out of trust, policy by policy. */
export function TransferDialog({
  book,
  session,
  saved,
  close,
}: {
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
  close: () => void;
}) {
  // What the person reviews stays put while its transfers are saved one by one.
  const [{ movable, positions }] = useState(() => {
    const summary = trustSummary(book);
    return {
      movable: summary.movable,
      positions: summary.positions.filter((position) => position.available),
    };
  });
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [done, setDone] = useState(0);
  const [bank, setBank] = useState({
    date: today(session.timeZone),
    method: "ach" as Method,
    reference: "",
  });
  const mutation = useAccountCommand(saved);
  const [running, setRunning] = useState(false);
  const locked = running || mutation.busy || mutation.uncertain;
  const sets = transferSets(
    positions.filter((position) => !left.has(position.policyId)),
  );
  const total = sets.reduce((sum, set) => sum + set.total, 0);
  const policies = new Map(
    ((book.policies || []) as AmsRecord<"policies">[]).map((p) => [
      p.id,
      p.data.number,
    ]),
  );
  async function save() {
    setRunning(true);
    try {
      for (let next = done; next < sets.length; next += 1) {
        const ok = await mutation.run(() => ({
          id: crypto.randomUUID(),
          kind: "payments",
          action: "payment.recordMany",
          data: {
            party: "operating",
            ...bank,
            reference: bank.reference.trim(),
            parts: sets[next].parts,
          },
          reason: "",
        }));
        if (!ok) return;
        setDone(next + 1);
      }
      close();
    } finally {
      setRunning(false);
    }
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
          <DialogTitle>Commission and fees to operating</DialogTitle>
          <DialogDescription>
            What the agency has earned and can leave trust without touching
            money owed to a carrier, a tax authority or a client. Make the
            transfer at your bank, then record it here.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={locked || done > 0} className="agency-form-grid">
            <BankDetails
              value={bank}
              set={(next) => setBank((previous) => ({ ...previous, ...next }))}
            />
          </fieldset>
          <div className="fin-items" role="group" aria-label="Policies">
            <ul>
              {positions.map((position) => (
                <li
                  key={position.policyId}
                  data-on={left.has(position.policyId) ? undefined : ""}
                >
                  <label>
                    <input
                      type="checkbox"
                      checked={!left.has(position.policyId)}
                      disabled={locked || done > 0}
                      onChange={() =>
                        setLeft((previous) => {
                          const next = new Set(previous);
                          if (!next.delete(position.policyId))
                            next.add(position.policyId);
                          return next;
                        })
                      }
                    />
                    <span>
                      <strong>
                        {policies.get(position.policyId) ?? "Unknown policy"}
                      </strong>
                      <small>
                        {findAccount(book, position.accountId)?.data.name}
                        {position.earned > position.available &&
                          ` · ${money(position.earned - position.available)} more once the client pays`}
                        {position.available < 0 &&
                          " · Given back after a return"}
                      </small>
                    </span>
                  </label>
                  <span className="fin-open">{money(position.available)}</span>
                </li>
              ))}
            </ul>
          </div>
          {!!sets.length && (
            <div className="fin-result" role="status">
              <span>
                {total < 0
                  ? "From operating back to trust"
                  : "From trust to operating"}
                {sets.length > 1 && (
                  <small>
                    Recorded as {sets.length} transfers of{" "}
                    {sets.map((set) => money(Math.abs(set.total))).join(", ")}.
                    Make them the same way at your bank.
                  </small>
                )}
              </span>
              <strong>{money(Math.abs(total))}</strong>
            </div>
          )}
          {total > Math.max(0, movable) && (
            <div className="fin-warning" role="status">
              <strong>
                {movable > 0
                  ? `Only ${money(movable)} can leave without using clients’ money.`
                  : "Nothing can leave without using clients’ money."}
              </strong>
              <span>
                Some policies are short in the trust account, and this
                commission is covering them. Trust rules differ by state, so
                check yours.
              </span>
            </div>
          )}
          {done > 0 && (
            <p className="fin-problem" role="status">
              {done} of {sets.length} transfers recorded.
            </p>
          )}
          <ErrorNote mutation={mutation} />
          <footer className="agency-form-footer">
            <button
              type="button"
              className="agency-button"
              onClick={close}
              disabled={locked}
            >
              {done ? "Close" : "Cancel"}
            </button>
            <button
              type="submit"
              className="agency-button primary"
              disabled={
                running ||
                mutation.busy ||
                !sets.length ||
                !bank.reference.trim() ||
                !bank.date
              }
            >
              {running
                ? "Saving…"
                : mutation.uncertain
                  ? "Retry same transfer"
                  : done
                    ? "Record the rest"
                    : "Record transfer"}
            </button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}
