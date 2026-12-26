"use client";
import { DueSummary } from "./page-header";
import { useMemo, useState } from "react";
import { CalendarClock, ChevronRight, Search } from "lucide-react";
import { marketingPath } from "./renewal-model";
import { dateLabel, today, type Book, type AgencySession } from "./model";
import {
  serviceBook,
  servicingPath,
  type ServiceRow,
  type ServiceTerm,
} from "./servicing-model";

type Common = { session: AgencySession; navigate: (path: string) => void };
export function MyServiceReviews({
  book,
  session,
  navigate,
}: Common & { book: Book }) {
  const day = today(session.timeZone);
  const rows = useMemo(
    () =>
      serviceBook(book, session.members, day, session.timeZone).rows.filter(
        (r) => r.ownerId === session.actor.userId && r.due <= day,
      ),
    [book, day, session],
  );
  if (!rows.length) return null;
  return (
    <section
      className="agency-panel op-my-markets"
      aria-label="My policy servicing"
    >
      <div className="agency-section-heading">
        <h2>
          Policy servicing <span>{rows.length}</span>
        </h2>
        <button onClick={() => navigate(servicingPath())}>
          View all <ChevronRight size={14} />
        </button>
      </div>
      <DueSummary rows={rows} day={day} />
      <div className="agency-work-list">
        {rows.slice(0, 5).map(({ term, title, due, renewalId }, i) => (
          <button
            key={i}
            onClick={() =>
              navigate(
                renewalId
                  ? marketingPath(renewalId)
                  : servicingPath(term.policy.id),
              )
            }
          >
            <CalendarClock size={16} />
            <div>
              <strong>
                {term.account.data.name} · {title}
              </strong>
              <small>
                {term.policy.data.number} · {dateLabel(due)}
              </small>
            </div>
            <span className={due < day ? "agency-overdue" : ""}>
              {due < day ? "Overdue" : "Today"}
            </span>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </section>
  );
}

function match(term: ServiceTerm, q: string) {
  const d = term.policy.data;
  return [d.number, d.carrier, d.line, term.account.data.name].some((s) =>
    s.toLowerCase().includes(q),
  );
}
export function ServiceQueue({
  rows,
  terms,
  session,
  navigate,
  day,
}: Common & {
  terms: Map<string, ServiceTerm>;
  rows: ServiceRow[];
  day: string;
}) {
  const [q, search] = useState("");
  const [filter, pick] = useState(rows.length ? "open" : "all");
  const [mine, onlyMine] = useState(false);
  const query = q.trim().toLowerCase();
  const me = session.actor.userId;
  const visible = rows.filter(
    (r) =>
      (!mine || r.ownerId === me) &&
      (match(r.term, query) || r.title.toLowerCase().includes(query)),
  );
  const all = [...terms.values()].filter(
    (t) =>
      (!mine ||
        t.ownerId === me ||
        t.requests.some((r) => r.data.ownerId === me) ||
        t.renewals.some((r) => r.data.ownerId === me)) &&
      match(t, query),
  );
  const due = visible.filter((r) => r.due <= day);
  const handoffs = visible.filter((r) => r.kind === "handoff");
  const renewals = visible.filter((r) => r.kind === "renewal");
  const work =
    filter === "handoff"
      ? handoffs
      : filter === "due"
        ? due
        : filter === "renewal"
          ? renewals
          : visible;
  const owners = new Map(session.members.map((m) => [m.id, m.name]));
  const show = (t: ServiceTerm) => navigate(servicingPath(t.policy.id));
  return (
    <section className="op-pipeline sr" aria-label="Post-bind servicing">
      <header className="agency-page-header">
        <div>
          <h1>Post-bind servicing</h1>
          <p>
            Assign new wins, deliver policies and follow up on changes before
            renewal.
          </p>
        </div>
        <button className="agency-button" onClick={() => navigate("services")}>
          All service requests
        </button>
      </header>
      <div className="op-panel">
        <div className="op-scope">
          {(
            [
              ["open", "Open work", visible.length],
              ["due", "Due now", due.length],
              ["handoff", "New wins", handoffs.length],
              ["renewal", "Renewals", renewals.length],
              ["all", "Policy terms", all.length],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              aria-pressed={filter === id}
              onClick={() => pick(id)}
            >
              {label}
              <span>{count}</span>
            </button>
          ))}
        </div>
        <div className="op-filters">
          <label>
            <Search size={16} />
            <input
              type="search"
              aria-label="Find servicing work"
              placeholder="Search account, policy, carrier or line"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <select
            aria-label="Servicing assignments"
            value={mine ? "mine" : "everyone"}
            onChange={(e) => onlyMine(e.target.value === "mine")}
          >
            <option value="everyone">All assignments</option>
            <option value="mine">Assigned to me</option>
          </select>
        </div>
        {filter === "all"
          ? all.map((t) => (
              <button
                key={t.policy.id}
                className="sr-row"
                onClick={() => show(t)}
              >
                <span>
                  <strong>{t.account.data.name}</strong>
                  <small>{t.policy.data.number}</small>
                </span>
                <span>
                  {t.policy.data.line}
                  <small>{t.policy.data.carrier}</small>
                </span>
                <span>{owners.get(t.ownerId || "") || "Unassigned"}</span>
                <span>
                  Expires
                  <small>{dateLabel(t.policy.data.expirationDate)}</small>
                </span>
                <ChevronRight size={16} />
              </button>
            ))
          : work.map(({ term, title, detail, ownerId, due, renewalId }, i) => (
              <button
                key={i}
                className="sr-row"
                onClick={() =>
                  renewalId ? navigate(marketingPath(renewalId)) : show(term)
                }
              >
                <span>
                  <strong>{term.account.data.name}</strong>
                  <small>
                    {term.policy.data.number} · {term.policy.data.line}
                  </small>
                </span>
                <span>
                  <strong>{title}</strong>
                  <small>{detail}</small>
                </span>
                <span>{owners.get(ownerId || "") || "Unassigned"}</span>
                <span data-late={due < day}>
                  {due < day ? "Overdue" : due === day ? "Today" : "Upcoming"}
                  <small>{dateLabel(due)}</small>
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
        {!(filter === "all" ? all : work).length && (
          <div className="op-empty">
            <strong>No matching work</strong>
            <p>Look under Policy terms to start work for an issued policy.</p>
          </div>
        )}
      </div>
    </section>
  );
}
