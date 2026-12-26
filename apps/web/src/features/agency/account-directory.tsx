"use client";
import type { Term } from "./account-dates";
import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { ArrowRight, Search } from "lucide-react";
import {
  accountAttention,
  accountSummary,
  groupAccountBook,
} from "./account-model";
import { useRowWindow } from "./row-window";
import { AccountAssignmentDialog } from "./account-assignment";
import { AccountBadge } from "./account-workspace";
import {
  dateLabel,
  money,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";

export type DirectoryPosition = { id: string; top: number; size: number };

export function AccountDirectory({
  position,
  terms,
  records,
  book,
  session,
  open,
  saved,
}: {
  position: RefObject<DirectoryPosition | null>;
  terms: Map<string, Term>;
  records: AmsRecord[];
  book: Book;
  session: AgencySession;
  open: (record: AmsRecord) => void;
  saved: (records: AmsRecord[]) => void;
}) {
  const grouped = useMemo(
    () => groupAccountBook(book, session.readableKinds),
    [book, session.readableKinds],
  );
  const date = today(session.timeZone);
  const rows = useRowWindow(records, position.current?.size);
  useLayoutEffect(() => {
    const last = position.current;
    if (!last) return;
    position.current = null;
    const opener = document.getElementById("directory-" + last.id);
    if (opener) {
      opener.focus({ preventScroll: true });
      window.scrollTo({ top: last.top, behavior: "instant" });
    }
  }, [position]);
  function showAccount(row: AmsRecord) {
    position.current = {
      id: row.id,
      top: window.scrollY,
      size: rows.shown.length,
    };
    open(row);
  }
  const [selected, setSelected] = useState<string[]>([]);
  const [assigning, setAssigning] = useState<AmsRecord<"accounts">[] | null>(
    null,
  );
  const canAssign = ["admin", "manager"].includes(session.actor.role);
  const chosen = records.filter(
    (row) => selected.includes(row.id) && !row.archivedAt,
  ) as AmsRecord<"accounts">[];
  return (
    <section className="agency-records account-directory" aria-label="Accounts">
      <div className="agency-table-count">
        {records.length} {records.length === 1 ? "account" : "accounts"}
      </div>
      {canAssign && chosen.length > 0 && (
        <div
          className="account-directory-selection"
          role="region"
          aria-label="Selected accounts"
        >
          <strong>{chosen.length} selected</strong>
          <button
            className="agency-button"
            onClick={() => setAssigning(chosen)}
          >
            Assign team
          </button>
          <button
            className="account-text-button"
            onClick={() => setSelected([])}
          >
            Clear selection
          </button>
        </div>
      )}
      {assigning && (
        <AccountAssignmentDialog
          accounts={assigning}
          session={session}
          saved={(rows) => {
            saved(rows);
            setSelected([]);
          }}
          close={() => setAssigning(null)}
        />
      )}
      {records.length ? (
        <div className="agency-table-scroll">
          <table>
            <thead>
              <tr>
                {canAssign && (
                  <th className="account-directory-checkbox">
                    <input
                      type="checkbox"
                      aria-label="Select up to 50 visible accounts"
                      checked={
                        Boolean(
                          records.filter((row) => !row.archivedAt).length,
                        ) &&
                        records
                          .filter((row) => !row.archivedAt)
                          .slice(0, 50)
                          .every((row) => selected.includes(row.id))
                      }
                      onChange={(event) =>
                        setSelected(
                          event.target.checked
                            ? records
                                .filter((row) => !row.archivedAt)
                                .slice(0, 50)
                                .map((row) => row.id)
                            : [],
                        )
                      }
                    />
                  </th>
                )}
                <th>Account</th>
                <th>Coverage</th>
                <th>Next up</th>
                <th>Account manager</th>
                <th>Relationship</th>
                <th>
                  <span className="sr-only">Open account</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.shown.map((row) => {
                const account = row as AmsRecord<"accounts">;
                const scoped = grouped.get(row.id) || {};
                const summary = accountSummary(scoped, date);
                const term = terms.get(row.id);
                const next = accountAttention(scoped, date)[0];
                const manager = session.members.find(
                  (member) => member.id === account.data.serviceOwnerId,
                );
                return (
                  <tr key={row.id}>
                    {canAssign && (
                      <td className="account-directory-checkbox">
                        <input
                          type="checkbox"
                          aria-label={`Select ${account.data.name}`}
                          disabled={
                            Boolean(row.archivedAt) ||
                            (chosen.length >= 50 && !selected.includes(row.id))
                          }
                          checked={selected.includes(row.id)}
                          onChange={(event) =>
                            setSelected((ids) =>
                              event.target.checked
                                ? [...ids, row.id]
                                : ids.filter((id) => id !== row.id),
                            )
                          }
                        />
                      </td>
                    )}
                    <td>
                      <button
                        id={"directory-" + row.id}
                        className="agency-record-link"
                        onClick={() => showAccount(row)}
                      >
                        <span className="agency-avatar">
                          {account.data.name.slice(0, 2).toUpperCase()}
                        </span>
                        <span>
                          <strong>{account.data.name}</strong>
                          <small>
                            {[
                              account.data.industry,
                              [
                                account.data.address.city,
                                account.data.address.state,
                              ]
                                .filter(Boolean)
                                .join(", "),
                            ]
                              .filter(Boolean)
                              .join(" · ") || "Account details not recorded"}
                          </small>
                        </span>
                      </button>
                    </td>
                    <td>
                      {term ? (
                        <>
                          <strong>
                            {term.status === "draft" ? "Draft · " : ""}
                            {term.expirationDate < date
                              ? "Expired"
                              : "Expires"}{" "}
                            {dateLabel(term.expirationDate)}
                          </strong>
                          <small>
                            Effective {dateLabel(term.effectiveDate)} ·{" "}
                            {term.line}
                          </small>
                        </>
                      ) : (
                        !summary.activeCount && (
                          <small>
                            {account.data.status === "prospect"
                              ? "No term yet"
                              : "No active policies"}
                          </small>
                        )
                      )}
                      {summary.activeCount > 0 && (
                        <small>
                          {summary.activeCount} active{" "}
                          {summary.activeCount === 1 ? "policy" : "policies"} ·{" "}
                          {money(summary.premiumCents)}
                        </small>
                      )}
                    </td>
                    <td className="account-directory-next">
                      {next ? (
                        <>
                          <strong>{next.title}</strong>
                          <small>
                            {next.date
                              ? `${next.date < date ? "Overdue · " : next.date === date ? "Today · " : ""}${dateLabel(next.date)}`
                              : next.detail}
                          </small>
                        </>
                      ) : (
                        <small>No open follow-ups</small>
                      )}
                    </td>
                    <td>{manager?.name || "Unassigned"}</td>
                    <td>
                      <AccountBadge
                        value={
                          row.archivedAt ? "archived" : account.data.status
                        }
                      />
                    </td>
                    <td>
                      <button
                        className="agency-icon-button"
                        aria-label={`Open ${account.data.name}`}
                        onClick={() => showAccount(row)}
                      >
                        <ArrowRight size={16} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.more}
        </div>
      ) : (
        <div className="agency-empty">
          <Search size={25} />
          <h2>No accounts found</h2>
          <p>
            {session.writableKinds.includes("accounts")
              ? "Create an account or adjust your search."
              : "Adjust your search or ask a teammate with editing access to add an account."}
          </p>
        </div>
      )}
    </section>
  );
}
