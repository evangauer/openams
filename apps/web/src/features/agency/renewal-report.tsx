"use client";
import { useMemo, useState } from "react";
import { ArrowLeft, ArrowDownToLine, ChevronRight } from "lucide-react";
import { dateLabel, money, type AgencySession, type Book } from "./model";
import { PageHeader } from "./page-header";
import { exportRows } from "./csv-export";
import { useAgencyDay } from "./exception-day";
import {
  elapsed,
  matches,
  reportCsv,
  reportRows,
  segments,
  summarize,
  workload,
  termsWithoutCase,
  type Segment,
} from "./renewal-report-model";
import { useKept } from "./list-filters";
import "./renewal-report.css";

const limit = 25;
type Term = ReturnType<typeof termsWithoutCase>["ended"][number];
/** Policies with nothing planned, folded away until someone looks. */
function Terms({
  title,
  help,
  terms,
  navigate,
}: {
  title: string;
  help: string;
  terms: Term[];
  navigate: (path: string) => void;
}) {
  const [shown, setShown] = useState(limit);
  return (
    <details className="rr-box rr-gaps">
      <summary>
        {title} ({terms.length})
      </summary>
      <p>{help}</p>
      {terms.slice(0, shown).map((term) => (
        <button
          key={term.id}
          className="rr-line"
          onClick={() => navigate(term.path)}
        >
          <span>
            <strong>{term.account}</strong>
            <small>
              {term.number} · {term.line}
            </small>
          </span>
          <span>
            {term.carrier}
            <small>{term.premium ? money(term.premium) : "Check premium"}</small>
          </span>
          <span>
            {term.note}
            <small>{term.owner}</small>
          </span>
          <span>
            {term.ended ? "Ended" : "Expires"}
            <small>{dateLabel(term.expires)}</small>
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
      {terms.length > shown && (
        <button
          className="agency-button"
          onClick={() => setShown(shown + limit)}
        >
          Show more terms
        </button>
      )}
    </details>
  );
}
const answers = (count: number, known: number) =>
  known ? count + " of " + known : "No answers";
export function RenewalReport({
  book,
  session,
  navigate,
}: {
  book: Book;
  session: AgencySession;
  navigate: (path: string) => void;
}) {
  const day = useAgencyDay(session.timeZone);
  const { upcoming, ended } = useMemo(
    () => termsWithoutCase(book, session, day),
    [book, session, day],
  );
  const [from, setFrom] = useKept("from", "");
  const [to, setTo] = useKept("to", "");
  const [owner, setOwner] = useKept("owner", "*");
  const [segment, setSegment] = useKept<Segment>("segment", "open");
  const [size, setSize] = useKept("size", limit);
  const all = useMemo(
    () => reportRows(book, session, day),
    [book, session, day],
  );
  const owners = useMemo(
    () =>
      Array.from(
        new Map(all.filter((r) => r.ownerId).map((r) => [r.ownerId, r.owner])),
      ).sort((a, b) => a[1].localeCompare(b[1])),
    [all],
  );
  const rows = useMemo(
    () =>
      all.filter(
        (r) =>
          (!from || r.expires >= from) &&
          (!to || r.expires <= to) &&
          (owner === "*" || r.ownerId === owner),
      ),
    [all, from, to, owner],
  );
  const { counts, median, sideKnown, previousKnown } = useMemo(
    () => summarize(rows),
    [rows],
  );
  const loads = useMemo(() => workload(rows, day), [rows, day]);
  const max = loads.reduce((n, r) => Math.max(n, r.open), 1);
  const selected = rows.filter((r) => matches(r, segment));
  function show(s: Segment) {
    setSegment(s);
    setSize(limit);
  }
  function reset() {
    setFrom("");
    setTo("");
    setOwner("*");
    show("open");
  }
  function drill(s: Segment) {
    show(s);
    document
      .getElementById("renewal-results")
      ?.scrollIntoView({ block: "start" });
  }
  const metric = (
    s: Segment,
    value: string | number,
    note: string,
    label = segments[s],
  ) => (
    <button type="button" aria-pressed={segment === s} onClick={() => drill(s)}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </button>
  );
  const measure = (s: Segment, value: string, label = segments[s]) => (
    <button aria-pressed={segment === s} onClick={() => drill(s)}>
      <span>{label}</span>
      <strong>{value}</strong>
    </button>
  );
  const invalid = !!from && !!to && from > to;
  return (
    <section className="rr" aria-label="Renewal operations">
      <button className="rr-back" onClick={() => navigate("reports")}>
        <ArrowLeft size={14} /> Agency reports
      </button>
      <PageHeader
        eyebrow="Management"
        title="Renewal operations"
        description={`Saved cases as of ${dateLabel(day)} · ${session.timeZone || "UTC"}`}
      >
        <button
          className="agency-button"
          onClick={() => navigate("renewals/marketing")}
        >
          Renewal marketing <ChevronRight size={15} />
        </button>
      </PageHeader>
      <Terms
        title="Expiring within 90 days without a renewal case"
        help="All eligible terms across the agency, separate from the filters below. Check for a replacement or nonrenewal before starting a review."
        terms={upcoming}
        navigate={navigate}
      />
      <Terms
        title="Ended in the last 90 days without a next term"
        help="Check for a replacement under another number. Then open the policy and record its next term, or the nonrenewal if there is none."
        terms={ended}
        navigate={navigate}
      />
      <div className="rr-filters">
        <label className="agency-field">
          <span>Expiring from</span>
          <input
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setSize(limit);
            }}
          />
        </label>
        <label className="agency-field">
          <span>Through</span>
          <input
            type="date"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setSize(limit);
            }}
          />
        </label>
        <label className="agency-field">
          <span>Renewal owner</span>
          <select
            value={owner}
            onChange={(e) => {
              setOwner(e.target.value);
              setSize(limit);
            }}
          >
            <option value="*">All owners</option>
            <option value="">No active owner</option>
            {owners.map(([id, name]) => (
              <option value={id} key={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button className="agency-button" onClick={reset}>
          Reset
        </button>
      </div>
      {invalid ? (
        <p role="alert">Choose an end date on or after the start date.</p>
      ) : (
        <>
          <div className="rr-metrics rr-box">
            {metric(
              "open",
              counts.open,
              `${counts.handoff} open handoff${counts.handoff === 1 ? "" : "s"}`,
              "Open cases",
            )}
            {metric(
              "overdue",
              counts.overdue,
              `${rows.filter((r) => !r.closed && r.due === day).length} due today`,
            )}
            {metric(
              "waiting",
              counts.waiting,
              `${rows.filter((r) => r.waiting && r.overdue).length} also overdue`,
            )}
            {metric("unassigned", counts.unassigned, "No active renewal owner")}
            {metric(
              "closed",
              counts.closed,
              `${counts.renewed} renewed · ${counts.partial} partial · ${counts.lost} lost`,
            )}
          </div>
          <div className="rr-grid">
            <section className="rr-box rr-loads">
              <h2>Open cases by owner</h2>
              <div className="rr-legend">
                <span>Overdue</span>
                <span>Due today</span>
                <span>Later</span>
              </div>
              <div className="rr-chart">
                {loads.map((g) => (
                  <button
                    key={g.id}
                    aria-label={`${g.name}, ${g.open} open, ${g.overdue} overdue, ${g.today} due today, ${g.waiting} waiting`}
                    onClick={() => {
                      setOwner(g.id);
                      show("open");
                    }}
                  >
                    <span>{g.name}</span>
                    <span className="rr-track" aria-hidden="true">
                      {[g.overdue, g.today, g.open - g.today - g.overdue].map(
                        (v, i) => (
                          <span
                            key={i}
                            style={{ width: (v / max) * 100 + "%" }}
                          />
                        ),
                      )}
                    </span>
                    <strong>{g.open}</strong>
                    <small>{g.overdue ? g.overdue + " late" : "On time"}</small>
                  </button>
                ))}
                {!loads.length && <p>No open cases match these filters.</p>}
              </div>
              <p>
                Each case uses its earliest due date across the renewal,
                placement and download checks.
              </p>
            </section>
            <section className="rr-box rr-measures">
              <h2>Follow-ups and handoffs</h2>
              {measure(
                "measured",
                elapsed(median),
                `Median to first owner (${counts.measured} timed)`,
              )}
              {measure("late", String(counts.late))}
              {measure(
                "duplicate",
                String(counts.duplicate),
                "Cases with duplicate review tasks",
              )}
              {measure(
                "side",
                answers(counts.side, sideKnown),
                "Side message needed",
              )}
              {measure("previous", answers(counts.previous, previousKnown))}
              {measure(
                "without",
                answers(counts.without, counts.closed - counts.unknown),
              )}
              <small>
                Last three measures use staff answers.{" "}
                {counts.unknown > 0 &&
                  `Spreadsheet use unknown for ${counts.unknown} closed case${counts.unknown === 1 ? "" : "s"}.`}
              </small>
            </section>
          </div>
          <section className="rr-box rr-cases" id="renewal-results">
            <div className="rr-tools">
              <h2 aria-live="polite">Cases ({selected.length})</h2>
              <select
                aria-label="Show cases"
                value={segment}
                onChange={(e) => show(e.target.value as Segment)}
              >
                {(Object.keys(segments) as Segment[])
                  .filter(
                    (k) => k !== "download" || session.carrierFilesEnabled,
                  )
                  .map((k) => (
                    <option key={k} value={k}>
                      {segments[k]} ({counts[k]})
                    </option>
                  ))}
              </select>
              <button
                className="agency-button"
                disabled={!selected.length}
                onClick={() =>
                  exportRows(
                    reportCsv(selected, day),
                    `agency-renewals-${day}.csv`,
                  )
                }
              >
                <ArrowDownToLine size={15} />
                Export CSV
              </button>
            </div>
            <div className="rr-line rr-head">
              <span>Account / expiration</span>
              <span>Owner / status</span>
              <span>Next action or outcome</span>
              <span>Due / closed</span>
            </div>
            {selected.slice(0, size).map((r) => (
              <button
                key={r.id}
                className="rr-line"
                onClick={() =>
                  navigate(
                    segment === "download" && r.downloadPath
                      ? r.downloadPath
                      : r.path,
                  )
                }
              >
                <span>
                  <strong>{r.name}</strong>
                  <small>
                    {r.title} · {dateLabel(r.expires)}
                  </small>
                </span>
                <span>
                  {r.owner}
                  <small>{r.status}</small>
                </span>
                <span>
                  {r.action ||
                    (r.closed
                      ? "See placement outcomes"
                      : "Next action missing")}
                  {r.flags && <small className="rr-flags">{r.flags}</small>}
                  {r.checkIn?.reason && (
                    <small>Previous system · {r.checkIn.reason}</small>
                  )}
                  {segment === "late" && (
                    <small>Follow-up · {dateLabel(r.overdueDate)}</small>
                  )}
                  {segment === "measured" && (
                    <small>First owner · {elapsed(r.assignedMs)}</small>
                  )}
                </span>
                <span>
                  {r.closed ? (
                    "Closed"
                  ) : r.overdue ? (
                    <b className="agency-overdue">Overdue</b>
                  ) : (
                    "Due"
                  )}
                  <small>
                    {r.closed
                      ? r.closedAt
                        ? new Date(r.closedAt).toLocaleDateString("en-US", {
                            timeZone: session.timeZone || "UTC",
                          })
                        : "Date unknown"
                      : dateLabel(r.due)}
                  </small>
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
            {!selected.length && <p>No cases match this selection.</p>}
            {selected.length > size && (
              <button
                className="agency-button"
                onClick={() => setSize(size + limit)}
              >
                Show more cases
              </button>
            )}
          </section>
          <details>
            <summary>How these measures work</summary>
            <p>
              Dates filter the case expiration, including both endpoints. Open
              counts overlap. Selecting a measure changes the case list and CSV.
              Each renewal counts once even with multiple policies.
            </p>
            <p>
              Assignment time runs from case creation to the first recorded
              owner. Older cases without timing and cases awaiting assignment
              are excluded. A past-due follow-up means a saved renewal follow-up
              date passed before it was moved or closed, or is still overdue.
              Earlier history may be incomplete.
            </p>
            <p>
              Duplicate tasks means more than one open or waiting managed review
              task for the case. Other follow-ups and repeat receipts are
              separate. Staff answers come from the latest team check-in on each
              case. Unknown answers are excluded.
            </p>
          </details>
        </>
      )}
    </section>
  );
}
