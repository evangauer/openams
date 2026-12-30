"use client";

import { useState } from "react";
import { amsCanWrite, type PremiumReviewInput } from "@openams/contracts";
import { useAccountCommand } from "./account-command";
import { sameAccount } from "./account-identity-model";
import { dateLabel, human, money, type AmsRecord } from "./model";
import { DueDay } from "./page-header";
import type { OpportunityProps } from "./opportunities";
import {
  managerNames,
  portalLinkBlock,
  type Case,
  type Line,
} from "./renewal-model";
import { LinkedRequest } from "./renewal-intake";
import { increaseThreshold } from "./premium-comparison";

const actions = {
  receive: "Record offer & assign",
  assign: "Reassign",
  accept: "Accept handoff",
  wait: "Request information",
  resolve: "Record decision",
  reconcile: "Record how a reply was handled",
};
type Mode = Exclude<PremiumReviewInput["type"], "intake">;

export function PremiumHandoff({
  current,
  line,
  props,
  day,
  write,
}: {
  current: Case;
  line: Line;
  props: OpportunityProps;
  day: string;
  write: boolean;
}) {
  const { session, book, open, saved } = props;
  const { record, account } = current;
  const d = record.data,
    review = d.premiumReview;
  const { policy, offer, comparison, comparedPolicy } = line;
  const [mode, setMode] = useState<Mode>();
  const quotes =
    line.deal?.data.markets.filter((m) => m.status === "quoted") || [];
  const [market, setMarket] = useState(offer?.quote?.marketId || "");
  const quote = quotes.find((m) => m.id === market);
  const savedQuote = quotes.find((m) => m.id === offer?.quote?.marketId);
  const mutation = useAccountCommand(saved);
  if (!policy) return null;
  const owner = (id: string) =>
    session.members.find((m) => m.id === id)?.name || "Former teammate";
  const members = session.members.filter(
    (m) => m.active && amsCanWrite(m.role, "renewals"),
  );
  const active = review && review.status !== "reviewed";
  const mine = session.actor.userId === d.ownerId;
  const files = ((book.documents || []) as AmsRecord<"documents">[]).filter(
    (f) =>
      !f.archivedAt &&
      sameAccount(book, f.data.accountId, account.id) &&
      (!f.data.policyId || f.data.policyId === policy.id),
  );
  const source = files.find(
    (f) =>
      f.id === (offer?.document?.id ?? comparedPolicy?.data.sourceDocumentId),
  );
  const messages = (
    (book.correspondence || []) as AmsRecord<"correspondence">[]
  ).filter(
    (m) =>
      !m.archivedAt &&
      sameAccount(book, m.data.accountId, account.id) &&
      (!m.data.policyId || m.data.policyId === policy.id),
  );
  const intake = review?.intake?.filter((i) => i.policyId === policy.id) ?? [];
  // The conversation belongs to the account the renewal was opened on.
  const block = portalLinkBlock(
    session.portalEnabled,
    (book.accounts as AmsRecord<"accounts">[] | undefined)?.find(
      (a) => a.id === d.accountId,
    ),
  );
  const manager = ["admin", "manager"].includes(session.actor.role);
  const premium = offer
    ? offer.premiumCents
    : comparedPolicy?.data.premiumCents;
  const prior = policy.data.premiumCents;
  const threshold = increaseThreshold(book) / 100;
  const assign = mode === "receive" || mode === "assign";
  const brief = mode === "accept" || mode === "reconcile";
  const locked = mutation.busy || mutation.uncertain;
  const options: Mode[] = ["receive"];
  if (active) {
    options.push("assign");
    if (mine) {
      if (review.status !== "accepted") options.push("accept");
      options.push("wait");
      if (!current.lines.some((l) => l.offer && l.comparison?.stale))
        options.push("resolve");
    }
  }
  return (
    <section className="rm-panel" aria-label="Premium and handoff">
      <div className="rm-flex">
        <h2>Renewal premium</h2>
        <small>Agency threshold · {threshold}%</small>
      </div>
      {comparison ? (
        <div className="rm-review">
          <div className="rm-flex">
            <strong>
              {prior ? money(prior) : "Check prior premium"} →{" "}
              {premium == null ? "Premium missing" : money(premium)}
            </strong>
            {comparison.change && <strong>{comparison.change}</strong>}
          </div>
          {comparison.reason ? (
            <p className="rm-warning">Manual review · {comparison.reason}</p>
          ) : (
            comparison.flagged && (
              <p className="rm-warning">
                Increase meets the {threshold}% threshold
              </p>
            )
          )}
          {offer && (
            <p>
              {savedQuote && !comparison.stale && savedQuote.carrier + " · "}
              {offer.reference} ·{" "}
              {offer.effectiveDate
                ? dateLabel(offer.effectiveDate)
                : "Start unknown"}{" "}
              –{" "}
              {offer.expirationDate
                ? dateLabel(offer.expirationDate)
                : "End unknown"}{" "}
              · Coverage {offer.coverage}
            </p>
          )}
          {comparedPolicy && (
            <button className="op-link" onClick={() => open(comparedPolicy)}>
              Issued term · {comparedPolicy.data.number}
            </button>
          )}
          {source && (
            <button className="op-link" onClick={() => open(source)}>
              {source.data.name} · Revision {source.revision}
            </button>
          )}
        </div>
      ) : (
        <p>
          {intake.length
            ? "No renewal offer recorded for this term."
            : "Record the renewal offer, including any missing terms, to start a team review."}
        </p>
      )}
      {review && (
        <>
          <div>
            <strong>
              {current.closed
                ? "Closed"
                : comparison?.stale
                  ? "Source needs review"
                  : human(review.status)}{" "}
              · {d.ownerId ? owner(d.ownerId) : "Unassigned"}
            </strong>
            {!current.closed && (
              <p>
                {d.nextAction || "Review expiring terms"} · Due{" "}
                <DueDay date={d.followUpDate || d.expirationDate} day={day} />
              </p>
            )}
            <p>
              {review.history.findLast((e) => e.type !== "duplicate")?.reason}
            </p>
          </div>
          <details className="rm-disclosure">
            <summary>Handoff history ({review.history.length})</summary>
            {review.history
              .slice()
              .reverse()
              .map((e, i) => (
                <p key={i}>
                  <strong>
                    {e.type === "duplicate"
                      ? "Repeat receipt"
                      : e.type === "reconcile"
                        ? "Reply handled outside the portal"
                        : human(e.type)}{" "}
                    {e.source?.kind === "portal" &&
                      `· Portal revision ${e.source.version} `}
                    {e.source?.kind === "mail" && "· Filed email "}·{" "}
                    {owner(e.by)} → {owner(e.ownerId)}
                  </strong>
                  <br />
                  {new Date(e.at).toLocaleString()} · {e.reason}
                  <br />
                  {e.nextAction} · Due {dateLabel(e.dueDate)}
                </p>
              ))}
            {review.history.length === 20 && (
              <p>See Case details for older revisions.</p>
            )}
          </details>
        </>
      )}
      {!!intake.length && (
        <div className="rm-stack">
          <strong>Linked evidence</strong>
          {intake.map((link) => {
            const { source } = link;
            if (source.kind === "portal" && block)
              return (
                <div className="rm-review" key={source.id}>
                  <strong>
                    Client portal conversation · Revision {source.version}
                  </strong>
                  <p className="rm-warning">
                    {block === "account"
                      ? "This conversation stays with the original account and cannot be opened from here."
                      : "The client portal is not available to you, so this conversation cannot be opened."}
                  </p>
                  {link.reconciled ? (
                    <small>
                      Handled outside the portal · {owner(link.reconciled.by)} ·{" "}
                      {new Date(link.reconciled.at).toLocaleDateString()}
                    </small>
                  ) : (
                    !current.closed && (
                      <small>
                        You can still record the renewal outcome. If a client
                        reply is waiting, OpenAMS stops and says so.{" "}
                        {managerNames(session.members)} can then{" "}
                        {block === "portal"
                          ? "restore portal access"
                          : "restore the original account"}{" "}
                        or record how the reply was handled.
                      </small>
                    )
                  )}
                  {write && manager && !current.closed && !mode && (
                    <button
                      className="op-link"
                      onClick={() => setMode("reconcile")}
                    >
                      {actions.reconcile}
                    </button>
                  )}
                </div>
              );
            if (source.kind === "portal")
              return (
                <LinkedRequest
                  key={source.id}
                  link={link}
                  navigate={props.navigate}
                  closed={current.closed}
                  files={files}
                  open={open}
                />
              );
            const mail = messages.find((m) => m.id === source.id);
            return mail ? (
              <div className="rm-review" key={source.id}>
                <button className="op-link" onClick={() => open(mail)}>
                  {mail.data.subject}
                </button>
                <small>
                  Filed email ·{" "}
                  {dateLabel(mail.data.messageAt || mail.createdAt)} ·{" "}
                  {mail.data.attachmentCount}{" "}
                  {mail.data.attachmentCount === 1
                    ? "attachment"
                    : "attachments"}
                </small>
                {files
                  .filter(
                    (f) =>
                      mail.data.documentIds.includes(f.id) &&
                      f.id !== mail.data.originalDocumentId,
                  )
                  .map((f) => (
                    <button
                      className="op-link"
                      key={f.id}
                      onClick={() => open(f)}
                    >
                      {f.data.name} · Revision {f.revision}
                    </button>
                  ))}
              </div>
            ) : (
              <p key={source.id}>Filed email unavailable.</p>
            );
          })}
        </div>
      )}
      <details className="rm-disclosure">
        <summary>
          Filed correspondence ({messages.length}) and documents ({files.length}
          )
        </summary>
        {messages.map((m) => (
          <p key={m.id}>
            <button className="op-link" onClick={() => open(m)}>
              {dateLabel(m.data.messageAt || m.createdAt)} · {m.data.subject}
            </button>
          </p>
        ))}
        {files.map((f) => (
          <p key={f.id}>
            <button className="op-link" onClick={() => open(f)}>
              {f.data.name} · Revision {f.revision}
            </button>
          </p>
        ))}
        {!messages.length && !files.length && (
          <p>No correspondence or documents filed for this account or term.</p>
        )}
      </details>
      {write && !mode && (
        <div className="rm-actions">
          {options.map((action) => (
            <button
              key={action}
              className="agency-button"
              onClick={() => {
                setMarket(offer?.quote?.marketId || "");
                setMode(action);
              }}
            >
              {actions[action]}
            </button>
          ))}
        </div>
      )}
      {write && mode && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const f = new FormData(event.currentTarget);
            const read = (name: string) => String(f.get(name) || "").trim();
            const file = files.find((f) => f.id === read("document"));
            const data = {
              type: mode,
              ...(assign && { ownerId: read("ownerId") }),
              ...(!brief && {
                nextAction: read("nextAction"),
                dueDate: read("dueDate"),
              }),
              ...(mode === "receive" && {
                offer: {
                  policyId: policy.id,
                  policyVersion: policy.version,
                  reference: read("reference"),
                  document: file
                    ? { id: file.id, version: file.version }
                    : null,
                  ...(quote &&
                    line.deal && {
                      quote: { marketId: quote.id, version: line.deal.version },
                    }),
                  premiumCents: quote
                    ? quote.premiumCents
                    : read("premium")
                      ? Math.round(Number(read("premium")) * 100)
                      : null,
                  effectiveDate: read("effectiveDate") || null,
                  expirationDate: read("expirationDate") || null,
                  coverage: read("coverage"),
                },
              }),
            };
            void mutation
              .run(() => ({
                id: crypto.randomUUID(),
                action: "renewal.review",
                kind: "renewals",
                recordId: record.id,
                expectedVersion: record.version,
                data,
                reason:
                  mode === "accept"
                    ? "Accepted the renewal handoff."
                    : read("reason"),
              }))
              .then((ok) => {
                if (ok) setMode(undefined);
              });
          }}
        >
          <fieldset className="rm-review" disabled={locked}>
            <strong>{actions[mode]}</strong>
            {mode === "resolve" &&
              review &&
              review.offers.length > 1 &&
              current.lines
                .filter((l) => l.offer)
                .map((l) => (
                  <p key={l.id}>
                    {l.policy?.data.number} · {l.offer?.reference} ·{" "}
                    {l.comparison?.reason || l.comparison?.change}
                  </p>
                ))}
            {mode === "receive" && (
              <>
                {!!quotes.length && (
                  <label className="agency-field">
                    <span>Offer source</span>
                    <select
                      value={market}
                      onChange={(e) => setMarket(e.target.value)}
                    >
                      <option value="">Enter premium from a document</option>
                      {quotes.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.carrier} · {money(m.premiumCents!)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="op-grid">
                  <label className="agency-field">
                    <span>Renewal premium ($)</span>
                    <input
                      key={market}
                      disabled={!!quote}
                      type="number"
                      name="premium"
                      min="0"
                      max="1000000000"
                      step="0.01"
                      placeholder="Unknown"
                      defaultValue={
                        quote?.premiumCents != null
                          ? quote.premiumCents / 100
                          : premium == null
                            ? ""
                            : premium / 100
                      }
                    />
                  </label>
                  <label className="agency-field">
                    <span>Coverage vs. expiring</span>
                    <select name="coverage" key={market} defaultValue="unknown">
                      <option value="unknown">Unverified</option>
                      <option value="matches">Verified same</option>
                      <option value="changed">Changed</option>
                    </select>
                  </label>
                  <label className="agency-field">
                    <span>Renewal start</span>
                    <input
                      name="effectiveDate"
                      type="date"
                      defaultValue={
                        offer?.effectiveDate ??
                        comparedPolicy?.data.effectiveDate ??
                        ""
                      }
                    />
                  </label>
                  <label className="agency-field">
                    <span>Renewal end</span>
                    <input
                      name="expirationDate"
                      type="date"
                      defaultValue={
                        offer?.expirationDate ??
                        comparedPolicy?.data.expirationDate ??
                        ""
                      }
                    />
                  </label>
                </div>
                <label className="agency-field">
                  <span>Source reference</span>
                  <input
                    name="reference"
                    required
                    maxLength={500}
                    defaultValue={
                      offer?.reference ?? comparedPolicy?.data.number
                    }
                  />
                </label>
                <label className="agency-field">
                  <span>Filed source document</span>
                  <select name="document" defaultValue={source?.id || ""}>
                    <option value="">Reference only</option>
                    {files.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.data.name}
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  Leave unknown amounts or dates blank for manual review.
                  Identical receipts keep the current assignment and decision.
                </p>
              </>
            )}
            {mode === "reconcile" && (
              <label className="agency-field">
                <span>How the client's reply was handled</span>
                <textarea name="reason" required maxLength={500} rows={2} />
              </label>
            )}
            {!brief && (
              <>
                {assign && (
                  <label className="agency-field">
                    <span>Review owner</span>
                    <select
                      name="ownerId"
                      required
                      defaultValue={d.ownerId || policy.data.producerId || ""}
                    >
                      <option value="">Choose a teammate</option>
                      {members.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="agency-field">
                  <span>
                    {mode === "resolve"
                      ? "Decision and reason"
                      : mode === "wait"
                        ? "Information needed"
                        : "Reason for review"}
                  </span>
                  <textarea name="reason" required maxLength={500} rows={2} />
                </label>
                <label className="agency-field">
                  <span>Next action</span>
                  <input
                    name="nextAction"
                    required
                    maxLength={500}
                    defaultValue={d.nextAction}
                  />
                </label>
                <label className="agency-field">
                  <span>Follow-up due</span>
                  <input
                    type="date"
                    name="dueDate"
                    required
                    defaultValue={d.followUpDate || current.due}
                  />
                </label>
              </>
            )}
            <p>
              {mode === "resolve"
                ? "Complete the review for all linked evidence and offers. The renewal stays open."
                : mode === "reconcile"
                  ? "Use this after OpenAMS reports a waiting client reply that cannot be opened. Your note joins the handoff history. Assignment and follow-up stay as they are. No message will be sent."
                  : assign
                    ? "Whoever you choose also owns the renewal, its next step and its carrier follow-ups. No message will be sent."
                    : "One shared follow-up for this renewal. No message will be sent."}
            </p>
            <div className="rm-actions">
              <button className="agency-button primary" type="submit">
                Save{" "}
                {mode === "accept"
                  ? "acceptance"
                  : mode === "reconcile"
                    ? "note"
                    : "review"}
              </button>
              <button
                className="agency-button"
                type="button"
                onClick={() => setMode(undefined)}
              >
                Cancel
              </button>
            </div>
          </fieldset>
          {mutation.error && (
            <p role="alert" className="op-error">
              {mutation.error}
            </p>
          )}
          {mutation.uncertain && (
            <button
              type="button"
              className="agency-button"
              disabled={mutation.busy}
              onClick={() => void mutation.retry()}
            >
              Retry same save
            </button>
          )}
        </form>
      )}
    </section>
  );
}
