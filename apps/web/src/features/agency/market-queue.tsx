"use client";
import { DueSummary } from "./page-header";
import { useState } from "react";
import { ArrowRight, CalendarClock, ChevronRight, Search } from "lucide-react";
import { dateLabel, today, type AgencySession, type Book } from "./model";
import { dueForProducer, marketQueue, type MarketRow } from "./market-model";

const scopes = [
  ["all", "All active"],
  ["due", "Due now"],
  ["unscheduled", "No date"],
  ["upcoming", "Upcoming"],
  ["planned", "Planned"],
] as const;

export function MarketQueue({
  rows,
  session,
  open,
}: {
  rows: MarketRow[];
  session: AgencySession;
  open: (row: MarketRow) => void;
}) {
  const day = today(session.timeZone);
  const [scope, setScope] = useState("all");
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState("");
  const [year, setYear] = useState("");
  const names = new Map(session.members.map((m) => [m.id, m.name]));
  const search = query.trim().toLocaleLowerCase();
  const filtered = rows.filter(
    ({ market, record: { data: d }, account }) =>
      (!owner || d.producerId === owner) &&
      (!year || String(d.targetYear) === year) &&
      [account, d.line, d.title, market.carrier, market.reference]
        .join(" ")
        .toLocaleLowerCase()
        .includes(search),
  );
  const visible = filtered.filter((r) => scope === "all" || scope === r.group);
  return (
    <section className="op-panel op-follow-ups" aria-label="Market follow-ups">
      <div className="op-scope">
        {scopes.map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={scope === key}
            onClick={() => setScope(key)}
          >
            {label}
            <span>
              {key === "all"
                ? filtered.length
                : filtered.filter((r) => r.group === key).length}
            </span>
          </button>
        ))}
      </div>
      <div className="op-filters">
        <label>
          <Search size={15} />
          <input
            type="search"
            aria-label="Search markets"
            placeholder="Search account, market or reference"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label="Filter markets by producer"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        >
          <option value="">All producers</option>
          {Array.from(
            new Set([
              session.actor.userId,
              ...rows.map((r) => r.record.data.producerId),
            ]),
          ).map((id) => (
            <option key={id} value={id}>
              {id === session.actor.userId
                ? "My markets"
                : names.get(id) || "Former producer"}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter markets by year"
          value={year}
          onChange={(e) => setYear(e.target.value)}
        >
          <option value="">All years</option>
          {Array.from(new Set(rows.map((r) => r.record.data.targetYear)))
            .sort((a, b) => b - a)
            .map((y) => (
              <option key={y}>{y}</option>
            ))}
        </select>
      </div>
      {visible.length ? (
        <div className="op-list">
          <div className="op-columns op-labels" aria-hidden="true">
            <span>Account &amp; line</span>
            <span>Follow-up</span>
            <span>Market</span>
            <span>Producer</span>
            <span>Last contact</span>
            <span />
          </div>
          {visible.map((row) => {
            const { market, record, account, due } = row;
            return (
              <button
                className="op-columns op-row"
                type="button"
                key={`${record.id}:${market.id}`}
                onClick={() => open(row)}
              >
                <span>
                  <strong>{account}</strong>
                  <small>
                    {record.data.line} · {record.data.targetYear} ·{" "}
                    {record.data.title}
                  </small>
                </span>
                <span>
                  <span
                    className="op-stage"
                    data-due={due && due < day ? "late" : row.group}
                  >
                    {due
                      ? due < day
                        ? "Overdue"
                        : due === day
                          ? "Today"
                          : dateLabel(due)
                      : row.group === "planned"
                        ? "Planned"
                        : "Set date"}
                  </span>
                  {due && due < day && <small>{dateLabel(due)}</small>}
                </span>
                <span>
                  <strong>{market.carrier}</strong>
                  {market.reference && <small>{market.reference}</small>}
                </span>
                <span>
                  {names.get(record.data.producerId) || "Former producer"}
                </span>
                <span>
                  {market.submittedOn ? (
                    <>
                      <span className="op-mobile">Last contact </span>
                      {dateLabel(
                        market.tracking?.lastContactOn || market.submittedOn,
                      )}
                    </>
                  ) : (
                    "Awaiting submission"
                  )}
                </span>
                <ChevronRight size={15} />
              </button>
            );
          })}
        </div>
      ) : (
        <div className="op-empty">
          <CalendarClock size={24} />
          <h3>
            {scope === "due" ? "No follow-ups due" : "No matching markets"}
          </h3>
          <p>
            {rows.length
              ? "Choose another group or adjust your filters."
              : "Add a planned or submitted market to an open opportunity."}
          </p>
        </div>
      )}
    </section>
  );
}

export function MyMarketFollowUps({
  book,
  session,
  navigate,
}: {
  book: Book;
  session: AgencySession;
  navigate: (path: string) => void;
}) {
  const day = today(session.timeZone);
  const due = dueForProducer(marketQueue(book, day), session.actor.userId);
  if (!due.length) return null;
  return (
    <section
      className="agency-panel op-my-markets"
      aria-label="My market follow-ups"
    >
      <div className="agency-section-heading">
        <h2>
          Market follow-ups <span>{due.length}</span>
        </h2>
        <button onClick={() => navigate("opportunities/markets")}>
          View all <ArrowRight size={14} />
        </button>
      </div>
      <DueSummary rows={due} day={day} />
      <div className="agency-work-list">
        {due.slice(0, 5).map(({ market, record, account, due }) => (
          <button
            key={`${record.id}:${market.id}`}
            onClick={() => navigate(`opportunities/${record.id}/${market.id}`)}
          >
            <CalendarClock size={16} />
            <div>
              <strong>
                {market.carrier} · {account}
              </strong>
              <small>
                {record.data.line} · {record.data.targetYear}
              </small>
            </div>
            <span className={due === day ? "" : "agency-overdue"}>
              {due === day ? "Today" : `Overdue · ${dateLabel(due)}`}
            </span>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </section>
  );
}
