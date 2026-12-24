"use client";
import { useRef, useState } from "react";
import {
  recordingSource,
  renewalNumber,
  returnedPremium,
} from "@openams/contracts";
import type { OpportunityProps } from "./opportunities";
import { dateLabel, money, type Book } from "./model";
import {
  directoryRate,
  type Entry,
  type RecordPlan,
} from "./carrier-change-model";
import { rateLabel } from "./carrier-model";
import { recordProblem, recordRows, unconfirmed } from "./record-rows";
import { premiumChange } from "./renewal-model";

/**
 * Records one reviewed file change on its policy, as a person would enter it by hand.
 * The file is checked again with the same save, so the row links to the result.
 * Nothing is sent to the carrier.
 */
export function ChangeRecord({
  entry,
  plan,
  book,
  saved,
  locked,
}: {
  entry: Entry;
  plan: RecordPlan;
  book: Book;
  saved: OpportunityProps["saved"];
  locked: boolean;
}) {
  const { fact } = entry.row;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const note = useRef("");
  const { term } = plan;
  const checkCoverage = fact.kind === "renewal" && term.data.coverages.length > 0;
  const number = term.data.number;
  const rate =
    fact.kind === "renewal"
      ? directoryRate(book, term.data.carrier, "renewalCommissionBps")
      : null;
  const source = recordingSource(entry.batch.data.name, entry.row, entry.index);

  async function proceed(text?: string) {
    if (busy) return;
    if (text !== undefined) note.current = text;
    setBusy(true);
    setError("");
    setRetry(false);
    try {
      const { failed } = await recordRows(
        entry.batch,
        [{ index: entry.index, note: note.current, ...(checkCoverage && { coverageChecked: true }) }],
        saved,
      );
      if (failed.length) setError(failed[0].message);
    } catch (e) {
      setRetry(unconfirmed(e));
      setError(recordProblem(e));
    } finally {
      setBusy(false);
    }
  }

  const title =
    fact.kind === "renewal"
      ? "Record renewal on policy"
      : fact.kind === "new_business"
        ? "Record issuance on policy"
      : fact.kind === "cancellation"
        ? "Record cancellation on policy"
        : fact.kind === "reinstatement"
          ? "Record reinstatement on policy"
          : "Record endorsement on policy";
  if (!open)
    return (
      <div className="cc-record">
        <strong>
          {fact.kind === "new_business"
            ? "Issuance not recorded yet"
            : "Not on the policy yet"}
        </strong>
        <p>
          {fact.kind === "new_business"
            ? "The draft agrees with the file on the number, carrier, line, dates and premium. Check it against the carrier document, then record issuance."
            : "The file and the policy agree on the number, carrier and line, and nothing is recorded for this change. Check it against the carrier document, then record it."}
        </p>
        <div>
          <button
            type="button"
            className="agency-button primary"
            disabled={locked}
            onClick={() => setOpen(true)}
          >
            {title}
          </button>
        </div>
      </div>
    );
  return (
    <form
      className="cc-record"
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        void proceed(
          String(new FormData(e.currentTarget).get("note") || "").trim(),
        );
      }}
    >
      <strong>{title}</strong>
      {fact.kind === "renewal" && (
        <>
          <p>
            Adds the term <bdi>{renewalNumber(plan, fact)}</bdi> from{" "}
            {dateLabel(fact.effectiveDate)} to{" "}
            {fact.expirationDate && dateLabel(fact.expirationDate)}, linked to
            the expiring term <bdi>{number}</bdi>, and records it as issued with
            reference <bdi>{fact.reference}</bdi>.
          </p>
          <p className="cc-change">
            Term premium {money(plan.from)} → {money(plan.to)} ·{" "}
            {premiumChange(plan.to, plan.from)}
          </p>
          <p>
            {rate === null
              ? "What it covers, taxes, fees, commission rate and producer are copied from the expiring term."
              : `What it covers, taxes, fees and producer are copied from the expiring term. The commission rate is ${rateLabel(rate)}, the renewal rate in your carrier directory.`}{" "}
            Check them against the declarations. If something changed, use
            Correct details on the new term.
          </p>
        </>
      )}
      {fact.kind === "new_business" && (
        <>
          <p>
            Records the draft <bdi>{number}</bdi> as issued with reference{" "}
            <bdi>{fact.reference}</bdi>, for {dateLabel(fact.effectiveDate)} to{" "}
            {dateLabel(term.data.expirationDate)} at {money(plan.to)}.
          </p>
          <p>
            Recording issuance creates the expected commission, as it does by
            hand. Check the coverages on the draft against the declarations.
          </p>
        </>
      )}
      {fact.kind === "endorsement" && (
        <>
          <p>
            Adds endorsement <bdi>{fact.reference}</bdi> to <bdi>{number}</bdi>,
            effective {dateLabel(fact.effectiveDate)}.
          </p>
          <p className="cc-change">
            Term premium {money(plan.from)} → {money(plan.to)} ·{" "}
            {premiumChange(plan.to, plan.from)}
          </p>
          {plan.scheduled && (
            <p>
              The date is in the future, so the endorsement is saved as
              scheduled. The premium changes when it is applied on the policy.
            </p>
          )}
        </>
      )}
      {fact.kind === "cancellation" && (
        <>
          <p>
            Cancels <bdi>{number}</bdi> effective{" "}
            {dateLabel(fact.effectiveDate)}, reference{" "}
            <bdi>{fact.reference}</bdi>.
          </p>
          {!!fact.delta && (
            <p>
              {!returnedPremium(plan, fact)
                ? `The file shows a premium change of ${money(fact.delta)}, which can't be a return on this term. It is not saved. Check it with the carrier.`
                : `Return premium ${money(-fact.delta)}. ${
                    term.data.billing === "agency"
                      ? "Accounting still has to post the return to the client."
                      : "The commission to give back on it is recorded as expected."
                  }`}
            </p>
          )}
        </>
      )}
      {fact.kind === "reinstatement" && (
        <>
          <p>
            Reinstates <bdi>{number}</bdi> effective{" "}
            {dateLabel(fact.effectiveDate)}, reference{" "}
            <bdi>{fact.reference}</bdi>. The policy becomes active again and
            keeps the cancellation
            {term.data.cancellationDate &&
              " of " + dateLabel(term.data.cancellationDate)}{" "}
            in its history.
          </p>
          {fact.effectiveDate !== term.data.cancellationDate && (
            <p>
              The reinstatement date is after the cancellation date, so the
              history shows a gap in coverage between them. Confirm the gap on
              the carrier notice.
            </p>
          )}
          {!!fact.delta && (
            <p>
              The file shows a premium change of {money(fact.delta)}. A
              reinstatement record has no premium field, so handle any premium
              separately.
            </p>
          )}
        </>
      )}
      <fieldset disabled={busy || retry || locked}>
        <label className="agency-field">
          <span>
            {fact.kind === "cancellation"
              ? "Cancellation reason"
              : "Note for the policy history"}
          </span>
          <textarea
            name="note"
            rows={2}
            required
            maxLength={500}
            defaultValue={
              fact.kind === "cancellation" ? "" : source
            }
            placeholder={
              fact.kind === "cancellation"
                ? "The reason on the carrier notice"
                : undefined
            }
          />
        </label>
        <label className="dr-check">
          <input type="checkbox" required />
          {checkCoverage
            ? "I checked the insured, premium, coverages, limits and deductibles against the renewal declarations."
            : "I checked the insured and these values against the carrier document."}
        </label>
      </fieldset>
      <small>
        This saves to OpenAMS only. Nothing is sent to the carrier or the
        client.
      </small>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Saving to the policy…</p>}
      <div className="dr-actions">
        {retry ? (
          <button
            type="button"
            className="agency-button primary"
            disabled={busy}
            onClick={() => void proceed()}
          >
            Try again
          </button>
        ) : (
          <button className="agency-button primary" disabled={busy || locked}>
            Record on policy
          </button>
        )}
        {!retry && (
          <button
            type="button"
            className="agency-button"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              setError("");
            }}
          >
            Not now
          </button>
        )}
      </div>
    </form>
  );
}
