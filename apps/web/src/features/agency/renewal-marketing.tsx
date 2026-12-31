"use client";
import { useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  Search,
  CalendarClock,
  ClipboardCheck,
  Layers,
  FileCheck2,
} from "lucide-react";
import {
  bindingBlockers,
  carrierIndex,
  isRenewalItem,
  itemLine,
  outstandingRequirements,
  sameCarrier,
  type AmsRenewalMarketing,
} from "@openams/contracts";
import { dateLabel, dueLabel, human, money, type AmsRecord } from "./model";
import { bindingDue, bindingTask, currentBinding } from "./binding-model";
import { coverageText } from "./contents-model";
import { quotedMarkets } from "./opportunity-model";
import type { OpportunityProps } from "./opportunities";
import { DueDate, DueDay, NextStep } from "./page-header";
import type { EditIntent } from "./editor";
import { RenewalCheckIn } from "./renewal-check-in";
import { PremiumHandoff } from "./premium-handoff";
import { increaseThreshold } from "./premium-comparison";
import { RenewalDialog } from "./renewal-dialog";
import {
  marketingPath,
  outcomeLabel,
  renewalCases,
  sourceWarning,
  type Case,
  type Line,
} from "./renewal-model";
import { servicingPath } from "./servicing-model";
import { useAgencyDay } from "./exception-day";
import { ExceptionDetail } from "./exception-detail";
import "./download-reconciliation.css";
import "./download-exceptions.css";
import { AccountHistory } from "./history";
import { searchFor } from "./search-text";
import { useKept } from "./list-filters";
import "./renewal-marketing.css";

type Mode = AmsRenewalMarketing["type"];
type Props = OpportunityProps & {
  caseId?: string;
  policyId?: string;
  edit: (intent: EditIntent) => void;
};
function status(row: Case) {
  return row.closed
    ? outcomeLabel(row.record.data.stage)
    : row.outcome
      ? "Ready to finish"
      : human(row.record.data.stage);
}

