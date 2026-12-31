"use client";
import { useState } from "react";
import {
  bindingDraft,
  relatedTerm,
  needsBindingResolution,
  issuedComparison,
  type AmsBinding,
} from "@openams/contracts";
import {
  dateLabel,
  money,
  human,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import { Check } from "./binding-choice";
import {
  parseAddresses,
  submissionAddress,
  type SentEmail,
} from "./email-model";
import { accountItems, coverageText } from "./contents-model";
import { IssuedPolicyFields } from "./issued-policy";
import { EmailDraft, type EmailHost } from "./write-email";
import { daysAfter, issuedPolicy, type IssuedFields } from "./sale-model";
import { DueDay } from "./page-header";

type Policy = AmsRecord<"policies">;
function Comparison({
  binding: b,
  issued,
}: {
  binding: AmsBinding;
  issued: Parameters<typeof issuedComparison>[1];
}) {
  const rows = issuedComparison(b, issued);
  const count = rows.filter((r) => r.different).length;
  const delta = issued.premiumCents - b.premiumCents;
  return (
    <div className="bind-table">
      <p className="bind-result">
        <strong>
          {count
            ? `${count} difference${count === 1 ? "" : "s"} ${b.reconciliation ? "reviewed" : "to review"}`
            : "Recorded figures match"}
        </strong>
        {!!delta && (
          <span>
            Premium {delta > 0 ? "+" : "−"}
            {money(Math.abs(delta))}
          </span>
        )}
      </p>
      <table aria-label="Selected quote and issued policy">
        <thead>
          <tr>
            <th>Term</th>
            <th>Client choice</th>
            <th>Issued policy</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} data-changed={r.different}>
              <th scope="row">
                {r.label}
                {r.different && (
                  <small>{b.reconciliation ? "Reviewed" : "Review"}</small>
                )}
              </th>
              <td>{r.chosen}</td>
              <td>{r.issued}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Issued premium plus taxes and fees{" "}
        <strong>
          {money(issued.premiumCents + issued.taxCents + issued.feeCents)}
        </strong>
      </p>
    </div>
  );
}

/** The choice that enters the issued policy here instead of picking one on file. */
export const NEW_POLICY = "new";

