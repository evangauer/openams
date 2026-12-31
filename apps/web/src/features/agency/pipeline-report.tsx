"use client";
import { useMemo } from "react";
import { ArrowDownToLine, ArrowLeft, ChevronRight, X } from "lucide-react";
import {
  CARRIER_TYPES,
  PIPELINE_PERIODS,
  hitRatio,
  pipelinePeriod,
  type PipelineGroup,
  type PipelinePeriod,
} from "@openams/contracts";
import { dateLabel, money, type AgencySession, type Book } from "./model";
import { PageHeader } from "./page-header";
import { exportRows } from "./csv-export";
import { useAgencyDay } from "./exception-day";
import {
  basisLabel,
  expiringCsv,
  expiringMonths,
  groupRatio,
  inFocus,
  monthLabel,
  outcomeCsv,
  percent,
  pipelineView,
  reasonLabel,
  type Focus,
} from "./pipeline-report-model";
import { useKept } from "./list-filters";
import "./renewal-report.css";
import "./pipeline-report.css";

const limit = 25;
const count = (n: number, one: string, many = one + "s") =>
  `${n} ${n === 1 ? one : many}`;

export function PipelineReport({
  book,
  session,
  navigate,
}: {
  book: Book;
  session: AgencySession;
  navigate: (path: string) => void;
}) {
  const day = useAgencyDay(session.timeZone);
  const [period, setPeriod] = useKept<PipelinePeriod | "custom">("period", "last_12_months");
  const [custom, setCustom] = useKept("custom", { from: "", to: "" });
  const [producer, setProducer] = useKept("producer", "");
  const [show, setShow] = useKept<"all" | "won" | "lost">("show", "all");
  const [focus, setFocus] = useKept<Focus | null>("focus", null);
  const [size, setSize] = useKept("size", limit);
  const [month, setMonth] = useKept("month", "");
  const [comingSize, setComingSize] = useKept("comingSize", limit);
  const range = period === "custom" ? custom : pipelinePeriod(period, day);
  const { from, to } = range;
  const invalid = !from || !to || from > to;
  const view = useMemo(
    () =>
      pipelineView(
        book,
        session,
        day,
        invalid ? { from: day, to: day } : { from, to },
        producer,
      ),
    [book, session, day, from, to, invalid, producer],
  );
  const producers = useMemo(
    () =>
      Array.from(
        new Set(
          ((book.opportunities ?? []) as { data: { producerId: string; renewal?: unknown } }[])
            .filter((r) => !r.data.renewal)
            .map((r) => r.data.producerId),
        ),
      )
        .map((id) => [id, view.producer(id)] as const)
        .sort((a, b) => a[1].localeCompare(b[1])),
    [book.opportunities, view],
  );
  const closed = view.won + view.lost;
  const listed = view.outcomes.filter(
    (o) => (show === "all" || o.stage === show) && inFocus(o, focus),
  );
  const months = expiringMonths(view);
  const coming = view.expiring.rows.filter((r) => !month || r.month === month);
  const unreasoned =
    view.byLossReason.find((g) => g.key === "")?.lost ?? 0;
  function dates(next: Partial<typeof custom>) {
    // Start a custom range from the dates on screen.
    setCustom({ ...(period === "custom" ? custom : range), ...next });
    setPeriod("custom");
    setSize(limit);
  }
  function drill(by: Focus["by"], g: PipelineGroup) {
    setFocus({ by, key: g.key, label: g.label });
    setShow(by === "reason" ? "lost" : "all");
    setSize(limit);
    document
      .getElementById("pipeline-results")
      ?.scrollIntoView({ block: "start" });
  }
  const table = (
    title: string,
    by: Focus["by"],
    groups: PipelineGroup[],
    name: string,
  ) => (
    <section className="rr-box pr-table">
      <h2>{title}</h2>
      {groups.length ? (
        <div className="agency-table-scroll">
          <table data-narrow="columns">
            <thead>
              <tr>
                <th scope="col">{name}</th>
                <th scope="col">Won</th>
                <th scope="col">Lost</th>
                <th scope="col">Hit ratio</th>
                <th scope="col">Won premium</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key}>
                  <th scope="row">
                    <button type="button" onClick={() => drill(by, g)}>
                      {g.label}
                    </button>
                  </th>
                  <td>{g.won}</td>
                  <td>{g.lost}</td>
                  <td>{groupRatio(g)}</td>
                  <td>{g.won ? money(g.wonPremiumCents) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>Nothing closed in this period.</p>
      )}
    </section>
  );
  const most = view.byLossReason.reduce((n, g) => Math.max(n, g.lost), 1);
  return (
    <section className="rr pr" aria-label="Pipeline report">
      <button className="rr-back" onClick={() => navigate("reports")}>
        <ArrowLeft size={14} /> Agency reports
      </button>
      <PageHeader
        eyebrow="New business"
        title="Pipeline report"
        description={
          invalid
            ? "Choose the dates to report on."
            : `Opportunities closed ${dateLabel(range.from)} through ${dateLabel(range.to)} · ${session.timeZone || "UTC"}`
        }
      >
        <button
          className="agency-button"
          onClick={() => navigate("opportunities")}
        >
          Opportunities <ChevronRight size={15} />
        </button>
      </PageHeader>
      <div className="rr-filters">
        <label className="agency-field">
          <span>Period</span>
          <select
            value={period}
            onChange={(e) => {
              const next = e.target.value as PipelinePeriod | "custom";
              if (next === "custom") dates({});
              else setPeriod(next);
              setSize(limit);
            }}
          >
            {(Object.keys(PIPELINE_PERIODS) as PipelinePeriod[]).map((k) => (
              <option key={k} value={k}>
                {PIPELINE_PERIODS[k]}
              </option>
            ))}
            <option value="custom">Custom dates</option>
          </select>
        </label>
        <label className="agency-field">
          <span>Closed from</span>
          <input
            type="date"
            value={range.from}
            onChange={(e) => dates({ from: e.target.value })}
          />
        </label>
        <label className="agency-field">
          <span>Through</span>
          <input
            type="date"
            value={range.to}
            onChange={(e) => dates({ to: e.target.value })}
          />
        </label>
        <label className="agency-field">
          <span>Producer</span>
          <select
            value={producer}
            onChange={(e) => {
              setProducer(e.target.value);
              setFocus(null);
              setSize(limit);
            }}
          >
            <option value="">All producers</option>
            {producers.map(([id, name]) => (
              <option value={id} key={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {invalid ? (
        <p role="alert">Choose an end date on or after the start date.</p>
      ) : (
        <>
          <div className="rr-box pr-metrics">
            <div>
              <span>Hit ratio</span>
              <strong>{percent(view.hitRatio)}</strong>
              <small>
                {closed
                  ? `${view.won} won of ${closed} closed`
                  : "Nothing closed in this period"}
              </small>
            </div>
            <div>
              <span>Won</span>
              <strong>{view.won}</strong>
              <small>
                {view.won
                  ? `${money(view.wonPremiumCents)} issued premium`
                  : "No wins recorded"}
                {view.wonWithoutPremium > 0 &&
                  ` · ${count(view.wonWithoutPremium, "issued term")} unavailable`}
              </small>
            </div>
            <div>
              <span>Lost</span>
              <strong>{view.lost}</strong>
              <small>
                {!view.lost
                  ? "No losses recorded"
                  : unreasoned
                    ? `${unreasoned} without a reason chosen`
                    : "Every loss has a reason chosen"}
              </small>
            </div>
            <div>
              <span>Quoted hit ratio</span>
              <strong>
                {percent(hitRatio(view.quoted.won, view.quoted.lost))}
              </strong>
              <small>
                {view.quoted.won} won of {view.quoted.won + view.quoted.lost}{" "}
                closed with a quote
              </small>
            </div>
            <div>
              <span>Received</span>
              <strong>{view.received.total}</strong>
              <small>
                {view.received.total
                  ? `Now ${view.received.open} open · ${view.received.won} won · ${view.received.lost} lost`
                  : "No opportunities started in this period"}
              </small>
            </div>
          </div>
          <div className="pr-grid">
            <section className="rr-box pr-table">
              <h2>Lost by reason</h2>
              {view.byLossReason.length ? (
                <div className="pr-bars">
                  {view.byLossReason.map((g) => (
                    <button
                      type="button"
                      key={g.key}
                      aria-label={`${g.label}, ${g.lost} lost`}
                      onClick={() => drill("reason", g)}
                    >
                      <span>{g.label}</span>
                      <span className="rr-track" aria-hidden="true">
                        <span style={{ width: (g.lost / most) * 100 + "%" }} />
                      </span>
                      <strong>{g.lost}</strong>
                    </button>
                  ))}
                </div>
              ) : (
                <p>No losses in this period.</p>
              )}
            </section>
            {table("By producer", "producer", view.byProducer, "Producer")}
            {table("By source", "source", view.bySource, "Source")}
            {table("By line", "line", view.byLine, "Line")}
            <section className="rr-box pr-table pr-wide">
              <h2>By carrier</h2>
              {view.byCarrier.length ? (
                <div className="agency-table-scroll">
                  <table data-narrow="columns">
                    <thead>
                      <tr>
                        <th scope="col">Carrier</th>
                        <th scope="col">Approached</th>
                        <th scope="col">Quoted</th>
                        <th scope="col">Declined</th>
                        <th scope="col">Bound</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.byCarrier.map((c) => (
                        <tr key={c.key}>
                          <th scope="row">
                            {c.label}
                            {c.type && c.type !== "carrier" && (
                              <small>{CARRIER_TYPES[c.type]}</small>
                            )}
                          </th>
                          <td>{c.approached}</td>
                          <td>{c.quoted}</td>
                          <td>{c.declined}</td>
                          <td>{c.bound}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p>No markets on the opportunities closed in this period.</p>
              )}
              <p>
                Markets on the opportunities closed in this period, as last
                recorded. Bound counts the carrier on each win&apos;s issued
                term.
              </p>
            </section>
          </div>
          <section className="rr-box rr-cases" id="pipeline-results">
            <div className="rr-tools">
              <h2 aria-live="polite">Closed opportunities ({listed.length})</h2>
              {focus && (
                <button
                  type="button"
                  className="agency-button"
                  aria-label={`Stop showing only ${focus.label}`}
                  onClick={() => setFocus(null)}
                >
                  {focus.label} <X size={14} aria-hidden="true" />
                </button>
              )}
              <select
                aria-label="Show outcomes"
                value={show}
                onChange={(e) => {
                  setShow(e.target.value as typeof show);
                  setSize(limit);
                }}
              >
                <option value="all">Won and lost</option>
                <option value="won">Won</option>
                <option value="lost">Lost</option>
              </select>
              <button
                className="agency-button"
                disabled={!listed.length}
                onClick={() =>
                  exportRows(
                    outcomeCsv(view, listed),
                    `pipeline-${range.from}-to-${range.to}.csv`,
                  )
                }
              >
                <ArrowDownToLine size={15} />
                Export CSV
              </button>
            </div>
            <div className="rr-line rr-head">
              <span>Account / opportunity</span>
              <span>Producer / source</span>
              <span>Outcome</span>
              <span>Closed / premium</span>
            </div>
            {listed.slice(0, size).map((o) => (
              <button
                key={o.id}
                className="rr-line"
                onClick={() => navigate(`opportunities/${o.id}`)}
              >
                <span>
                  <strong>{view.account(o.accountId)}</strong>
                  <small>
                    {o.title} · {o.line}
                  </small>
                </span>
                <span>
                  {view.producer(o.producerId)}
                  <small>{o.source || "No source recorded"}</small>
                </span>
                <span>
                  {o.stage === "won"
                    ? `Won${o.carrier ? ` · ${o.carrier}` : ""}`
                    : `Lost · ${reasonLabel(o)}`}
                  <small>{o.reason}</small>
                </span>
                <span>
                  {dateLabel(o.closedOn)}
                  <small>
                    {o.premiumCents === null
                      ? o.stage === "won"
                        ? "Issued term unavailable"
                        : "No quote"
                      : `${money(o.premiumCents)} ${o.stage === "won" ? "issued" : "lowest quote"}`}
                  </small>
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
            {!listed.length && <p>No closed opportunities match.</p>}
            {listed.length > size && (
              <button
                className="agency-button"
                onClick={() => setSize(size + limit)}
              >
                Show more
              </button>
            )}
          </section>
        </>
      )}
      <section className="rr-box rr-cases">
        <div className="rr-tools">
          <h2 aria-live="polite">
            Lost business coming up for renewal ({coming.length})
          </h2>
          <select
            aria-label="Expiration month"
            value={month}
            onChange={(e) => {
              setMonth(e.target.value);
              setComingSize(limit);
            }}
          >
            <option value="">Next 12 months</option>
            {months.map((m) => (
              <option key={m.month} value={m.month}>
                {monthLabel(m.month)} ({m.count})
              </option>
            ))}
          </select>
          <button
            className="agency-button"
            disabled={!coming.length}
            onClick={() =>
              exportRows(
                expiringCsv(view, coming),
                `lost-business-expiring-${month || view.expiring.from.slice(0, 7)}.csv`,
              )
            }
          >
            <ArrowDownToLine size={15} />
            Export CSV
          </button>
        </div>
        <p>
          Every lost opportunity without a later attempt, whenever it was lost
          {producer ? ", for the producer chosen above" : ""}. The dates above
          do not limit this list.
          {view.expiring.undated > 0 &&
            ` ${count(view.expiring.undated, "lost opportunity", "lost opportunities")} with no expiration recorded ${view.expiring.undated === 1 ? "is" : "are"} left out.`}
          {view.expiring.later > 0 &&
            ` ${view.expiring.later} more expire after ${monthLabel(view.expiring.to.slice(0, 7))}.`}
        </p>
        <div className="rr-line rr-head">
          <span>Account / opportunity</span>
          <span>Current carrier / premium</span>
          <span>Lost</span>
          <span>Next expiration</span>
        </div>
        {coming.slice(0, comingSize).map((e) => (
          <button
            key={e.id}
            className="rr-line"
            onClick={() => navigate(`opportunities/${e.id}`)}
          >
            <span>
              <strong>{view.account(e.accountId)}</strong>
              <small>
                {e.title} · {e.line}
              </small>
            </span>
            <span>
              {e.currentCarrier || "Carrier not recorded"}
              <small>
                {e.currentPremiumCents === null
                  ? "Premium not recorded"
                  : money(e.currentPremiumCents)}
              </small>
            </span>
            <span>
              {reasonLabel(e)}
              <small>
                {dateLabel(e.closedOn)} · {view.producer(e.producerId)}
              </small>
              {e.doNotContact && (
                <small className="rr-flags">Do not contact</small>
              )}
            </span>
            <span>
              {dateLabel(e.expires)}
              <small>{basisLabel[e.basis]}</small>
            </span>
            <ChevronRight size={16} />
          </button>
        ))}
        {!coming.length && (
          <p>
            No lost business expires in{" "}
            {month ? monthLabel(month) : "the next 12 months"}.
          </p>
        )}
        {coming.length > comingSize && (
          <button
            className="agency-button"
            onClick={() => setComingSize(comingSize + limit)}
          >
            Show more
          </button>
        )}
      </section>
      <details>
        <summary>How these measures work</summary>
        <p>
          The report covers new business. Renewal placements are in Renewal
          operations. An opportunity counts in the period its outcome was
          recorded, on the agency&apos;s calendar, including both end dates.
          Hit ratio is wins divided by wins and losses. Quoted hit ratio counts
          only opportunities that still had a quote when they closed. Received
          counts opportunities started in the period and shows where they stand
          today.
        </p>
        <p>
          Won premium is the base premium now on each win&apos;s issued term,
          excluding taxes and fees. A loss shows its lowest remaining quote.
          The loss reason is chosen when the loss is recorded. Losses recorded
          before reasons were added show as no reason chosen.
        </p>
        <p>
          A next expiration is confirmed when it was recorded with the loss and
          is still ahead. Otherwise the expiration on the opportunity is used.
          A date already past is moved forward a year at a time and marked
          estimated, which assumes an annual term. Check the date with the
          client before relying on it. Do not contact is shown so those
          accounts are not approached by mistake.
        </p>
      </details>
    </section>
  );
}