function Queue({
  rows,
  day,
  threshold,
  navigate,
  session,
}: { rows: Case[]; day: string; threshold: number } & Pick<
  Props,
  "navigate" | "session"
>) {
  const [filter, pick] = useKept("filter", "open");
  const [query, search] = useKept("query", "");
  const [mine, assign] = useKept("mine", false);
  const finds = searchFor(query);
  const id = session.actor.userId;
  const names = new Map(
    session.members.filter((m) => m.active).map((m) => [m.id, m.name]),
  );
  const visible = rows.filter(
    (c) =>
      (!mine ||
        c.record.data.ownerId === id ||
        c.lines.some(
          (l) =>
            l.deal?.data.producerId === id || l.downloadIssue?.owner?.id === id,
        )) &&
      finds(
        c.record.data.title,
        c.account.data.name,
        ...c.lines.flatMap((l) => [
          l.policy?.data.number,
          l.policy?.data.line,
          l.policy?.data.carrier,
          l.offer?.reference,
          ...(l.deal?.data.markets.map((m) => m.carrier) || []),
        ]),
      ),
  );
  const open = visible.filter((r) => !r.closed);
  const groups: [string, string, Case[]][] = [
    ["open", "Open cases", open],
    ["attention", "Needs review", open.filter((r) => r.attention)],
    [
      "handoff",
      "Handoffs",
      open.filter(
        (r) =>
          r.record.data.premiumReview &&
          r.record.data.premiumReview.status !== "reviewed",
      ),
    ],
    [
      "waiting",
      "Waiting",
      open.filter(
        (r) =>
          r.record.data.premiumReview?.status === "waiting" ||
          r.record.data.stage === "waiting",
      ),
    ],
    [
      "unassigned",
      "Unassigned",
      open.filter(
        (r) =>
          !names.has(r.record.data.ownerId || "") ||
          r.lines.some((l) => l.downloadIssue?.needsOwner),
      ),
    ],
    ["due", "Due now", open.filter((r) => r.due <= day)],
    ["quoted", "With quotes", open.filter((r) => r.quotes)],
    ["finish", "Ready to finish", open.filter((r) => r.outcome)],
    ["closed", "Completed", visible.filter((r) => r.closed)],
  ];
  if (session.carrierFilesEnabled)
    groups.splice(2, 0, [
      "downloads",
      "Download issues",
      open.filter((r) => r.download),
    ]);
  const results = groups.find(([value]) => value === filter)?.[2] ?? open;
  return (
    <section className="op-pipeline rm" aria-label="Renewal marketing">
      <header className="agency-page-header">
        <div>
          <h1>Renewal marketing</h1>
          <p>
            Review increases of {threshold}% or more and terms that need a
            manual check.{" "}
            {session.writableKinds.includes("workspace") && (
              <button className="op-link" onClick={() => navigate("settings")}>
                Agency settings
              </button>
            )}
          </p>
        </div>
        <button className="agency-button" onClick={() => navigate("renewals")}>
          All renewals
        </button>
      </header>
      <div className="op-panel">
        <div className="op-scope portal-tabs" role="group" aria-label="Show renewals">
          {groups.map(([value, label, items]) => (
            <button
              key={value}
              aria-pressed={value === filter}
              onClick={() => pick(value)}
            >
              {label}
              <span>{items.length}</span>
            </button>
          ))}
        </div>
        <div className="op-filters">
          <label className="agency-search">
            <Search size={17} />
            <input
              type="search"
              aria-label="Search renewals"
              placeholder="Search account, policy, line or market"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <select
            aria-label="Renewal assignments"
            value={mine ? "me" : "all"}
            onChange={(e) => assign(e.target.value === "me")}
          >
            <option value="all">All assignments</option>
            <option value="me">Assigned to me</option>
          </select>
        </div>
        {results.map((c) => (
          <button
            className="rm-row"
            key={c.record.id}
            onClick={() =>
              navigate(
                marketingPath(
                  c.record.id,
                  filter === "downloads"
                    ? c.download?.id
                    : (c.attention?.id ?? c.download?.id),
                ),
              )
            }
          >
            <span>
              <strong>{c.account.data.name}</strong>
              <small>{c.record.data.title}</small>
            </span>
            <span>
              <strong>
                {c.closed
                  ? status(c)
                  : c.attention?.comparison?.reason
                    ? "Manual review"
                    : c.attention
                      ? "Premium increase"
                      : c.record.data.premiumReview
                        ? human(c.record.data.premiumReview.status)
                        : status(c)}
              </strong>
              {c.download?.downloadIssue && (
                <small>
                  Download · {c.download.downloadIssue.status} ·{" "}
                  {c.download.downloadIssue.owner?.name || "Unassigned"}
                </small>
              )}
              {c.attention?.comparison && (
                <small>
                  {c.attention.comparison.reason ||
                    c.attention.comparison.change}
                </small>
              )}
              <small>
                {c.closed
                  ? c.record.data.outcomeReason
                  : c.outcome &&
                      (!c.record.data.premiumReview ||
                        c.record.data.premiumReview.status === "reviewed")
                    ? "Check results and close case"
                    : c.record.data.nextAction || "Review expiring terms"}
              </small>
            </span>
            <span>
              {c.lines.some((l) => !l.policy?.data.premiumCents)
                ? "Check premium"
                : money(c.premium)}
              <small>
                {c.lines.length} {c.lines.length === 1 ? "term" : "terms"} ·{" "}
                {c.closed
                  ? c.retained + " retained"
                  : c.quotes + " quotes"}
              </small>
            </span>
            <span data-late={!c.closed && c.due < day}>
              {c.closed
                ? "Closed"
                : dueLabel(c.due, day)}
              <small>
                {names.get(c.record.data.ownerId || "") || "Unassigned"}
              </small>
            </span>
            <ChevronRight size={16} />
          </button>
        ))}
        {!results.length && (
          <div className="op-empty">
            <strong>No matching renewals</strong>
            <p>Adjust the filters or start a review from an issued policy.</p>
            <button
              className="agency-button"
              onClick={() => navigate(servicingPath())}
            >
              Find a policy
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function TermFacts({
  accountId,
  line,
  props,
  write,
}: {
  accountId: string;
  line: Line;
  props: Props;
  write: boolean;
}) {
  const { open, book, edit } = props;
  const p = line.policy!;
  const d = p.data;
  const ids = new Set(d.exposureIds);
  const exposures = ((book.exposures || []) as AmsRecord<"exposures">[]).filter(
    (e) => !e.archivedAt && ids.has(e.id),
  );
  const claims = ((book.claims || []) as AmsRecord<"claims">[]).filter(
    (c) => !c.archivedAt && c.data.policyId === p.id,
  );
  const items = ((book.services || []) as AmsRecord<"services">[]).filter(
    (s) =>
      !s.archivedAt &&
      s.data.policyId === p.id &&
      s.data.status !== "completed",
  );
  const changes = (
    (book.policychanges || []) as AmsRecord<"policychanges">[]
  ).filter(
    (s) =>
      !s.archivedAt &&
      s.data.policyId === p.id &&
      s.data.status === "scheduled",
  );
  return (
    <section className="rm-panel rm-facts">
      <h2>
        <CalendarClock size={18} />
        Expiring term
      </h2>
      <div>
        <strong>{d.carrier}</strong>
        <p>
          {d.number} · Revision {p.revision}
        </p>
        <p>
          {dateLabel(d.effectiveDate)} – {dateLabel(d.expirationDate)}
        </p>
      </div>
      <div>
        <strong className="rm-premium">{money(d.premiumCents)}</strong>
        <p>Expiring premium before taxes and fees</p>
      </div>
      {d.nonrenewal && (
        <p className="rm-warning">
          Nonrenewal notice · {dateLabel(d.nonrenewal.noticeDate)} ·{" "}
          {d.nonrenewal.sourceReference}
        </p>
      )}
      <div className="rm-fact-list">
        <details>
          <summary>Coverage details ({d.coverages.length})</summary>
          {d.coverages.map((c, i) => (
            <p key={i}>{coverageText(c, book)}</p>
          ))}
          {!d.coverages.length && (
            <p>Check the issued copy for coverage details.</p>
          )}
        </details>
        <details>
          <summary>Vehicles, people and property ({exposures.length})</summary>
          {exposures.map((e) => (
            <button key={e.id} className="op-link" onClick={() => open(e)}>
              {itemLine(e)}
            </button>
          ))}
          {!exposures.length && (
            <p>None listed. Verify them with the client.</p>
          )}
        </details>
        <details>
          <summary>Claims on file ({claims.length})</summary>
          {claims.map((c) => (
            <button key={c.id} className="op-link" onClick={() => open(c)}>
              {dateLabel(c.data.dateOfLoss)} · {human(c.data.status)}
            </button>
          ))}
          <p>Verify the full history against current loss runs.</p>
        </details>
        <details>
          <summary>
            Open service and changes ({items.length + changes.length})
          </summary>
          {items.map((s) => (
            <button key={s.id} className="op-link" onClick={() => open(s)}>
              {s.data.title}
            </button>
          ))}
          {changes.map((s) => (
            <button key={s.id} className="op-link" onClick={() => open(s)}>
              {s.data.name}
            </button>
          ))}
          {!items.length && !changes.length && (
            <p>No open items for this term.</p>
          )}
        </details>
      </div>
      <button className="op-link" onClick={() => open(p)}>
        Open expiring policy
      </button>
      {write && (
        <button
          className="op-link"
          onClick={() =>
            edit({
              kind: "documents",
              accountId,
              initial: { policyId: p.id, category: "claims" },
            })
          }
        >
          File loss runs
        </button>
      )}
    </section>
  );
}

function Placement({
  current,
  line,
  props,
  day,
  start,
  write,
}: {
  current: Case;
  line: Line;
  props: Props;
  day: string;
  start: (mode: Mode) => void;
  write: boolean;
}) {
  const { deal, policy: p, draft, replacement } = line;
  const { navigate, open, book } = props;
  if (!p)
    return (
      <p className="rm-warning">
        This term is unavailable. Check the linked policy on the renewal.
      </p>
    );
  if (!deal)
    return (
      <section className="rm-panel">
        <h2>{p.data.line}</h2>
        {current.closed ? (
          <p>{current.record.data.outcomeReason}</p>
        ) : (
          <>
            {line.finding && <p>{line.finding.text}</p>}
            <p>
              Start a linked submission for this expiring term. Review changes,
              collect loss runs and choose whether to approach the incumbent or
              other markets.
            </p>
            {write &&
              (["active", "expired", "nonrenewed"].includes(p.data.status) ? (
                <button
                  className="agency-button primary"
                  onClick={() => start("start")}
                >
                  Start marketing
                </button>
              ) : (
                <p className="rm-warning">
                  Choose an issued, uncancelled policy before marketing.
                </p>
              ))}
          </>
        )}
        {replacement && (
          <button className="op-link" onClick={() => open(replacement)}>
            Open replacement · {replacement.data.number}
          </button>
        )}
      </section>
    );
  const d = deal.data;
  const b = currentBinding(d);
  const warning = sourceWarning(d, p);
  const checks = d.preparation!.requirements.filter((r) => isRenewalItem(r.id));
  const openItems = outstandingRequirements(d.preparation, b?.marketId);
  const ready = write && !d.closedAt;
  const proposals = quotedMarkets(d.markets);
  const carriers = carrierIndex(book.carriers as AmsRecord<"carriers">[]);
  const file = book.documents?.find((f) => f.id === d.renewal?.lossDocumentId);
  const chosen =
    b?.marketId || (d.binding?.reconciliation && d.binding.marketId);
  const canDraft =
    b?.confirmation &&
    !warning &&
    !bindingBlockers(b, "issue").length &&
    !openItems.length &&
    !d.missingInfo;
  return (
    <>
      <section className="rm-panel">
        <div className="rm-flex">
          <h2>
            <ClipboardCheck size={19} />
            Renewal review
          </h2>
          {ready && (
            <button
              className={warning ? "agency-button primary" : "agency-button"}
              onClick={() => start("review")}
            >
              Review exposures and loss runs
            </button>
          )}
        </div>
        {warning && <p className="rm-warning">{warning}</p>}
        <div className="rm-requirements">
          {checks.map((r) => (
            <div key={r.id}>
              <span
                className="rm-state"
                data-good={r.status === "received" || r.status === "waived"}
              >
                {human(r.status)}
              </span>
              <strong>{r.label}</strong>
              {r.dueDate && (
                <p>
                  Due{" "}
                  <DueDay
                    date={r.dueDate}
                    day={day}
                    done={!!d.closedAt || ["received", "waived"].includes(r.status)}
                  />
                </p>
              )}
              {r.note && <p>{r.note}</p>}
              {r.id === "renewal_losses" && file && (
                <button className="op-link" onClick={() => open(file)}>
                  Review filed loss runs
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
      <section className="rm-panel">
        <div className="rm-flex">
          <h2>
            <Layers size={18} />
            Market comparison
          </h2>
          <button className="op-link" onClick={() => open(deal)}>
            {ready ? "Manage markets" : "View submission"}
          </button>
        </div>
        <div className="rm-markets">
          <div className="rm-market rm-caption">
            <span>Market</span>
            <span>Premium</span>
            <span>vs. expiring</span>
            <span>Activity</span>
          </div>
          {d.markets.map((m) => (
            <div key={m.id} className="rm-market">
              <div>
                <strong>{m.carrier}</strong>
                <small>
                  {m.id === chosen
                    ? "Client choice"
                    : sameCarrier(carriers, m.carrier, p.data.carrier)
                      ? "Incumbent"
                      : "Alternative"}
                </small>
              </div>
              <span>
                {m.status === "quoted" && m.premiumCents != null
                  ? money(m.premiumCents)
                  : "—"}
              </span>
              <span>
                {m.status === "quoted"
                  ? line.offer?.quote?.marketId === m.id &&
                    line.comparison?.change
                    ? line.comparison.change
                    : "Verify dates and coverage"
                  : "—"}
              </span>
              <button
                className="op-link"
                aria-label={`${human(m.status)} · ${m.carrier} activity`}
                onClick={() => navigate(`opportunities/${deal.id}/${m.id}`)}
              >
                {human(m.status)} <ChevronRight size={14} />
              </button>
              {(m.terms || m.tracking?.followUpOn) && (
                <small className="rm-terms">
                  {m.terms}
                  {m.tracking?.followUpOn && (
                    <>
                      {" Follow up "}
                      <DueDay
                        date={m.tracking.followUpOn}
                        day={day}
                        done={!!d.closedAt}
                      />
                    </>
                  )}
                </small>
              )}
            </div>
          ))}
          {!d.markets.length && (
            <p>Use Manage markets to add the incumbent or other carriers.</p>
          )}
        </div>
        <p>
          Compare limits, exclusions and deductibles alongside the premium.
          Activity reflects staff records.
        </p>
        {ready && (
          <div className="rm-actions">
            <button
              className="agency-button"
              onClick={() => navigate(`opportunities/prepare/${deal.id}`)}
            >
              Prepare submission
            </button>
            {!!proposals.length && (
              <button
                className="agency-button"
                disabled={!!warning}
                onClick={() => navigate(`opportunities/compare/${deal.id}`)}
              >
                Prepare comparison
              </button>
            )}
          </div>
        )}
      </section>
      <section className="rm-panel">
        <div className="rm-flex">
          <h2>
            <FileCheck2 size={19} />
            Proposal and replacement
          </h2>
          {props.session.carrierFilesEnabled &&
            d.binding?.confirmation &&
            !d.binding.stopped &&
            (!d.binding.reconciliation || d.binding.download) && (
              <button
                className="op-link"
                onClick={() => navigate("documents/reconcile/" + deal.id)}
              >
                {d.binding.download
                  ? "Open download review"
                  : "Reconcile carrier download"}
              </button>
            )}
          {((ready && proposals.length > 0) || d.binding) && (
            <button
              className="agency-button primary"
              disabled={!!warning && !b && ready}
              onClick={() => navigate(`opportunities/bind/${deal.id}`)}
            >
              {!ready ? "View decision" : "Proposal to bind"}
            </button>
          )}
        </div>
        {d.stage === "lost" ? (
          <p>Lost · {d.outcomeReason}</p>
        ) : replacement ? (
          <div>
            <strong>
              Retained · {replacement.data.number} · {replacement.data.carrier}
            </strong>
            <p>
              {money(replacement.data.premiumCents)} · Effective{" "}
              {dateLabel(replacement.data.effectiveDate)}
            </p>
            <button
              className="op-link"
              onClick={() => navigate(servicingPath(replacement.id))}
            >
              Post-bind servicing
            </button>
          </div>
        ) : (
          <>
            <p>
              {b
                ? <NextStep step={{ text: bindingTask(b), date: bindingDue(b) }} day={day} />
                : line.issued.length
                  ? `The next term is already issued. To finish this renewal as renewed, record the price from ${line.issued[0].data.carrier} as a quote in Manage markets, then choose it in Proposal to bind.`
                  : proposals.length
                  ? "Prepare the comparison, then record the client’s instructions."
                  : "Record a quote to prepare a client comparison. Record a loss in Manage markets if no option moves forward."}
            </p>
            {b?.confirmation && (
              <p>Written confirmation · {b.confirmation.reference}</p>
            )}
            {draft?.data.status === "draft" && (
              <div className="rm-review">
                <strong>
                  Draft · {draft.data.number} · {money(draft.data.premiumCents)}
                </strong>
                <p>
                  Review the actual coverage, premium and commission before
                  recording issuance.
                </p>
                <button className="agency-button" onClick={() => open(draft)}>
                  Review replacement draft
                </button>
              </div>
            )}
            {line.issued.map((row) => (
              <button
                key={row.id}
                className="op-link"
                onClick={() => open(row)}
              >
                Issued replacement · {row.data.number}
              </button>
            ))}
            {!!line.issued.length && b?.confirmation && (
              <p>
                Return to Proposal to bind to compare the issued term and record
                the outcome.
              </p>
            )}
            {!draft && !line.issued.length && b?.confirmation && ready && (
              <>
                <button
                  className="agency-button"
                  disabled={!canDraft}
                  onClick={() => start("draft")}
                >
                  Create replacement draft
                </button>
                {!canDraft && (
                  <p>
                    Clear outstanding requirements and issue conditions before
                    preparing the replacement.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </section>
    </>
  );
}

function CaseView({
  current,
  props,
  day,
}: {
  current: Case;
  props: Props;
  day: string;
}) {
  const { navigate, open, session } = props;
  const [dialog, start] = useState<Mode>();
  const { account, record, lines, closed } = current;
  const d = record.data;
  const line =
    lines.find((l) => l.id === props.policyId) ||
    current.attention ||
    current.download ||
    lines[0];
  const download = line.downloadIssue?.download;
  const write = !closed && session.writableKinds.includes("renewals");
  const owner = (id?: string | null) =>
    session.members.find((m) => m.id === id)?.name || "Unassigned";
  return (
    <section aria-label="Renewal case" className="op-pipeline rm">
      <button
        className="rm-back op-link"
        onClick={() => navigate(marketingPath())}
      >
        <ArrowLeft size={14} /> Renewal marketing
      </button>
      <header className="agency-page-header">
        <div>
          <h1>{account.data.name}</h1>
          <p>
            {d.title} · {owner(d.ownerId)} · {status(current)}
          </p>
          {!closed && d.nextAction && (
            <p>
              {d.nextAction}
              {d.followUpDate && <> · <DueDay date={d.followUpDate} day={day} /></>}
            </p>
          )}
        </div>
        <div className="rm-actions">
          {session.readableKinds.includes("renewalsheets") && (
            <button className="agency-button" onClick={() =>
              navigate(`renewals/sheet/${account.id}/${line.policy?.data.expirationDate || d.expirationDate}?step=${record.id}`)
            }>
              Renewal sheet
            </button>
          )}
          <button className="agency-button" onClick={() => open(record)}>
            Case details
          </button>
          {write && current.outcome && (
            <button
              className="agency-button primary"
              onClick={() => start("finish")}
            >
              Finish renewal
            </button>
          )}
        </div>
      </header>
      {(current.outcome || closed) && (
        <div className="rm-result">
          <strong>
            {closed
              ? status(current)
              : "Ready to finish · " + outcomeLabel(current.outcome!)}
          </strong>
          <p>
            {closed
              ? d.outcomeReason
              : "All terms have a decision. Review the outcomes before closing this case."}
          </p>
        </div>
      )}
      <div className="rm-lines" aria-label="Expiring terms">
        {lines.map((l) => (
          <button
            key={l.id}
            aria-pressed={l.id === line.id}
            onClick={() => navigate(marketingPath(record.id, l.id))}
          >
            {l.policy?.data.line || "Term unavailable"} ·{" "}
            {l.policy?.data.number}
            {!closed && l.downloadIssue && <small>Download issue</small>}
            {!l.deal && l.finding && (
              <small>
                {!l.finding.nextPolicyId
                  ? "Not renewing"
                  : l.finding.review
                    ? "Check the new term"
                    : "Renewed"}
              </small>
            )}
            {l.deal && (
              <small>
                {l.deal.data.stage === "won"
                  ? "Retained"
                  : human(l.deal.data.stage)}
              </small>
            )}
          </button>
        ))}
      </div>
      {!closed && session.carrierFilesEnabled && line.downloadIssue && (
        <section
          className="ex dr rm-panel rm-download"
          aria-label="Carrier download"
        >
          <div className="rm-flex">
            <h2>Carrier download · {line.downloadIssue.status}</h2>
            <strong>
              {line.downloadIssue.owner?.name || "Unassigned"}
              {line.downloadIssue.due && (
                <>
                  {" · "}
                  <DueDate date={line.downloadIssue.due} day={day} />
                </>
              )}
            </strong>
          </div>
          {download && (
            <p>
              Proposal premium {money(download.proposal)} ·{" "}
              {download.reported === null ? (
                "Reported premium missing"
              ) : (
                <>
                  Reported premium {money(download.reported)} · Difference{" "}
                  {download.reported > download.proposal ? "+" : ""}
                  {money(download.reported - download.proposal)}
                </>
              )}
            </p>
          )}
          <ExceptionDetail
            key={line.downloadIssue.key + line.downloadIssue.work?.version}
            row={line.downloadIssue}
            session={session}
            day={day}
            saved={props.saved}
            navigate={navigate}
          />
        </section>
      )}
      <div className="rm-layout">
        <div className="rm-stack">
          <PremiumHandoff
            key={record.version + line.id}
            {...{ current, line, props, day, write }}
          />
          <Placement {...{ current, line, props, day, start, write }} />
        </div>
        <aside className="rm-stack">
          {line.policy && (
            <TermFacts accountId={account.id} {...{ line, props, write }} />
          )}
          <section className="rm-panel">
            <h2>Case notes</h2>
            {line.deal && <p>Producer · {owner(line.deal.data.producerId)}</p>}
            {!closed && <p>Next review · <DueDay date={current.due} day={day} /></p>}
            {d.notes && <p className="rm-notes">{d.notes}</p>}
            <button className="op-link" onClick={() => open(account)}>
              Open account
            </button>
          </section>
          <RenewalCheckIn
            key={record.id + "/" + record.version}
            current={current}
            session={session}
            saved={props.saved}
          />
        </aside>
      </div>
      {dialog && (
        <RenewalDialog
          {...props}
          current={current}
          line={line}
          mode={dialog}
          close={() => start(undefined)}
        />
      )}
    </section>
  );
}

export function RenewalMarketing(props: Props) {
  const { carrierFilesEnabled, members, timeZone } = props.session;
  const day = useAgencyDay(timeZone);
  const cases = useMemo(
    () =>
      renewalCases(
        props.book,
        carrierFilesEnabled ? { members, day } : undefined,
      ),
    [props.book, carrierFilesEnabled, members, day],
  );
  if (!props.caseId)
    return (
      <Queue
        threshold={increaseThreshold(props.book) / 100}
        rows={cases}
        day={day}
        navigate={props.navigate}
        session={props.session}
      />
    );
  const current = cases.find((c) => c.record.id === props.caseId);
  if (!current)
    return (
      <div className="op-empty">
        <p role="alert">This renewal is unavailable.</p>
        <button
          className="agency-button"
          onClick={() => props.navigate(marketingPath())}
        >
          All cases
        </button>
      </div>
    );
  return (
    <AccountHistory accountId={current.account.id}>
      <CaseView day={day} current={current} props={props} />
    </AccountHistory>
  );
}
