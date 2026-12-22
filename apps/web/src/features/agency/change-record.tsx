"use client";
import { useRef, useState } from "react";
import type { OpportunityProps } from "./opportunities";
import {
  AgencyRequestError,
  command,
  dateLabel,
  money,
  type AmsCommand,
  type AmsRecord,
  type Book,
} from "./model";
import {
  directoryRate,
  issueCommand,
  recordCommand,
  renewalDraft,
  renewalNumber,
  type Entry,
  type RecordPlan,
} from "./carrier-change-model";
import { rateLabel } from "./carrier-model";
import { premiumChange } from "./renewal-model";

const failed = (e: unknown) =>
  e instanceof Error ? e.message : "The save failed.";
const unconfirmed = (e: unknown) =>
  !(e instanceof AgencyRequestError) || e.status >= 500 || e.status === 408;

/**
 * Records a reviewed file change on its policy with the same commands a person
 * would enter by hand, then rechecks the file so the row links to the result.
 * Nothing is sent to the carrier.
 */
export function ChangeRecord({
  entry,
  plan,
  book,
  saved,
  recheck,
  locked,
}: {
  entry: Entry;
  plan: RecordPlan;
  book: Book;
  saved: OpportunityProps["saved"];
  recheck: () => void;
  locked: boolean;
}) {
  const { fact } = entry.row;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  // Keep each command whole across a lost response so a retry replays it.
  const progress = useRef<{
    step: number;
    note: string;
    pending: AmsCommand | null;
    draft?: AmsRecord<"policies">;
  }>({ step: 0, note: "", pending: null });
  const { term } = plan;
  const number = term.data.number;
  const rate =
    fact.kind === "renewal"
      ? directoryRate(book, term.data.carrier, "renewalCommissionBps")
      : null;
  const source = `${entry.batch.data.name}, row ${entry.index + 1}`;

  async function send(make: () => AmsCommand) {
    const state = progress.current;
    state.pending ||= make();
    try {
      const result = await command(state.pending);
      state.pending = null;
      saved(result.records);
      return result.records;
    } catch (e) {
      if (!unconfirmed(e)) state.pending = null;
      throw e;
    }
  }
  async function proceed(note?: string) {
    const state = progress.current;
    if (busy) return;
    if (note !== undefined && !state.pending && state.step === 0)
      state.note = note;
    setBusy(true);
    setError("");
    setRetry(false);
    try {
      if (state.step === 0) {
        const records = await send(() =>
          recordCommand(plan, fact, state.note, crypto.randomUUID(), rate),
        );
        state.draft = renewalDraft(records, plan);
        state.step = fact.kind === "renewal" ? 1 : 2;
      }
      if (state.step === 1) {
        const draft = state.draft;
        if (!draft)
          throw new Error("The saved renewal term was not returned. Refresh.");
        await send(() =>
          issueCommand(draft, fact, state.note, crypto.randomUUID()),
        );
        state.step = 2;
      }
      // The check links this row to what was just recorded.
      recheck();
    } catch (e) {
      if (unconfirmed(e)) {
        setRetry(true);
        setError(
          "The save could not be confirmed. Retry to check the same save safely.",
        );
      } else if (state.step === 1) {
        // The draft exists. Show it on the row instead of offering a second one.
        setError(
          `The renewal term was saved as a draft, but issuance was not recorded: ${failed(e)}`,
        );
        recheck();
      } else {
        setError(
          e instanceof AgencyRequestError && e.code === "stale_record"
            ? "The policy changed. Recheck the file, review the row and try again."
            : failed(e),
        );
      }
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
              The file shows a premium change of {money(fact.delta)}. A
              cancellation record has no premium field, so handle any return
              premium separately.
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
              fact.kind === "cancellation" ? "" : `Carrier file ${source}`
            }
            placeholder={
              fact.kind === "cancellation"
                ? "The reason on the carrier notice"
                : undefined
            }
          />
        </label>
        <label className="dr-check">
          <input type="checkbox" required />I checked the insured and these
          values against the carrier document.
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
            Retry same save
          </button>
        ) : (
          <button className="agency-button primary" disabled={busy || locked}>
            Record on policy
          </button>
        )}
        {!retry && progress.current.step === 0 && (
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