export function Reconcile({
  binding: b,
  policies,
  id,
  pick,
  issued,
  book,
}: {
  book: Book;
  binding: AmsBinding;
  policies: Policy[];
  id: string;
  pick: (id: string) => void;
  /** Left out when the policy has to be one already on file. */
  issued?: Omit<Parameters<typeof IssuedPolicyFields>[0], "fields"> & {
    fields: IssuedFields;
  };
}) {
  const adding = id === NEW_POLICY && issued;
  const entered = adding
    ? issuedPolicy(adding.fields, accountItems(adding.book, adding.accountId))
    : undefined;
  const policy = policies.find((p) => p.id === id);
  const p = entered && "policy" in entered ? entered.policy : policy?.data;
  const changed = p && needsBindingResolution(b, p);
  return (
    <>
      <h3>Review issued term</h3>
      <p className="op-hint">
        Check the issued policy against the client’s choice and written
        confirmation.
      </p>
      {b.confirmation?.assessment.status === "review" && (
        <div className="bind-block">
          <strong>Carrier confirmation needs review</strong>
          <p>{b.confirmation.assessment.details}</p>
          <p>
            Document the resolution below, even if the issued figures match.
          </p>
        </div>
      )}
      <label className="agency-field bind-policy">
        <span>Issued policy term</span>
        <select
          required
          name="policyId"
          value={id}
          onChange={(e) => pick(e.target.value)}
        >
          <option value="" disabled>
            {policies.length || issued
              ? "Select the corresponding policy"
              : "No active issued terms on this account"}
          </option>
          {issued && (
            <option value={NEW_POLICY}>Not in OpenAMS yet: add it now</option>
          )}
          {policies.map(({ id, data }) => (
            <option key={id} value={id} disabled={!relatedTerm(b, data)}>
              {data.number} · {data.carrier} · {data.line} ·{" "}
              {dateLabel(data.effectiveDate)}
            </option>
          ))}
        </select>
      </label>
      {adding && <IssuedPolicyFields {...adding} />}
      {p && (
        <div key={policy?.version || NEW_POLICY}>
          <Comparison binding={b} issued={p} />
          <div className="bind-terms">
            <strong>Agreed terms</strong>
            <p>{b.terms}</p>
            {policy && (
              <strong>Issued coverages · revision {policy.revision}</strong>
            )}
            {!policy ? null : p.coverages.length ? (
              p.coverages.map((c, i) => (
                <p key={i}>{coverageText(c, book)}</p>
              ))
            ) : (
              <p>
                No coverage detail on file. Check the original declarations.
              </p>
            )}
            {policy && (
              <p>
                Issuance reference ·{" "}
                {p.sourceReference || "No source reference"}
              </p>
            )}
            {p.sourceDocumentId && (
              <a
                className="sp-original"
                href={`/api/agency/documents/${p.sourceDocumentId}/content`}
                download
              >
                Download policy source
              </a>
            )}
          </div>
          <div className="op-grid">
            <label className="agency-field agency-span">
              <span>Coverage review</span>
              <textarea
                rows={2}
                name="review"
                required
                maxLength={2000}
                placeholder="Document the limits, deductibles, exclusions and endorsements checked."
              />
            </label>
            <label className="agency-field agency-span">
              <span>
                Resolution of differences{changed ? " (required)" : ""}
              </span>
              <textarea
                rows={2}
                name="resolution"
                required={!!changed}
                maxLength={2000}
                placeholder="Include any wording differences and who approved the final terms."
              />
            </label>
            <div className="agency-span">
              <Check>
                I checked the issued documents, confirmed this is the correct
                term and resolved all differences.
              </Check>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function RecordEvent({
  binding: b,
  day,
  email,
}: {
  binding: AmsBinding;
  day: string;
  email: EmailHost;
}) {
  const [sent, setSent] = useState<SentEmail>();
  const [assessment, assess] = useState("");
  const request = b.request;
  const draft = bindingDraft(b);
  return (
    <>
      <h3>{request ? "Record carrier confirmation" : "Review bind request"}</h3>
      {request ? (
        <div className="sp-callout">
          <strong>Request recorded · {dateLabel(request.occurredOn)}</strong>
          <p>
            {b.recipient} · {request.reference}
          </p>
          <p>
            Continue only after receiving written carrier confirmation. An
            acknowledgment of receipt is insufficient.
          </p>
          <details className="bind-history">
            <summary>Compare with the recorded request</summary>
            <p>{request.text}</p>
          </details>
        </div>
      ) : (
        <div className="bind-letter">
          <strong>Draft for {b.recipient}</strong>
          <EmailDraft
            {...email}
            text={draft}
            start={{
              subject: `Bind request: ${b.line} for ${b.applicant}`,
              to:
                parseAddresses(b.recipient).addresses.join(", ") ||
                submissionAddress(email.book, b.carrier),
              carrier: b.carrier,
            }}
            sent={setSent}
          />
        </div>
      )}
      <div className="op-grid">
        <label className="agency-field">
          <span>{request ? "Confirmation date" : "Request date"}</span>
          <input
            key={sent?.id}
            type="date"
            name="occurredOn"
            required
            defaultValue={sent?.on || day}
            min={request?.occurredOn || b.decisionOn}
            max={day}
          />
        </label>
        <label className="agency-field">
          <span>
            {request
              ? "Check for issued policy on"
              : "Follow up with carrier on"}
          </span>
          <input
            name="followUpOn"
            type="date"
            required
            min={day}
            defaultValue={daysAfter(day, request ? 14 : 3)}
          />
        </label>
        <label className="agency-field agency-span">
          <span>
            {request
              ? "Written confirmation reference"
              : "Sent request reference"}
          </span>
          <input
            key={sent?.id}
            name="reference"
            required
            defaultValue={sent?.reference}
            maxLength={500}
            placeholder={
              request
                ? "Binder, email or document reference"
                : "Portal receipt, email or file reference"
            }
          />
        </label>
        {request && (
          <>
            <label className="agency-field agency-span">
              <span>Confirmation compared with request</span>
              <select
                name="assessment"
                required
                value={assessment}
                onChange={(e) => assess(e.target.value)}
              >
                <option value="" disabled>
                  Check dates, premium, coverage and conditions
                </option>
                <option value="matches">Matches the request</option>
                <option value="review">Differences or open questions</option>
              </select>
            </label>
            {assessment === "review" && (
              <label className="agency-field agency-span">
                <span>What needs review?</span>
                <textarea
                  name="details"
                  rows={3}
                  required
                  maxLength={2000}
                  placeholder="Record any changed terms and who needs to confirm them."
                />
              </label>
            )}
          </>
        )}
        <div className="agency-span">
          <Check key={assessment}>
            {request
              ? "I reviewed the carrier’s written confirmation for this selection."
              : "I verified the request above was sent to this destination."}
          </Check>
        </div>
      </div>
    </>
  );
}

export function BindingHistory({
  binding: b,
  tracked,
  session,
  day,
  expanded,
}: {
  binding: AmsBinding;
  /** Whether anyone still has work on it. */
  tracked: boolean;
  session: AgencySession;
  day: string;
  expanded: boolean;
}) {
  const person = (id: string) =>
    session.members.find((m) => m.id === id)?.name || "Former team member";
  const r = b.reconciliation;
  return (
    <details className="sp-disclosure bind-history" open={expanded}>
      <summary>Decision history and conditions</summary>
      <strong>Client choice · {dateLabel(b.decisionOn)}</strong>
      <p>
        {b.chosenBy} · {b.authorization} · Recorded by {person(b.selected.by)}
      </p>
      <p>
        {b.applicant} · {b.line} · {b.carrier} · {money(b.premiumCents)} · Quote
        at revision {b.quoteRevision}
      </p>
      {b.quoteReference && <p>Quote reference · {b.quoteReference}</p>}
      {b.comparison ? (
        <a
          className="sp-original"
          download
          href={`/api/agency/documents/${b.comparison.documentId}/content`}
        >
          {b.proposalReference}
        </a>
      ) : (
        <p>{b.proposalReference}</p>
      )}
      <p>{b.terms}</p>
      {b.conditions.map((c) => (
        <p key={c.id}>
          {c.label} · {human(c.status)} · Due{" "}
          <DueDay
            date={c.dueDate}
            day={day}
            done={!tracked || c.status !== "open"}
          />{" "}
          before {c.dueBefore === "request" ? "request" : "term review"}
          {c.evidence && ` · ${c.evidence}`}
        </p>
      ))}
      {b.request && (
        <>
          <strong>Request · {dateLabel(b.request.occurredOn)}</strong>
          <p>
            {b.recipient} · {b.request.reference} · Recorded by{" "}
            {person(b.request.by)}
          </p>
          <details>
            <summary>Recorded request wording</summary>
            <p>{b.request.text}</p>
          </details>
        </>
      )}
      {b.confirmation && (
        <>
          <strong>
            Carrier confirmation · {dateLabel(b.confirmation.occurredOn)}
          </strong>
          <p>
            {b.confirmation.reference} · Recorded by {person(b.confirmation.by)}
          </p>
          <p>
            {b.confirmation.assessment.status === "review"
              ? `Flagged at confirmation · ${b.confirmation.assessment.details}`
              : "Recorded as matching the request"}
          </p>
        </>
      )}
      {b.stopped && (
        <>
          <strong>Tracking ended · {person(b.stopped.by)}</strong>
          <p>
            {b.stopped.reason} {b.stopped.reference}
          </p>
        </>
      )}
      {r && (
        <>
          <strong>
            Reconciled with {r.number} · revision {r.policyRevision} ·{" "}
            {person(r.by)}
          </strong>
          <Comparison binding={b} issued={r} />
          <p>{r.review}</p>
          {r.resolution && <p>Resolution · {r.resolution}</p>}
        </>
      )}
    </details>
  );
}
