"use client";
import { useMemo, useState } from "react";
import { amsPolicyStatusAt } from "@openams/contracts";
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  PenLine,
  Plus,
} from "lucide-react";
import {
  dateLabel,
  human,
  money,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import type { EditIntent } from "./editor";
import {
  deliveryHolds,
  isOpenRenewal,
  reviewDate,
  serviceBook,
  servicingPath,
  serviceKinds,
  type ServiceTerm,
  type Work,
  type Action,
} from "./servicing-model";
import { marketingPath } from "./renewal-model";
import { DueDay } from "./page-header";
import { ServiceQueue } from "./servicing-queue";
import { ServicingDialog } from "./servicing-dialog";
import { AccountHistory } from "./history";
import "./servicing.css";

type Props = {
  book: Book;
  session: AgencySession;
  navigate: (path: string) => void;
  open: (r: AmsRecord) => void;
  edit: (intent: EditIntent) => void;
  saved: (records: AmsRecord[]) => void;
  policyId?: string;
};
type Start = (mode: Action, item?: Work) => void;
function RequestCard({
  item,
  term,
  props,
  start,
  writable,
  day,
}: {
  item: Work;
  term: ServiceTerm;
  props: Props;
  start: Start;
  writable: boolean;
  day: string;
}) {
  const { session, book, edit, open } = props;
  const d = item.data;
  const b = d.postBind;
  const { request, submitted, issuance, closure } = b;
  const policy = term.policy;
  const scheduled =
    issuance?.scheduledId &&
    book.policychanges?.find((row) => row.id === issuance.scheduledId);
  const Icon = closure
    ? CheckCircle2
    : b.kind === "requirement"
      ? ClipboardCheck
      : request
        ? PenLine
        : FileText;
  const holds = deliveryHolds(item, term.requests);
  const people = (id: string | null) =>
    session.members.find((m) => m.id === id)?.name || "Check owner";
  const canDeliver = b.kind === "delivery" || !!issuance?.appliedRevision;
  const waiting = !!issuance && !issuance.appliedRevision;
  const title = b.kind === "requirement" ? d.title : serviceKinds[b.kind];
  const copy = closure?.copy;
  return (
    <article className="sr-work" aria-label={title}>
      <div className="sr-head">
        <span className="sr-icon" data-complete={!!closure}>
          <Icon size={18} />
        </span>
        <div>
          <h3>{title}</h3>
          <small>
            {people(d.ownerId)} ·{" "}
            {closure
              ? dateLabel(closure.occurredOn)
              : `Due ${dateLabel(d.dueDate)}`}
          </small>
        </div>
        <span className="sr-state" data-late={!closure && d.dueDate < day}>
          {closure
            ? human(closure.outcome)
            : d.dueDate < day
              ? "Overdue"
              : human(d.status)}
        </span>
      </div>
      {!closure && <p className="sr-next">{b.nextAction}</p>}
      {d.description && <p className="sr-description">{d.description}</p>}
      {b.blocksId && !closure && (
        <p className="sr-warning">Required before policy delivery</p>
      )}
      {!!holds.length && !closure && (
        <p className="sr-warning">Delivery on hold · {holds.join(" · ")}</p>
      )}
      {request && (
        <p>
          Requested by {request.requestedBy} on {dateLabel(request.receivedOn)}{" "}
          · {request.reference}
          <br />
          Requested effective {dateLabel(request.effectiveDate)}
        </p>
      )}
      {submitted && (
        <p>
          Sent to {submitted.recipient} · {human(submitted.method)} ·{" "}
          {dateLabel(submitted.occurredOn)} · {submitted.reference}
        </p>
      )}
      {issuance && (
        <p>
          {waiting ? "Scheduled" : "Recorded"} ·{" "}
          {dateLabel(issuance.effectiveDate)} ·{" "}
          {money(issuance.premiumDeltaCents)} premium change ·{" "}
          {issuance.reference}
          {issuance.appliedRevision &&
            ` · Policy revision ${issuance.appliedRevision}`}
          {issuance.discrepancy && ` · ${issuance.discrepancy}`}
        </p>
      )}
      {closure && (
        <>
          <p>
            {closure.recipient
              ? `To ${closure.recipient} · ${human(closure.method!)}`
              : d.resolution}
          </p>
          {copy?.source === "document" && (
            <a
              className="sr-link"
              download
              href={`/api/agency/documents/${copy.documentId}/content`}
            >
              Delivered copy · {copy.sha256.slice(0, 10)}
            </a>
          )}
          {copy?.source === "external" && (
            <p>External copy · {copy.reference}</p>
          )}
          <p>
            Evidence · {closure.reference}
            <br />
            Recorded by {people(closure.by)} · Policy revision{" "}
            {closure.policyRevision}
          </p>
        </>
      )}
      <div className="sr-actions">
        {!closure && writable && (
          <>
            {canDeliver && (
              <button
                className="agency-button primary"
                disabled={!!holds.length}
                onClick={() => start("deliver", item)}
              >
                Record delivery
              </button>
            )}
            {request && !submitted && term.eligible && (
              <button
                className="agency-button primary"
                onClick={() => start("submit", item)}
              >
                Record sent request
              </button>
            )}
            {submitted && !issuance && policy.data.status === "active" && (
              <button
                className="agency-button primary"
                onClick={() =>
                  edit({
                    kind: "policies",
                    action: "policy.endorse",
                    record: policy,
                    accountId: term.account.id,
                    servicing: item,
                  })
                }
              >
                Record carrier endorsement
              </button>
            )}
            {waiting && scheduled && (
              <button
                className="agency-button primary"
                onClick={() => open(scheduled)}
              >
                Review scheduled change
              </button>
            )}
            {!waiting && (
              <button
                className={`agency-button${b.kind === "requirement" ? " primary" : ""}`}
                disabled={!!holds.length}
                onClick={() => start("resolve", item)}
              >
                {canDeliver
                  ? "Delivery not required"
                  : b.kind === "requirement"
                    ? "Resolve requirement"
                    : submitted
                      ? "Declined or withdrawn"
                      : "Withdraw request"}
              </button>
            )}
            <button
              className="agency-button"
              onClick={() => start("followUp", item)}
            >
              Update follow-up
            </button>
          </>
        )}
        <button className="sr-link" onClick={() => open(item)}>
          History
        </button>
      </div>
    </article>
  );
}

function TermView({
  term,
  props,
  day,
}: {
  term: ServiceTerm;
  props: Props;
  day: string;
}) {
  const { session, book, open, edit, navigate } = props;
  const {
    policy: p,
    account,
    win,
    requests,
    latestDelivery,
    renewals,
    eligible,
  } = term;
  const [dialog, setDialog] = useState<{ mode: Action; item?: Work }>();
  const start: Start = (mode, item) => setDialog({ mode, item });
  const writable =
    session.writableKinds.includes("services") &&
    session.writableKinds.includes("policies");
  const d = p.data;
  const openItems = requests.filter((r) => !r.data.postBind.closure);
  const history = requests.filter((r) => r.data.postBind.closure);
  const deliveryOpen = latestDelivery && !latestDelivery.data.postBind.closure;
  const revision = win?.data.binding?.reconciliation?.policyRevision;
  const activeRenewals = renewals.filter(isOpenRenewal);
  const deliveryButton = eligible && writable && !deliveryOpen && (
    <button
      className={`agency-button${!latestDelivery ? " primary" : ""}`}
      onClick={() => start("delivery")}
    >
      {latestDelivery ? "Plan another delivery" : "Plan policy delivery"}
    </button>
  );
  return (
    <section className="op-pipeline sr" aria-label="Policy servicing">
      <button
        className="sr-link sr-back"
        onClick={() => navigate(servicingPath())}
      >
        <ArrowLeft size={15} /> Post-bind servicing
      </button>
      <header className="agency-page-header">
        <div>
          <h1>{account.data.name}</h1>
          <p>
            {d.line} · {d.carrier} · {d.number}
          </p>
        </div>
        <div className="sr-actions">
          <button className="agency-button" onClick={() => open(p)}>
            Open policy
          </button>
          {eligible && writable && (
            <button
              className="agency-button primary"
              onClick={() => start("endorsement")}
            >
              <PenLine size={15} />
              Log endorsement request
            </button>
          )}
        </div>
      </header>
      <div className="sr-layout">
        <div className="sr-stack">
          <div className="sr-between">
            <h2>
              Service work <small>{openItems.length} open</small>
            </h2>
            {eligible && writable && (
              <button
                className="agency-button"
                onClick={() => start("requirement")}
              >
                <Plus size={15} />
                Add requirement
              </button>
            )}
          </div>
          {!deliveryOpen && (
            <div className="sr-delivery">
              <FileText size={20} />
              <div>
                <strong>
                  {latestDelivery?.data.postBind.closure?.outcome ===
                  "delivered"
                    ? "Policy delivery recorded"
                    : latestDelivery
                      ? "Delivery marked not required"
                      : "Policy delivery"}
                </strong>
                <p>
                  {latestDelivery
                    ? `${dateLabel(latestDelivery.data.postBind.closure?.occurredOn)} · See completed work for evidence.`
                    : eligible
                      ? "Choose who will check and deliver the issued copy. No delivery has been recorded here."
                      : "This term is outside the current delivery window."}
                </p>
              </div>
              {deliveryButton}
            </div>
          )}
          {openItems.map((item) => (
            <RequestCard
              key={item.id}
              {...{ term, item, props, start, day, writable }}
            />
          ))}
          {!!history.length && (
            <details className="sr-completed">
              <summary>Completed work ({history.length})</summary>
              {history.map((item) => (
                <RequestCard
                  key={item.id}
                  {...{ term, item, props, start, day, writable }}
                />
              ))}
            </details>
          )}
        </div>
        <aside className="sr-stack">
          <section className="sr-side">
            <div className="sr-between">
              <h2>Issued term</h2>
              <span className="sr-state">
                {human(amsPolicyStatusAt(d, day))}
              </span>
            </div>
            <strong>{d.number}</strong>
            <p>
              {dateLabel(d.effectiveDate)} – {dateLabel(d.expirationDate)}
            </p>
            <p>
              {money(d.premiumCents)} premium · Revision {p.revision}
            </p>
            {d.sourceReference && <p>Source · {d.sourceReference}</p>}
            {d.nonrenewal && (
              <p className="sr-warning">
                Nonrenewal notice · {dateLabel(d.nonrenewal.noticeDate)}
              </p>
            )}
            {revision && revision !== p.revision && (
              <p className="sr-warning">
                Policy changed since the win at revision {revision}. Check the
                latest copy.
              </p>
            )}
            {win && (
              <button className="sr-link" onClick={() => open(win)}>
                View winning opportunity
              </button>
            )}
            <button
              className="sr-link"
              onClick={() => navigate(`accounts/${account.id}`)}
            >
              Open account
            </button>
            {writable && (
              <button
                className="sr-link"
                onClick={() =>
                  edit({
                    kind: "documents",
                    accountId: account.id,
                    initial: { policyId: p.id, category: "policy" },
                  })
                }
              >
                File policy or endorsement
              </button>
            )}
          </section>
          <section className="sr-side">
            <h2>
              <CalendarClock size={17} /> Renewal preparation
            </h2>
            {renewals.length ? (
              <>
                {" "}
                {renewals.map((r) => (
                  <div key={r.id}>
                    <strong>{r.data.title}</strong>
                    <p>
                      {human(r.data.stage)} ·{" "}
                      {session.members.find((m) => m.id === r.data.ownerId)
                        ?.name || "Unassigned"}
                    </p>
                    {isOpenRenewal(r) ? (
                      <p>
                        {r.data.nextAction || "No next action"} ·{" "}
                        <DueDay
                          date={r.data.followUpDate || r.data.expirationDate}
                          day={day}
                        />
                      </p>
                    ) : (
                      <p>{r.data.outcomeReason}</p>
                    )}
                    <button
                      className="sr-link"
                      onClick={() => navigate(marketingPath(r.id, p.id))}
                    >
                      Renewal marketing
                    </button>
                    <button className="sr-link" onClick={() => open(r)}>
                      Open renewal
                    </button>
                  </div>
                ))}
                {!activeRenewals.length && (
                  <p>The recorded renewal outcome is on file.</p>
                )}
              </>
            ) : eligible ? (
              <>
                <p>Suggested review</p>
                <strong>{dateLabel(reviewDate(p, day))}</strong>
                <p>
                  Check the current coverages, open service items and loss
                  history before marketing.
                </p>
                {writable && (
                  <button
                    className="agency-button"
                    onClick={() => start("renewal")}
                  >
                    Start renewal review
                  </button>
                )}
              </>
            ) : (
              <p>No renewal case on file.</p>
            )}
          </section>
        </aside>
      </div>
      {dialog && (
        <ServicingDialog
          {...dialog}
          term={term}
          book={book}
          session={session}
          saved={props.saved}
          close={() => setDialog(undefined)}
        />
      )}
    </section>
  );
}

export function Servicing(props: Props) {
  const { book, session, navigate, policyId } = props;
  const day = today(session.timeZone);
  const index = useMemo(
    () => serviceBook(book, session.members, day, session.timeZone),
    [book, session, day],
  );
  if (!policyId)
    return (
      <ServiceQueue
        {...index}
        session={session}
        navigate={navigate}
        day={day}
      />
    );
  const term = index.terms.get(policyId);
  return term ? (
    <AccountHistory accountId={term.account.id}>
      <TermView key={policyId} props={props} term={term} day={day} />
    </AccountHistory>
  ) : (
    <div className="op-empty">
      <p role="alert">This issued policy is unavailable.</p>
      <button
        className="agency-button"
        onClick={() => navigate(servicingPath())}
      >
        Return to servicing
      </button>
    </div>
  );
}
