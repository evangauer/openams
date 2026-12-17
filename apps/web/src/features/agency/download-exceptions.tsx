"use client";

import { useMemo, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  RefreshCw,
  Search,
} from "lucide-react";
import type { OpportunityProps } from "./opportunities";
import { dateLabel } from "./model";
import {
  categories,
  dueLabel,
  exceptionRows,
  exceptionGroups,
} from "./exception-model";
import { ExceptionDetail } from "./exception-detail";
import { useAgencyDay } from "./exception-day";
import "./download-reconciliation.css";
import "./download-exceptions.css";

const labels = {
  open: "Open",
  overdue: "Overdue",
  today: "Due today",
  escalated: "Manager review",
  mine: "Assigned to me",
  closed: "Closed",
};
type Filter = keyof typeof labels;

export function DownloadExceptions({
  session,
  book,
  saved,
  navigate,
  initial,
  refresh,
}: OpportunityProps & {
  initial?: string;
  refresh: () => Promise<void>;
}) {
  const day = useAgencyDay(session.timeZone);
  const [filter, setFilter] = useState<Filter>(
    initial && Object.hasOwn(labels, initial) ? (initial as Filter) : "open",
  );
  const [owner, byOwner] = useState("");
  const [type, byType] = useState("");
  const [search, find] = useState("");
  const [expanded, expand] = useState("");
  const [busy, wait] = useState(false);
  const rows = useMemo(
    () => exceptionRows(book, session.members, day),
    [book, session.members, day],
  );
  const groups = useMemo(
    () => exceptionGroups(rows, day, session.actor.userId),
    [rows, day, session.actor.userId],
  );
  const needle = search.toLowerCase().trim();
  const shown = groups[filter].filter(
    (r) =>
      (!type || r.category === type) &&
      (!owner ||
        (owner === "unassigned" ? r.needsOwner : r.owner?.id === owner)) &&
      (!needle ||
        [
          r.number,
          r.carrier,
          r.reference,
          r.account,
          r.owner?.name,
          r.issue,
        ].some((v) => v?.toLowerCase().includes(needle))),
  );
  const owners = new Map(
    rows.flatMap((r) => (r.owner ? [[r.owner.id, r.owner.name] as const] : [])),
  );
  function select(key: Filter) {
    setFilter(key);
    byOwner("");
    byType("");
    find("");
    expand("");
  }
  return (
    <section className="dr ex" aria-label="Download exceptions">
      <button
        className="dr-link"
        onClick={() => navigate("documents/reconcile")}
      >
        <ArrowLeft size={14} /> Download reconciliation
      </button>
      <header className="agency-page-header">
        <div>
          <h1>Download exceptions</h1>
          <p>
            {dateLabel(day)} · {session.timeZone || "UTC"} · Agency-wide
          </p>
        </div>
        <div className="dr-actions">
          <button
            className="agency-button"
            disabled={busy}
            onClick={() => {
              wait(true);
              void refresh().finally(() => wait(false));
            }}
          >
            <RefreshCw size={15} /> {busy ? "Refreshing…" : "Refresh queue"}
          </button>
          <button
            className="agency-button primary"
            onClick={() => navigate("documents/changes")}
          >
            Check new files
          </button>
        </div>
      </header>
      <nav className="ex-totals" aria-label="Agency exception totals">
        {(["open", "overdue", "today", "escalated"] as const).map((key) => (
          <button
            key={key}
            aria-pressed={key === filter}
            onClick={() => select(key)}
            data-urgent={key === "overdue" && groups[key].length > 0}
          >
            <span>{labels[key]}</span>
            <strong>{groups[key].length}</strong>
          </button>
        ))}
      </nav>
      <section className="dr-panel">
        <div className="dr-between">
          <h2>
            {labels[filter]}{" "}
            <small>
              {shown.length} of {groups[filter].length}
            </small>
          </h2>
          <div className="dr-actions dr-filters">
            {(["mine", "closed"] as const).map((k) => (
              <button
                key={k}
                aria-pressed={k === filter}
                onClick={() => select(filter === k ? "open" : k)}
              >
                {labels[k]} <span>{groups[k].length}</span>
              </button>
            ))}
          </div>
        </div>
        <p>
          Manager review includes overdue work, staff replies, missing owners
          and changes that need a recheck.
        </p>
        <div className="dr-between ex-filters">
          <label className="dr-search">
            <Search size={16} />
            <input
              value={search}
              type="search"
              aria-label="Search exceptions"
              placeholder="Policy, account, carrier or reference"
              onChange={(e) => find(e.target.value)}
            />
          </label>
          <select
            value={type}
            aria-label="Exception type"
            onChange={(e) => byType(e.target.value)}
          >
            <option value="">All types</option>
            {Object.entries(categories).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <select
            value={owner}
            aria-label="Exception owner"
            onChange={(e) => byOwner(e.target.value)}
          >
            <option value="">All owners</option>
            <option value="unassigned">Needs owner</option>
            {Array.from(owners, ([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {shown.length ? (
          <div>
            <div className="ex-labels" aria-hidden="true">
              <span>Policy &amp; account</span>
              <span>Transaction &amp; issue</span>
              <span>Owner &amp; status</span>
              <span>{filter === "closed" ? "Closed" : "Due"}</span>
            </div>
            {shown.map((row) => {
              const active = row.key === expanded;
              return (
                <div key={row.key}>
                  <button
                    type="button"
                    className="dr-item ex-row"
                    aria-expanded={active}
                    onClick={() => expand(active ? "" : row.key)}
                  >
                    <span>
                      <strong>{row.number}</strong>
                      <small>{row.account}</small>
                    </span>
                    <span>
                      {categories[row.category]}
                      <small>{row.issue}</small>
                    </span>
                    <span>
                      {row.owner?.name ||
                        (row.closed ? "Former owner" : "Unassigned")}
                      <small>{row.status}</small>
                    </span>
                    <span>
                      {row.closed ? (
                        dateLabel(row.work?.updatedAt)
                      ) : (
                        <>
                          <span
                            className="dr-state"
                            data-late={row.overdue}
                            data-state={
                              row.due === day || row.escalation
                                ? "held"
                                : "pending"
                            }
                          >
                            {row.due ? dueLabel(row.due, day) : "Recheck"}
                          </span>
                          {row.overdue && <small>{dateLabel(row.due)}</small>}
                        </>
                      )}
                    </span>
                    <ChevronDown size={16} />
                  </button>
                  {active && (
                    <ExceptionDetail
                      key={row.work?.version}
                      row={row}
                      session={session}
                      saved={saved}
                      day={day}
                      navigate={navigate}
                    />
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="dr-empty">
            <CheckCircle2 size={22} />
            <strong>
              {rows.length
                ? "No exceptions in this view"
                : "No exceptions recorded"}
            </strong>
            {groups[filter].length || filter !== "open" ? (
              <button className="dr-link" onClick={() => select("open")}>
                Show all open exceptions
              </button>
            ) : (
              <p>
                Reconcile a change file or place an issuance review on hold to
                create follow-up work.
              </p>
            )}
          </div>
        )}
      </section>
    </section>
  );
}
