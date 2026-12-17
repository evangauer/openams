"use client";
import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, FileSearch } from "lucide-react";
import {
  compareDownload,
  type AmsDownloadFacts,
  type AmsDownloadReviewInput,
} from "@openams/contracts";
import { dateLabel, money, today } from "./model";
import type { OpportunityProps } from "./opportunities";
import { useAccountCommand } from "./account-command";
import {
  downloadFacts,
  downloadPath,
  initialFields,
  type Placement,
  type Review,
  type Term,
} from "./download-model";

type Props = {
  props: OpportunityProps;
  row: Placement;
  policy: Term;
  source: Pick<AmsDownloadReviewInput, "sha256" | "message" | "transaction">;
  previous?: Review["data"];
  dirty: (value: boolean) => void;
  lock: (value: boolean) => void;
  readOnly: boolean;
  change?: () => void;
};
function value(raw: string | number | null) {
  return typeof raw === "number"
    ? money(raw)
    : raw === null
      ? "Not itemized"
      : /^\d{4}-\d{2}-\d{2}$/.test(raw)
        ? dateLabel(raw)
        : raw;
}
export function DownloadDecision({
  props,
  row,
  policy,
  source,
  previous,
  dirty,
  lock,
  readOnly,
  change,
}: Props) {
  const { deal, binding: b } = row;
  const p = policy.data;
  const [fields, setFields] = useState(() => initialFields(previous?.facts));
  const [coverage, assess] = useState<AmsDownloadFacts["coverage"]>(
    previous?.facts.coverage || "unchecked",
  );
  const facts = downloadFacts(fields, coverage);
  const result = compareDownload(b, p, facts);
  const [status, decide] = useState<AmsDownloadReviewInput["status"]>(
    previous?.status === "held" ? "held" : "cleared",
  );
  const [checked, confirm] = useState(false);
  const mutation = useAccountCommand((records) => {
    props.saved(records);
    props.navigate(downloadPath(deal.id));
  });
  const locked = mutation.busy || mutation.uncertain;
  const reason =
    status === "released" ||
    (!!row.review && !previous) ||
    (status === "cleared" &&
      (!!result.differences.length || previous?.status === "held"));
  const day = today(props.session.timeZone);
  const followUp = previous?.followUpOn || b.reviewOn;
  const applicantChanged =
    b.applicant !== (row.account.data.legalName || row.account.data.name);
  const clearingBlocked =
    (status !== "released" && applicantChanged) ||
    (status === "cleared" && (!!result.missing.length || result.mustCorrect));
  const amount = result.delta;
  const different = !!result.differences.length;
  const changedSince =
    previous &&
    previous.policyVersion !== policy.version &&
    !(
      previous.policyStatus === "draft" &&
      p.status === "active" &&
      policy.revision === previous.policyRevision + 1
    );
  async function save(form: FormData) {
    if (locked || !checked || clearingBlocked || readOnly) return;
    const input: AmsDownloadReviewInput = {
      ...source,
      policyId: policy.id,
      policyVersion: policy.version,
      kind: deal.data.renewal ? "renewal" : "new_business",
      status,
      followUpOn: status === "held" ? String(form.get("due")) : null,
      facts,
      review:
        status === "released"
          ? previous!.review
          : String(form.get("review") || ""),
      resolution: String(form.get("resolution") || ""),
      reviewed: true,
    };
    lock(true);
    await mutation.run(() => ({
      kind: "opportunities",
      action: "opportunity.download",
      id: crypto.randomUUID(),
      expectedVersion: deal.version,
      recordId: deal.id,
      reason: "",
      data: input,
    }));
  }
  // An uncertain network response must retry the same command before changing the source.
  useEffect(() => {
    lock(locked);
  }, [lock, locked]);
  return (
    <form
      className="dr-decision"
      onSubmit={(e) => {
        e.preventDefault();
        void save(new FormData(e.currentTarget));
      }}
      onChange={() => dirty(true)}
    >
      <section className="dr-panel">
        <div className="dr-between">
          <div>
            <h2>
              <FileSearch size={18} />
              Term comparison
            </h2>
            <p>
              {b.applicant} · {p.number} ·{" "}
              {deal.data.renewal ? "Renewal" : "New business"} ·{" "}
              {p.status === "draft" ? "Draft" : "Issued"} revision{" "}
              {policy.revision}
            </p>
          </div>
          {readOnly && change && (
            <button className="agency-button" type="button" onClick={change}>
              Recheck download
            </button>
          )}
        </div>
        {applicantChanged && (
          <p className="dr-alert">
            The applicant on the proposal differs from the current account.
            Verify the account and proposal before saving a review.
          </p>
        )}
        {changedSince && (
          <p className="dr-alert">
            The policy changed. These figures compare the saved transcription
            with the latest term.
          </p>
        )}
        <p>
          {readOnly
            ? "The carrier column shows the saved staff entry. Verify any changes against the original."
            : "Enter values from the original. Use zero for verified zero charges. Leave unknown values blank for follow-up."}
        </p>
        <div className="dr-table" aria-label="Term comparison">
          <div className="dr-data dr-caption">
            <span>Field</span>
            <span>Accepted proposal</span>
            <span>OpenAMS policy</span>
            <span>Carrier original · staff entry</span>
          </div>
          {result.rows.map((r) => {
            const amountField = r.key.endsWith("Cents"),
              dateField = r.key.endsWith("Date");
            const differs = r.termDifference || r.proposalDifference;
            return (
              <div className="dr-data" key={r.key} data-different={differs}>
                <strong>{r.label}</strong>
                <span>
                  <small>Accepted proposal</small>
                  {value(r.selected)}
                </span>
                <span>
                  <small>OpenAMS policy</small>
                  {value(r.recorded)}
                </span>
                <label className="agency-field">
                  <span>Carrier original</span>
                  <input
                    aria-label={
                      "Original " +
                      r.label.toLowerCase() +
                      (amountField ? " ($)" : "")
                    }
                    type={dateField ? "date" : amountField ? "number" : "text"}
                    min={amountField ? 0 : undefined}
                    max={amountField ? 1000000000 : undefined}
                    step={amountField ? "0.01" : undefined}
                    maxLength={500}
                    placeholder={amountField ? "0.00" : "From original"}
                    disabled={readOnly || locked || status === "released"}
                    value={fields[r.key]}
                    onChange={(e) =>
                      setFields({ ...fields, [r.key]: e.target.value })
                    }
                  />
                  {differs && (
                    <em>
                      {r.termDifference
                        ? r.proposalDifference
                          ? "Differs from both"
                          : "Differs from policy"
                        : r.selected === null
                          ? "Additional charge"
                          : "Differs from proposal"}
                    </em>
                  )}
                </label>
              </div>
            );
          })}
        </div>
        <div className="dr-between dr-summary" aria-live="polite">
          <strong>
            {different ? (
              <AlertTriangle size={16} />
            ) : !result.missing.length ? (
              <CheckCircle2 size={16} />
            ) : null}
            {different
              ? `${result.differences.length} difference${result.differences.length === 1 ? "" : "s"} · ${result.differences.join(", ")}`
              : result.missing.length
                ? `${result.missing.length} fields to check`
                : "Compared fields match"}
          </strong>
          {amount !== null && (
            <span>
              Premium vs. proposal ·{" "}
              {amount === 0
                ? "Unchanged"
                : (amount > 0 ? "+" : "−") + money(Math.abs(amount))}
            </span>
          )}
        </div>
      </section>
      <section className="dr-panel">
        <h2>Coverage and confirmation</h2>
        <div className="dr-selects">
          <div>
            <strong>Accepted terms</strong>
            <p className="dr-text">{b.terms}</p>
            <p>Written confirmation · {b.confirmation?.reference}</p>
            {b.confirmation?.assessment.status === "review" && (
              <p className="dr-alert">{b.confirmation.assessment.details}</p>
            )}
          </div>
          <div>
            <strong>Policy coverage</strong>
            {p.coverages.length ? (
              p.coverages.map((c, i) => (
                <p key={i}>
                  {[
                    c.name,
                    c.limit && "Limit " + c.limit,
                    c.deductible && "Deductible " + c.deductible,
                    c.notes,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              ))
            ) : (
              <p>Check the declarations. No coverage detail on this record.</p>
            )}
          </div>
        </div>
        <label className="agency-field">
          <span>Coverage review</span>
          <select
            disabled={readOnly || locked || status === "released"}
            value={coverage}
            onChange={(e) =>
              assess(e.target.value as AmsDownloadFacts["coverage"])
            }
          >
            <option value="unchecked">Review outstanding</option>
            <option value="matches">
              Wording, limits and deductibles match
            </option>
            <option value="different">Differences found</option>
          </select>
        </label>
      </section>
      {!readOnly && (
        <section className="dr-panel">
          <h2>Review decision</h2>
          <fieldset disabled={locked}>
            <div className="dr-actions dr-choice">
              {[
                ["cleared", "Clear review"],
                ["held", "Place on hold"],
                ...(previous ? [["released", "Withdraw review"]] : []),
              ].map(([key, title]) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={key === status}
                  onClick={() => {
                    decide(key as typeof status);
                    confirm(false);
                    dirty(true);
                  }}
                >
                  {title}
                </button>
              ))}
            </div>
            {status === "held" && (
              <label className="agency-field">
                <span>Follow-up date</span>
                <input
                  type="date"
                  name="due"
                  required
                  min={day}
                  defaultValue={followUp && followUp >= day ? followUp : day}
                />
              </label>
            )}
            {status === "released" ? (
              <p className="dr-alert">
                Withdraw only an incorrect link. This removes its issuance hold.
                The review stays in history.{" "}
                {p.status === "draft"
                  ? "You can then select the correct draft for this transaction."
                  : "The transaction stays reserved for this issued policy."}
              </p>
            ) : (
              <>
                {clearingBlocked && !applicantChanged && (
                  <p className="dr-alert">
                    {result.mustCorrect
                      ? "The original differs from the policy. Save a hold, verify the discrepancy and correct the policy separately."
                      : "Finish all fields and check coverage, or save a hold."}
                  </p>
                )}
                <label className="agency-field">
                  <span>
                    {status === "held"
                      ? "Hold reason and next action"
                      : "Coverage checks and evidence"}
                  </span>
                  <textarea
                    name="review"
                    required
                    maxLength={2000}
                    rows={2}
                    defaultValue={previous?.review || ""}
                    placeholder="Record what you checked against the original and what needs attention."
                  />
                </label>
              </>
            )}
            {reason && (
              <label className="agency-field">
                <span>
                  {status === "released"
                    ? "Withdrawal reason"
                    : "Resolution and authorization"}
                </span>
                <textarea
                  required
                  name="resolution"
                  maxLength={2000}
                  rows={2}
                />
              </label>
            )}
            <label className="dr-check">
              <input
                type="checkbox"
                required
                checked={checked}
                onChange={(e) => confirm(e.target.checked)}
              />
              {status === "released"
                ? "I verified the incorrect association and the reason to withdraw this review."
                : `I verified the insured, policy number and ${deal.data.renewal ? "renewal" : "new-business"} issuance on the original. This transaction will be reserved for this policy.`}
            </label>
          </fieldset>
          {mutation.error && <p role="alert">{mutation.error}</p>}
          <div className="dr-between">
            <p>
              Internal review only. Issuance and the final win are separate
              decisions.
            </p>
            {mutation.uncertain ? (
              <button
                type="button"
                className="agency-button primary"
                disabled={mutation.busy}
                onClick={() => void mutation.retry()}
              >
                Retry same save
              </button>
            ) : (
              <button
                type="submit"
                className="agency-button primary"
                disabled={locked || !checked || clearingBlocked}
              >
                {mutation.busy
                  ? "Saving…"
                  : status === "held"
                    ? "Save hold"
                    : status === "released"
                      ? "Confirm withdrawal"
                      : "Save clearance"}
              </button>
            )}
          </div>
        </section>
      )}
    </form>
  );
}
