"use client";
import { DueDate, DueSummary } from "./page-header";
import { ArrowRight, CalendarClock, ChevronRight, Search } from "lucide-react";
import { dateLabel, dueLabel, today, type AgencySession, type Book } from "./model";
import { dueFor, marketQueue, type MarketRow } from "./market-model";
import { searchFor } from "./search-text";
import { useKept } from "./list-filters";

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
  const [scope, setScope] = useKept("market-scope", "all");
  const [query, setQuery] = useKept("market-query", "");
  const [owner, setOwner] = useKept("market-owner", "");
  const [year, setYear] = useKept("market-year", "");
  const names = new Map(session.members.map((m) => [m.id, m.name]));
  // Whatever is chosen stays among the choices when its last market is gone, so an empty
  // list still says what it is showing.
  const owners = new Set([session.actor.userId, owner, ...rows.map((r) => r.ownerId)]);
  const years = new Set([year, ...rows.map((r) => String(r.record.data.targetYear))]);
  const finds = searchFor(query);
  const filtered = rows.filter(
    ({ market, record: { data: d }, account, ownerId }) =>
      (!owner || ownerId === owner) &&
      (!year || String(d.targetYear) === year) &&
      finds(account, d.line, d.title, market.carrier, market.reference),
  );
  const visible = filtered.filter((r) => scope === "all" || scope === r.group);
  return (
    <section className="op-panel op-follow-ups" aria-label="Market follow-ups">
      <div className="op-scope portal-tabs" role="group" aria-label="Show markets">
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
        <label className="agency-search">
          <Search size={17} />
          <input
            type="search"
            aria-label="Search markets"
            placeholder="Search account, market or reference"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label="Filter markets by owner"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        >
          <option value="">All owners</option>
          {[...owners].filter(Boolean).map((id) => (
            <option key={id} value={id}>
              {id === session.actor.userId
                ? "My markets"
                : names.get(id) || "Former teammate"}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter markets by year"
          value={year}
          onChange={(e) => setYear(e.target.value)}
        >
          <option value="">All years</option>
          {[...years]
            .sort()
            .reverse()
            .map((y) => y && <option key={y}>{y}</option>)}
        </select>
      </div>
      {visible.length ? (
        <div className="op-list">
          <div className="op-columns op-labels" aria-hidden="true">
            <span>Account &amp; line</span>
            <span>Follow-up</span>
            <span>Market</span>
            <span>Owner</span>
            <span>Last contact</span>
            <span />
          </div>
          {visible.map((row) => {
            const { market, record, account, ownerId, due } = row;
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
                      ? dueLabel(due, day)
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
                <span>{names.get(ownerId) || "Former teammate"}</span>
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
  const due = dueFor(
    marketQueue(book, day, session.members),
    session.actor.userId,
  );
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
            <DueDate date={due!} day={day} />
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </section>
  );
}
