"use client";
import { useId, useMemo, useRef, useState } from "react";
import type { OpportunityProps } from "./opportunities";
import {
  AgencyRequestError,
  command,
  dateLabel,
  money,
  type AmsCommand,
  type AmsMember,
  type AmsRecord,
  type Book,
} from "./model";
import {
  createCommand,
  directoryRate,
  issueCommand,
  type Entry,
} from "./carrier-change-model";
import { parseRate } from "./carrier-model";
import { Picker } from "./picker";

const failed = (e: unknown) =>
  e instanceof Error ? e.message : "The save failed.";
const unconfirmed = (e: unknown) =>
  !(e instanceof AgencyRequestError) || e.status >= 500 || e.status === 408;

/**
 * Adds a new policy from a file row to an account the reviewer chooses, with
 * the same two commands a person would enter by hand: create the draft, then
 * record issuance. The file names no insured, so nothing here picks one.
 */
export function ChangeCreate({
  entry,
  book,
  members,
  saved,
  recheck,
  locked,
}: {
  entry: Entry;
  book: Book;
  members: AmsMember[];
  saved: OpportunityProps["saved"];
  recheck: () => void;
  locked: boolean;
}) {
  const { fact } = entry.row;
  const label = useId();
  const [open, setOpen] = useState(false);
  const [account, setAccount] = useState("");
  const listed = directoryRate(book, fact.carrier, "newCommissionBps");
  const [rate, setRate] = useState(listed === null ? "" : String(listed / 100));
  // Follows the chosen account until someone picks another person.
  const [producer, setProducer] = useState<string | null>(null);
  const accountProducer = (
    (book.accounts || []) as AmsRecord<"accounts">[]
  ).find((a) => a.id === account)?.data.producerId;
  const producers = members.filter((m) => m.active);
  const producerId =
    producer ??
    (producers.some((m) => m.id === accountProducer) ? accountProducer! : "");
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
  const accounts = useMemo(
    () =>
      ((book.accounts || []) as AmsRecord<"accounts">[])
        .filter((a) => !a.archivedAt && !a.data.consolidation)
        .map((a) => ({ id: a.id, label: a.data.name }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [book.accounts],
  );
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
    const commissionBps = parseRate(rate);
    if (Number.isNaN(commissionBps)) {
      setError("Enter the commission rate as a percent from 0 to 100.");
      return;
    }
    if (note !== undefined && !state.pending && state.step === 0)
      state.note = note;
    setBusy(true);
    setError("");
    setRetry(false);
    try {
      if (state.step === 0) {
        const records = await send(() =>
          createCommand(fact, account, crypto.randomUUID(), {
            commissionBps: commissionBps ?? 0,
            producerId: producerId || null,
          }),
        );
        state.draft = records.find(
          (r): r is AmsRecord<"policies"> => r.kind === "policies",
        );
        state.step = 1;
      }
      if (state.step === 1) {
        const draft = state.draft;
        if (!draft)
          throw new Error("The saved policy was not returned. Refresh.");
        await send(() =>
          issueCommand(draft, fact, state.note, crypto.randomUUID()),
        );
        state.step = 2;
      }
      // The check links this row to the policy that was just added.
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
          `The policy was saved as a draft, but issuance was not recorded: ${failed(e)}`,
        );
        recheck();
      } else setError(failed(e));
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return (
      <div className="cc-record">
        <strong>No policy with this number yet</strong>
        <p>
          The file does not say who the insured is. Find the insured on the
          carrier document, choose their account and add the policy.
        </p>
        <div>
          <button
            type="button"
            className="agency-button primary"
            disabled={locked}
            onClick={() => setOpen(true)}
          >
            Add policy to an account
          </button>
        </div>
      </div>
    );
  return (
    <form
      className="cc-record"
      aria-label="Add policy to an account"
      onSubmit={(e) => {
        e.preventDefault();
        void proceed(
          String(new FormData(e.currentTarget).get("note") || "").trim(),
        );
      }}
    >
      <strong>Add policy to an account</strong>
      <p>
        Adds <bdi>{fact.number}</bdi>, {fact.line} with {fact.carrier}, from{" "}
        {dateLabel(fact.effectiveDate)} to{" "}
        {fact.expirationDate && dateLabel(fact.expirationDate)} at{" "}
        {fact.premium != null && money(fact.premium)}, and records it as issued
        with reference <bdi>{fact.reference}</bdi>.
      </p>
      <p>
        The file carries no coverages, taxes, fees, commission rate or
        producer. With a commission rate, the expected commission is recorded
        too. Add what it covers, taxes and fees afterwards with Correct details
        on the policy.
      </p>
      <fieldset disabled={busy || retry || locked || progress.current.step > 0}>
        <div className="agency-field">
          <span id={label}>Insured&apos;s account</span>
          <Picker
            id={label + "-account"}
            labelledBy={label}
            label="Account"
            value={account}
            options={accounts}
            onChange={(id) => setAccount(id || "")}
            placeholder="Choose the account"
            required
          />
        </div>
        <label className="agency-field">
          <span>Commission rate (%)</span>
          <input
            name="rate"
            inputMode="decimal"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
          />
          <small>
            {listed === null
              ? "Your carrier directory has no new business rate for this carrier."
              : "From your carrier directory."}
          </small>
        </label>
        <label className="agency-field">
          <span>Producer</span>
          <select
            name="producer"
            value={producerId}
            onChange={(e) => setProducer(e.target.value)}
          >
            <option value="">Not assigned</option>
            {producers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label className="agency-field">
          <span>Note for the policy history</span>
          <textarea
            name="note"
            rows={2}
            required
            maxLength={500}
            defaultValue={`Carrier file ${source}`}
          />
        </label>
        <label className="dr-check">
          <input type="checkbox" required />I checked the insured and these
          values against the carrier document.
        </label>
      </fieldset>
      <small>
        This saves to OpenAMS only. Nothing is sent to the carrier or the
        client. If the insured has no account yet, add the account first.
      </small>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Saving the policy…</p>}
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
          <button
            className="agency-button primary"
            disabled={busy || locked || progress.current.step > 0}
          >
            Add policy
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
