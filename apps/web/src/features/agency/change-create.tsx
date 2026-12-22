"use client";
import { useId, useMemo, useState } from "react";
import { recordingSource } from "@openams/contracts";
import type { OpportunityProps } from "./opportunities";
import { useAccountCommand } from "./account-command";
import {
  dateLabel,
  money,
  type AmsMember,
  type AmsRecord,
  type Book,
} from "./model";
import {
  addCommand,
  directoryRate,
  type Entry,
} from "./carrier-change-model";
import { parseRate } from "./carrier-model";
import { Picker } from "./picker";

/**
 * Adds a new policy from a file row to an account the reviewer chooses, as
 * a person would add an issued policy by hand. The file names no insured, so nothing
 * here picks one.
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
  const [problem, setProblem] = useState("");
  const { run, retry, busy, error, uncertain } = useAccountCommand(saved);
  const accounts = useMemo(
    () =>
      ((book.accounts || []) as AmsRecord<"accounts">[])
        .filter((a) => !a.archivedAt && !a.data.consolidation)
        .map((a) => ({ id: a.id, label: a.data.name }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [book.accounts],
  );
  async function add(note: string) {
    const commissionBps = parseRate(rate);
    if (Number.isNaN(commissionBps)) {
      setProblem("Enter the commission rate as a percent from 0 to 100.");
      return;
    }
    setProblem("");
    const added = await run(() =>
      addCommand(fact, account, crypto.randomUUID(), note, {
        commissionBps: commissionBps ?? 0,
        producerId: producerId || null,
      }),
    );
    // The check links this row to the policy that was just added.
    if (added) recheck();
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
        void add(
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
      <fieldset disabled={busy || uncertain || locked}>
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
            defaultValue={recordingSource(
              entry.batch.data.name,
              entry.row,
              entry.index,
            )}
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
      {(problem || error) && <p role="alert">{problem || error}</p>}
      {busy && <p role="status">Saving the policy…</p>}
      <div className="dr-actions">
        {uncertain ? (
          <button
            type="button"
            className="agency-button primary"
            disabled={busy}
            onClick={() =>
              void retry().then((added) => {
                if (added) recheck();
              })
            }
          >
            Retry same save
          </button>
        ) : (
          <>
            <button className="agency-button primary" disabled={busy || locked}>
              Add policy
            </button>
            <button
              type="button"
              className="agency-button"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setProblem("");
              }}
            >
              Not now
            </button>
          </>
        )}
      </div>
    </form>
  );
}
