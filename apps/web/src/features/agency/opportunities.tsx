"use client";
import { DueDate, DueSummary, NextStep } from "./page-header";

import { useState } from "react";
import dynamic from "next/dynamic";
import {
  CalendarClock,
  BriefcaseBusiness,
  ChevronRight,
  Plus,
  Search,
} from "lucide-react";
import { AMS_OPEN_OPPORTUNITY_STAGES } from "@openams/contracts";

import {
  dateLabel,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import {
  nextStep,
  stageLabels,
  type Intake,
  type Opportunity,
} from "./opportunity-model";
import {
  bindingDue,
  bindingTask,
  dueBindingReviews,
  currentBinding,
} from "./binding-model";
import { backOr } from "@/components/ui/back";
import { MarketActivity } from "./market-activity";
import { AccountHistory } from "./history";
import { MarketQueue } from "./market-queue";
import { marketQueue } from "./market-model";
import { SubmissionPreparation } from "./submission-preparation";
import { marketingPath } from "./renewal-model";
import { OpportunityEditor } from "./opportunity-editor";
import { searchFor } from "./search-text";
import { useKept } from "./list-filters";
import { carrierOwners } from "./renewal-steps";
import "./opportunities.css";
import "./submission-preparation.css";

const BindingDialog = dynamic(() =>
  import("./binding-dialog").then((m) => m.BindingDialog),
);

export interface OpportunityProps {
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
  open: (record: AmsRecord) => void;
  navigate: (path: string) => void;
  accountId?: string;
}
type Editor = {
  bindingReview?: boolean;
  preparing?: boolean;
  comparison?: boolean;
  activity?: { market: Opportunity["data"]["markets"][number] };
  /** Opened from the opportunity's own window, which is shown again after it. */
  inside?: boolean;
  record?: Opportunity;
  previous?: Opportunity;
  intake?: Intake;
  accountId?: string;
};

export function Opportunities(
  props: OpportunityProps & { route?: string; sourceId?: string },
) {
  const { book, session, accountId, route, sourceId, navigate } = props;
  const writable = session.writableKinds.includes("opportunities");
  const accounts = new Map(
    (
      [
        ...(book.accounts || []),
        ...(book.archivedAccounts || []),
      ] as AmsRecord<"accounts">[]
    ).map((r) => [r.id, r]),
  );
  const primary = (id: string) =>
    accounts.get(id)?.data.consolidation?.targetId || id;
  const accountFor = (id: string) => accounts.get(primary(id));
  const rows = ((book.opportunities || []) as Opportunity[]).filter(
    (row) => !accountId || primary(accountId) === primary(row.data.accountId),
  );
  const [queue, setQueue] = useKept("queue", route === "markets");
  const pageTitle = queue ? "Market follow-ups" : "Opportunities";
  const day = today(session.timeZone);
  const markets = marketQueue(book, day, session.members, rows);
  const count = markets.filter((m) => m.group === "due").length;
  const [editor, setEditor] = useState<Editor | null>(() => {
    if (!route) return null;
    if ((route === "prepare" || route === "compare") && writable) {
      const record = rows.find(
        (r) =>
          r.id === sourceId &&
          !r.data.closedAt &&
          !accountFor(r.data.accountId)?.archivedAt,
      );
      return record
        ? { record, preparing: true, comparison: route === "compare" }
        : null;
    }
    if (route === "bind") {
      const record = rows.find(
        (r) =>
          r.id === sourceId &&
          (r.data.binding ||
            (r.data.renewal &&
              writable &&
              !r.data.closedAt &&
              r.data.markets.some((m) => m.status === "quoted"))),
      );
      return record ? { record, bindingReview: true } : null;
    }
    const record = rows.find((r) => r.id === route);
    if (record && sourceId) {
      const market = record.data.markets.find((m) => m.id === sourceId);
      return market ? { record, activity: { market } } : null;
    }
    if (record) return { record };
    if (!writable || !sourceId) return null;
    if (route === "new" && accountFor(sourceId)?.archivedAt === null)
      return { accountId: sourceId };
    const intake = (book.formsubmissions as Intake[] | undefined)?.find(
      (r) => r.id === sourceId,
    );
    if (
      route === "intake" &&
      intake?.data.status === "filed" &&
      intake.data.accountId &&
      accountFor(intake.data.accountId)?.archivedAt === null
    )
      return { intake, accountId: intake.data.accountId };
    return null;
  });
  const [query, setQuery] = useKept("query", "");
  const [producer, setProducer] = useKept("producer", "");
  const [stage, setStage] = useKept("stage", "");
  const [year, setYear] = useKept("year", "");
  const [filter, setFilter] = useKept("filter", route === "bind" ? "binding" : "all");
  const tasks = new Map(
    ((book.tasks || []) as AmsRecord<"tasks">[]).map((r) => [r.id, r.data]),
  );
  const names = new Map(session.members.map((m) => [m.id, m.name]));
  const ownerOf = carrierOwners(book, session.members);
  const binds = filter === "binding";
  /** Bind work belongs to whoever chases the carrier, as on My day. */
  const personOf = (d: Opportunity["data"]) =>
    binds ? ownerOf(d) : d.producerId;
  const finds = searchFor(query);
  const matching = rows.filter(
    ({ data: d }) =>
      (!producer || personOf(d) === producer) &&
      (!year || String(d.targetYear) === year) &&
      finds(
        d.title,
        d.line,
        d.source,
        d.currentCarrier,
        accountFor(d.accountId)?.data.name,
        ...d.markets.map((m) => m.carrier),
      ),
  );
  // Market and bind queues span both workflows. Only new business contributes to win rate.
  const business = matching.filter((r) => !r.data.renewal);
  const filtered = binds ? matching : business;
  const won = business.filter((r) => r.data.stage === "won").length;
  const lost = business.filter((r) => r.data.stage === "lost").length;
  const inBinding = ({ data }: Opportunity) =>
    !!currentBinding(data) && accountFor(data.accountId)?.archivedAt === null;
  const bindingDate = ({ data }: Opportunity) =>
    (data.binding && bindingDue(data.binding)) || "9999";
  const visible = filtered
    .filter((record) => {
      if (binds) return inBinding(record);
      const d = record.data;
      return (
        filter === "all" ||
        (filter === "open"
          ? !d.closedAt && (!stage || d.stage === stage)
          : d.stage === filter)
      );
    })
    .sort(
      (a, b) =>
        (binds ? bindingDate(a).localeCompare(bindingDate(b)) : 0) ||
        Number(!!a.data.closedAt) - Number(!!b.data.closedAt) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  /** The address is that of a window here, which can have been opened from any page. */
  const addressed =
    !!route && route !== "markets" && !(route === "bind" && !sourceId);
  function close(then?: () => void) {
    if (!addressed) {
      setEditor(null);
      then?.();
      return;
    }
    const origin = editor?.record?.data.renewal;
    const list = origin
      ? marketingPath(origin.caseId, origin.policyId)
      : route === "bind"
        ? "opportunities/bind"
        : "opportunities";
    backOr("#" + list, then);
  }
  const showDeal = () => setEditor({ record: editor?.record });
  const leave = () => (editor?.inside ? showDeal() : close());
  return (
    <section className="op-pipeline" aria-label="Opportunity pipeline">
      <header className="agency-page-header">
        <div>
          {accountId ? <h2>{pageTitle}</h2> : <h1>{pageTitle}</h1>}
          <p>
            {queue
              ? "Check carrier responses and plan the next follow-up for each market."
              : "Track new business from intake through market submissions and follow-up."}
          </p>
        </div>
        <div className="op-page-actions">
          <button
            type="button"
            className="agency-button"
            onClick={() => {
              if (route === "markets") navigate("opportunities");
              else setQueue(!queue);
            }}
          >
            {queue ? (
              <>
                <BriefcaseBusiness size={15} /> Pipeline
              </>
            ) : (
              <>
                <CalendarClock size={15} /> Market follow-ups
                {count > 0 && <span>{count} due</span>}
              </>
            )}
          </button>
          {writable && (
            <button
              type="button"
              className="agency-button primary"
              onClick={() => setEditor({ accountId })}
            >
              <Plus size={15} />
              New opportunity
            </button>
          )}
        </div>
      </header>
      {addressed && !editor && (
          <p role="alert">
            That opportunity or intake is unavailable.{" "}
            <button type="button" onClick={() => navigate("opportunities")}>
              Return to pipeline
            </button>
          </p>
        )}
      {queue ? (
        <MarketQueue
          rows={markets}
          session={session}
          open={({ record, market }) =>
            setEditor({ record, activity: { market } })
          }
        />
      ) : (
        <div className="op-panel">
          <div className="op-scope">
            <div
              className="portal-tabs"
              role="group"
              aria-label="Show opportunities"
            >
              {(
                [
                  ["all", "All", business.length],
                  ["open", "Open", business.length - won - lost],
                  ["binding", "Bind work", matching.filter(inBinding).length],
                  ["won", "Won", won],
                  ["lost", "Lost", lost],
                ] as const
              ).map(([key, name, count]) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={filter === key}
                  onClick={() => {
                    setFilter(key);
                    setStage("");
                  }}
                >
                  {name}
                  <span>{count}</span>
                </button>
              ))}
            </div>
            <span title="New-business wins divided by closed new-business opportunities">
              Win rate{" "}
              <strong>
                {won + lost
                  ? `${Math.round((100 * won) / (won + lost))}%`
                  : "—"}
              </strong>
            </span>
            {!accountId && (
              <button
                type="button"
                className="op-link op-report"
                onClick={() => navigate("reports/pipeline")}
              >
                Report by period
              </button>
            )}
          </div>
          <div className="op-filters">
            <label className="agency-search">
              <Search size={17} />
              <input
                type="search"
                aria-label="Search opportunities"
                placeholder="Search account, line or market"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select
              aria-label={binds ? "Filter by owner" : "Filter by producer"}
              value={producer}
              onChange={(e) => setProducer(e.target.value)}
            >
              <option value="">{binds ? "All owners" : "All producers"}</option>
              {Array.from(
                new Set([producer, ...rows.map((r) => personOf(r.data))]),
              ).map(
                (id) =>
                  id && (
                    <option value={id} key={id}>
                      {names.get(id) || "Former producer"}
                    </option>
                  ),
              )}
            </select>
            <select
              aria-label="Filter by target year"
              value={year}
              onChange={(e) => setYear(e.target.value)}
            >
              <option value="">All years</option>
              {Array.from(new Set([year, ...rows.map((r) => String(r.data.targetYear))]))
                .sort()
                .reverse()
                .map((y) => y && <option key={y}>{y}</option>)}
            </select>
            <select
              aria-label="Filter by stage"
              value={stage || filter}
              onChange={(e) => {
                const value = e.target.value;
                const specific = AMS_OPEN_OPPORTUNITY_STAGES.some(
                  (s) => s === value,
                );
                setStage(specific ? value : "");
                setFilter(specific ? "open" : value);
              }}
            >
              <option value="all">All stages</option>
              <option value="open">Open stages</option>
              <option value="binding">Bind work</option>
              {Object.entries(stageLabels).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {visible.length ? (
            <div className="op-list">
              <div className="op-columns op-labels" aria-hidden="true">
                <span>Opportunity</span>
                <span>Stage</span>
                <span>{binds ? "Owner" : "Producer"}</span>
                <span>Expiration</span>
                <span>Market &amp; follow-up</span>
                <span />
              </div>
              {visible.map((record) => {
                const d = record.data;
                const account = accountFor(d.accountId);
                const task = tasks.get(d.followUpTaskId || "");
                return (
                  <button
                    type="button"
                    className="op-columns op-row"
                    key={record.id}
                    onClick={() =>
                      setEditor({ record, bindingReview: binds })
                    }
                  >
                    <span>
                      <strong>{d.title}</strong>
                      <small>
                        {!accountId &&
                          `${account?.data.name || "Account unavailable"} · `}
                        {d.line} · {d.targetYear}
                      </small>
                    </span>
                    <span>
                      <span className="op-stage" data-stage={d.stage}>
                        {stageLabels[d.stage]}
                      </span>
                    </span>
                    <span>{names.get(personOf(d)) || "Former producer"}</span>
                    <span>
                      <span className="op-mobile">Expires </span>
                      {dateLabel(d.expirationDate)}
                    </span>
                    <span>
                      <NextStep step={nextStep(d, task)} day={day} />
                      {d.closedAt && <small>{d.outcomeReason}</small>}
                    </span>
                    <ChevronRight size={15} />
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="op-empty">
              <BriefcaseBusiness size={25} />
              <h3>
                {rows.length
                  ? "No matching opportunities"
                  : "Start with an account and a line of business"}
              </h3>
              <p>
                {rows.length
                  ? "Change the filters or search another account."
                  : "Track each year separately. Add carrier responses as they come in."}
              </p>
              {!book.accounts?.length && (
                <button
                  className="agency-button"
                  onClick={() => navigate("accounts")}
                >
                  Go to accounts
                </button>
              )}
            </div>
          )}
        </div>
      )}
      <AccountHistory accountId={editor?.record?.data.accountId}>
      {editor?.bindingReview && editor.record ? (
        <BindingDialog
          {...props}
          key={editor.record.version}
          record={editor.record}
          filed={props.saved}
          back={showDeal}
          close={leave}
          saved={(records) => {
            props.saved(records);
            const record = records.find(
              (r) => r.kind === "opportunities",
            ) as Opportunity;
            setEditor({ ...editor, record });
          }}
        />
      ) : editor?.activity && editor.record ? (
        <MarketActivity
          {...props}
          record={editor.record}
          market={editor.activity.market}
          filed={props.saved}
          openDeal={showDeal}
          close={leave}
          saved={(records) => {
            const updated = records.find(
              (r) => r.kind === "opportunities",
            ) as Opportunity;
            props.saved([updated]);
            if (editor.inside) setEditor({ record: updated });
            else close();
          }}
        />
      ) : editor?.preparing && editor.record ? (
        <SubmissionPreparation
          initialComparison={editor.comparison}
          {...props}
          record={editor.record}
          back={showDeal}
          close={leave}
          saved={(records) => {
            props.saved(records);
            const next = records.find((r) => r.kind === "opportunities") as
              Opportunity | undefined;
            if (next) setEditor({ ...editor, record: next });
          }}
        />
      ) : (
        editor && (
          <OpportunityEditor
            showActivity={(market) =>
              setEditor({ ...editor, activity: { market }, inside: true })
            }
            showBinding={() =>
              setEditor({ ...editor, bindingReview: true, inside: true })
            }
            prepare={() =>
              setEditor({ ...editor, preparing: true, inside: true })
            }
            {...props}
            {...editor}
            key={editor.record?.id || `new-${editor.previous?.id || ""}`}
            close={close}
            nextAttempt={(previous) =>
              setEditor({ previous, accountId: previous.data.accountId })
            }
            saved={(records) => {
              props.saved(records);
              // A new one is in sight whatever the list was showing.
              if (!editor.record) {
                setStage("");
                setFilter("all");
                setProducer("");
                setYear("");
                setQuery("");
              }
              // A recorded sale ends on the policy it became.
              const policy = records.find((r) => r.kind === "policies");
              close(policy && (() => props.open(policy)));
            }}
          />
        )
      )}
      </AccountHistory>
    </section>
  );
}

export function MyBindingReviews({
  book,
  session,
  navigate,
}: Pick<OpportunityProps, "book" | "session" | "navigate">) {
  const day = today(session.timeZone);
  const rows = dueBindingReviews(
    book,
    session.members,
    session.actor.userId,
    day,
  );
  if (!rows.length) return null;
  return (
    <section
      className="agency-panel op-my-markets"
      aria-label="My bind reviews"
    >
      <div className="agency-section-heading">
        <h2>
          Bind reviews <span>{rows.length}</span>
        </h2>
        <button onClick={() => navigate("opportunities/bind")}>
          View all <ChevronRight size={14} />
        </button>
      </div>
      <DueSummary rows={rows} day={day} />
      <div className="agency-work-list">
        {rows.slice(0, 5).map(({ binding: b, id, due, account }) => (
          <button key={id} onClick={() => navigate(`opportunities/bind/${id}`)}>
            <CalendarClock size={16} />
            <div>
              <strong>
                {account} · {b.carrier}
              </strong>
              <small>
                {b.line} · {bindingTask(b)}
              </small>
            </div>
            <DueDate date={due} day={day} />
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </section>
  );
}
