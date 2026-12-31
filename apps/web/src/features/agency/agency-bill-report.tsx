"use client";
import { useMemo } from "react";
import { ArrowLeft, ArrowDownToLine } from "lucide-react";
import {
  dateLabel,
  money,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import { PageHeader } from "./page-header";
import { exportRows } from "./csv-export";
import { useAgencyDay } from "./exception-day";
import { agencyBill, billCsv, type BillRow } from "./agency-bill-model";
import { useKept } from "./list-filters";
import "./renewal-report.css";

/** The table's headings. On a phone each row stacks and its cells carry these as labels. */
const columns = [
  "Invoice / client due",
  "Account / policy",
  "Client balance",
  "Carrier payable",
  "Taxes / for operating",
  "Source checks",
  "Payments",
];

export function AgencyBillReport({
  book,
  session,
  navigate,
  openRecord,
}: {
  book: Book;
  session: AgencySession;
  navigate: (path: string) => void;
  openRecord: (record: AmsRecord) => void;
}) {
  const day = useAgencyDay(session.timeZone);
  const report = useMemo(
    () => agencyBill(book, session.actor.role, day),
    [book, session.actor.role, day],
  );
  const [view, change] = useKept("view", "all");
  const [limit, show] = useKept("limit", 25);
  if (!report) return null;
  const { rows, unmatched } = report;
  const clients = rows.filter((r) => r.client);
  const overdue = rows.filter((r) => r.overdue);
  const carriers = rows.filter((r) => r.carrier);
  const issues = rows.filter((r) => r.issues.length);
  const totals = (list: BillRow[], key: "client" | "carrier") =>
    money(list.reduce((sum, r) => sum + r[key], 0));
  const options = [
    { label: "All invoices", id: "all", list: rows, value: rows.length },
    {
      label: "Client balances",
      id: "clients",
      list: clients,
      value: totals(clients, "client"),
    },
    {
      label: "Past due from clients",
      id: "late",
      list: overdue,
      value: totals(overdue, "client"),
    },
    {
      label: "Carrier payables",
      id: "carriers",
      list: carriers,
      value: totals(carriers, "carrier"),
    },
    {
      label: "Invoices to check",
      id: "issues",
      list: issues,
      value: issues.length,
    },
  ];
  const { list, label } = options.find((o) => o.id === view)!;
  return (
    <section className="rr" aria-label="Agency-bill reconciliation">
      <button className="rr-back" onClick={() => navigate("reports")}>
        <ArrowLeft size={14} /> Agency reports
      </button>
      <PageHeader
        eyebrow="Accounting"
        title="Agency-bill reconciliation"
        description={`OpenAMS records as of ${dateLabel(day)} · ${session.timeZone || "UTC"}`}
      />
      <div className="rr-metrics rr-box">
        {options.map((o) => (
          <button
            key={o.id}
            aria-pressed={view === o.id}
            onClick={() => {
              change(o.id);
              show(25);
            }}
          >
            <span>{o.label}</span>
            <strong className="agency-money-metric">{o.value}</strong>
            <small>
              {o.id === "all"
                ? "With returns and voids"
                : o.id === "issues"
                  ? "Review source records"
                  : o.list.length + " open"}
            </small>
          </button>
        ))}
      </div>
      <p>
        Balances use posted invoices and returns, including any flagged for
        review. A return runs the other way, so its balances are below zero:
        owed to the client, or due back from the carrier. Due dates apply to
        client balances only. These checks compare internal records. Verify bank
        activity and carrier statements separately.
      </p>
      {!!unmatched.length && (
        <details className="rr-box rr-gaps">
          <summary>
            Payments or journals missing their source ({unmatched.length})
          </summary>
          <p>
            These records are outside the invoice totals and export. Open each
            to check the source.
          </p>
          {unmatched.map((r) => (
            <button
              key={r.kind + r.id}
              className="rr-line"
              onClick={() => openRecord(r)}
            >
              <span>{r.kind === "journals" ? "Journal" : "Payment"}</span>
              <span>{dateLabel(r.data.date)}</span>
              <span>
                {r.kind === "journals" ? r.data.description : r.data.reference}
              </span>
            </button>
          ))}
        </details>
      )}
      <section className="rr-box rr-cases">
        <div className="rr-tools">
          <h2 aria-live="polite">
            {label} ({list.length})
          </h2>
          <button
            className="agency-button"
            disabled={!list.length}
            onClick={() =>
              exportRows(billCsv(list, day), "agency-bill-" + day + ".csv")
            }
          >
            <ArrowDownToLine size={15} />
            Export CSV
          </button>
        </div>
        <div className="agency-table-scroll">
          <table data-narrow="stack">
            <thead>
              <tr>
                {columns.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.slice(0, limit).map((r) => (
                <tr key={r.invoice.id}>
                  <td>
                    <button
                      className="agency-text-link"
                      onClick={() => openRecord(r.invoice)}
                    >
                      {r.invoice.data.number}
                    </button>
                    <small>
                      {r.invoice.data.type === "return" && "Return · "}
                      {r.invoice.data.status === "posted"
                        ? dateLabel(r.invoice.data.dueDate)
                        : r.invoice.data.status}
                    </small>
                  </td>
                  <td data-label={columns[1]}>
                    {r.account}
                    <small>
                      {r.policy} · {r.carrierName}
                    </small>
                  </td>
                  <td data-label={columns[2]}>
                    {money(r.client)}
                    {r.overdue && <small className="agency-overdue">Overdue</small>}
                  </td>
                  <td data-label={columns[3]}>{money(r.carrier)}</td>
                  <td data-label={columns[4]}>
                    {money(r.tax)}
                    <small>{money(r.operating)}</small>
                  </td>
                  <td data-label={columns[5]}>
                    {r.issues.length
                      ? r.issues.map((issue) => <div key={issue}>{issue}</div>)
                      : "Matched"}
                  </td>
                  <td data-label={columns[6]}>
                    {r.items.length ? (
                      <details>
                        <summary>{r.items.length} recorded</summary>
                        {r.items.map((p) => (
                          <div key={p.id}>
                            <button
                              className="agency-text-link"
                              onClick={() => openRecord(p)}
                            >
                              {p.data.reference} · {money(p.data.amountCents)}
                              {p.data.reversedPaymentId
                                ? " · Reversal"
                                : p.data.status === "reversed"
                                  ? " · Reversed"
                                  : ""}
                            </button>
                          </div>
                        ))}
                      </details>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!list.length && <p>No invoices match this selection.</p>}
        {list.length > limit && (
          <button className="agency-button" onClick={() => show(limit + 25)}>
            Show more invoices
          </button>
        )}
      </section>
      <details>
        <summary>What does matched mean?</summary>
        <p>
          Each invoice or return and any void has the expected journal amounts,
          including taxes, fees and commission. Receipts, refunds, carrier and
          tax payments and transfers to operating agree with it after reversals.
          Each bank movement has one journal for everything it settled, and any
          reversal links back to the original.
          Refresh to include recent saves. Ordinary drafts and direct-bill
          commissions are excluded.
        </p>
      </details>
    </section>
  );
}
