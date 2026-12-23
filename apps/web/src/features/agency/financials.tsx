"use client";
import { useMemo } from "react";
import { commissionRemaining } from "@openams/contracts";
import { ArrowRight, Landmark, Plus } from "lucide-react";
import {
  draftFor,
  invoicesOf,
  toBill,
  trustSummary,
  type ToBill,
} from "./books-model";
import type { EditIntent } from "./editor";
import {
  dateLabel,
  findAccount,
  money,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import type { PaymentStart } from "./payment-dialog";
import { useRowWindow } from "./row-window";
import "./financials.css";

const NEED = {
  invoice: "Create invoice",
  return: "Create return",
  unknown: "Enter return premium",
};
export interface Tile {
  label: string;
  cents: number;
  detail: string;
  open?: () => void;
}
/** Balances at a glance. One that leads somewhere is a button. */
export function Tiles({ tiles }: { tiles: Tile[] }) {
  return (
    <div className="fin-tiles">
      {tiles.map(({ label, cents, detail, open }) => {
        const inner = (
          <>
            <strong>{money(cents)}</strong>
            <span>{label}</span>
            <small>{detail}</small>
          </>
        );
        return open ? (
          <button key={label} onClick={open}>
            {inner}
          </button>
        ) : (
          <div key={label}>{inner}</div>
        );
      })}
    </div>
  );
}
/** What there is to do with the agency's money, and where it stands. */
export function Financials({
  book,
  session,
  navigate,
  open,
  edit,
  pay,
  transfer,
}: {
  book: Book;
  session: AgencySession;
  navigate: (path: string) => void;
  open: (record: AmsRecord) => void;
  edit: (intent: EditIntent) => void;
  pay: (start: PaymentStart) => void;
  transfer: () => void;
}) {
  const day = today(session.timeZone);
  const trust = useMemo(() => trustSummary(book), [book]);
  const bills = useMemo(() => toBill(book), [book]);
  const rows = useRowWindow(bills);
  const policies = new Map(
    ((book.policies || []) as AmsRecord<"policies">[]).map((p) => [p.id, p]),
  );
  const canWrite = session.writableKinds.includes("payments");
  const commissions = (book.commissions || []) as AmsRecord<"commissions">[];
  const expected = commissions.filter((record) =>
    commissionRemaining(record.data),
  );
  const drafts = invoicesOf(book).filter(
    (record) => record.data.status === "draft",
  ).length;
  const waiting = ((book.statements || []) as AmsRecord<"statements">[])
    .flatMap((record) => record.data.rows)
    .filter((row) => row.status !== "posted");
  function bill(item: ToBill) {
    if (item.need === "unknown")
      edit({
        kind: "policies",
        record: item.policy,
        action: "policy.returnPremium",
      });
    else if (item.draft) open(item.draft);
    else
      edit({
        kind: "invoices",
        accountId: item.policy.data.accountId,
        initial: draftFor(book, item, day),
      });
  }
  const tiles: Tile[] = [
    {
      label: "In trust",
      cents: trust.held,
      detail: "Money in less money out",
      open: () => navigate("payments"),
    },
    {
      label: "Owed by clients",
      cents: trust.receivable,
      detail: "On posted invoices",
      open: () => navigate("reports/agency-bill"),
    },
    {
      label: "Owed to carriers",
      cents: trust.carrier,
      detail: "Premium less commission",
      open: () => navigate("reports/agency-bill"),
    },
    {
      label: "Owed in taxes",
      cents: trust.tax,
      detail: trust.clients
        ? `And ${money(trust.clients)} to clients`
        : "On posted invoices",
      open: () => navigate("reports/agency-bill"),
    },
    {
      label: "Ready for operating",
      cents: trust.movable,
      detail:
        trust.available > trust.movable
          ? `${money(trust.available - trust.movable)} is covering policies that are short`
          : trust.earned > trust.available
          ? `${money(trust.earned - trust.available)} more once clients pay`
          : "Commission and fees in trust",
      open: canWrite && trust.available ? transfer : undefined,
    },
  ];
  return (
    <div className="fin">
      {canWrite && (
        <div className="fin-actions">
          <button
            className="agency-button primary"
            onClick={() => pay({})}
          >
            <Plus size={16} /> Record a payment
          </button>
          <button
            className="agency-button"
            disabled={!trust.positions.some((p) => p.available)}
            onClick={transfer}
          >
            <Landmark size={16} /> Move commission to operating
          </button>
        </div>
      )}
      <Tiles tiles={tiles} />
      {!!trust.short.length && (
        <div className="fin-warning" role="status">
          <strong>
            {trust.short.length === 1
              ? "One policy is short in the trust account."
              : `${trust.short.length} policies are short in the trust account.`}
          </strong>
          {trust.short.slice(0, 5).map((position) => {
            const policy = policies.get(position.policyId);
            return (
              <span key={position.policyId}>
                {policy ? (
                  <button
                    className="agency-text-link"
                    onClick={() => open(policy)}
                  >
                    {policy.data.number}
                  </button>
                ) : (
                  "Unknown policy"
                )}{" "}
                · {findAccount(book, position.accountId)?.data.name} ·{" "}
                {money(-position.held)} more paid out than received
              </span>
            );
          })}
          <span>
            Other clients’ money is covering this until the client pays or the
            agency puts it back. Trust rules differ by state, so check yours.
          </span>
        </div>
      )}
      <section className="agency-panel">
        <div className="agency-section-heading">
          <div>
            <h2>To invoice</h2>
            <p>
              Agency-billed terms whose invoices and returns don’t add up to
              their premium. Terms entered more than 45 days after they began
              and never invoiced here are left out: they were probably billed
              before.
            </p>
          </div>
          {!!drafts && (
            <button onClick={() => navigate("invoices")}>
              {drafts} {drafts === 1 ? "draft" : "drafts"} not posted{" "}
              <ArrowRight size={14} />
            </button>
          )}
        </div>
        {bills.length ? (
          <div className="agency-table-scroll">
            <table data-narrow="stack">
              <thead>
                <tr>
                  <th>Policy</th>
                  <th>Account</th>
                  <th className="fin-number">Premium</th>
                  <th className="fin-number">Invoiced</th>
                  <th className="fin-number">To do</th>
                  <th>
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.shown.map((item) => {
                  const { policy, need } = item;
                  return (
                    <tr key={policy.id}>
                      <td>
                        <button
                          className="agency-text-link"
                          onClick={() => open(policy)}
                        >
                          {policy.data.number}
                        </button>
                        <small>
                          {policy.data.cancellationDate &&
                          policy.data.status === "cancelled"
                            ? `Cancelled ${dateLabel(policy.data.cancellationDate)}`
                            : `Began ${dateLabel(policy.data.effectiveDate)}`}
                        </small>
                      </td>
                      <td data-label="Account">{item.account}</td>
                      <td className="fin-number" data-label="Premium">
                        {money(item.billedCents)}
                      </td>
                      <td className="fin-number" data-label="Invoiced">
                        {money(item.invoicedCents)}
                      </td>
                      <td className="fin-number" data-label="To do">
                        {need === "unknown"
                          ? "Return premium unknown"
                          : need === "return"
                            ? `${money(item.premiumCents)} back`
                            : money(item.premiumCents)}
                      </td>
                      <td className="fin-end">
                        {session.writableKinds.includes(
                          need === "unknown" ? "policies" : "invoices",
                        ) && (
                          <button
                            className="agency-button"
                            onClick={() => bill(item)}
                          >
                            {item.draft && need !== "unknown"
                              ? "Open draft"
                              : NEED[need]}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {rows.more}
          </div>
        ) : (
          <p className="agency-form-note fin-empty">
            {drafts
              ? "Every agency-billed term has an invoice. A draft counts once it is posted."
              : "Every agency-billed term is invoiced."}
          </p>
        )}
      </section>
      <section className="agency-panel">
        <div className="agency-section-heading">
          <div>
            <h2>Direct-bill commission</h2>
            <p>
              {expected.length
                ? `${money(
                    expected.reduce(
                      (sum, record) => sum + commissionRemaining(record.data),
                      0,
                    ),
                  )} still expected on ${expected.length} ${expected.length === 1 ? "transaction" : "transactions"}. `
                : "Nothing is waiting to be paid by a carrier. "}
              {waiting.length
                ? `${waiting.length} statement ${waiting.length === 1 ? "row is" : "rows are"} not posted yet.`
                : "Every imported statement is posted."}
            </p>
          </div>
          <button onClick={() => navigate("statements")}>
            Carrier statements <ArrowRight size={14} />
          </button>
        </div>
      </section>
      <p className="fin-note fin-foot">
        These figures come from what is recorded here. Compare the trust amount
        with your bank statement every month.
      </p>
    </div>
  );
}
