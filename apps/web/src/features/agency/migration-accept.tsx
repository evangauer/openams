"use client";
import { useRef, useState } from "react";
import {
  AgencyRequestError,
  command,
  money,
  type AmsCommand,
  type AmsRecord,
} from "./model";
import {
  ACCEPT_SET,
  acceptableDrafts,
  acceptCommand,
  heldDrafts,
  type MigrationRow,
} from "./migration-model";

const unconfirmed = (e: unknown) =>
  !(e instanceof AgencyRequestError) || e.status >= 500 || e.status === 408;
const number = (n: number) => n.toLocaleString("en-US");
const terms = (n: number) => `${number(n)} ${n === 1 ? "term" : "terms"}`;

/**
 * Records issuance for the imported drafts that agree with their source rows,
 * in sets the server saves whole. The import stays the evidence on each term.
 * Nothing is sent to a carrier.
 */
export function MigrationAccept({
  source,
  rows,
  saved,
  working,
}: {
  source: string;
  rows: MigrationRow[];
  saved: (records: AmsRecord[]) => void;
  working?: (busy: boolean) => void;
}) {
  const drafts = acceptableDrafts(rows);
  const held = heldDrafts(rows);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const [progress, report] = useState<{ done: number; total: number }>();
  // The sets are fixed when the manager confirms. Keep an unconfirmed command
  // whole so a retry replays it instead of saving a second time.
  const queue = useRef<{
    sets: AmsRecord<"policies">[][];
    note: string;
    done: number;
    pending: AmsCommand | null;
  }>(null);

  async function run(note?: string) {
    if (busy) return;
    if (!queue.current) {
      const sets = [];
      for (let at = 0; at < drafts.length; at += ACCEPT_SET)
        sets.push(drafts.slice(at, at + ACCEPT_SET));
      queue.current = { sets, note: note ?? "", done: 0, pending: null };
    }
    const state = queue.current;
    const total = state.sets.reduce((n, set) => n + set.length, 0);
    setBusy(true);
    working?.(true);
    setError("");
    setRetry(false);
    try {
      while (state.sets.length) {
        const [set] = state.sets;
        state.pending ||= acceptCommand(set, state.note, crypto.randomUUID());
        const result = await command(state.pending);
        state.pending = null;
        state.sets.shift();
        state.done += set.length;
        report({ done: state.done, total });
        saved(result.records);
      }
      queue.current = null;
      setOpen(false);
    } catch (e) {
      if (unconfirmed(e)) {
        setRetry(true);
        setError(
          `The save could not be confirmed after ${number(state.done)} of ${number(total)}. Retry to check the same save safely.`,
        );
      } else {
        // The set was refused whole. Start again from the current comparison.
        queue.current = null;
        setError(
          `Stopped after ${number(state.done)} of ${number(total)}. Earlier sets are saved. ` +
            (e instanceof Error ? e.message : "Refresh and try again."),
        );
      }
      report({ done: state.done, total });
    } finally {
      setBusy(false);
      working?.(false);
    }
  }

  if (!drafts.length && !held && !progress) return null;
  const premium = drafts.reduce((sum, p) => sum + p.data.premiumCents, 0);
  return (
    <section className="rr-box migration-accept" aria-label="Accept draft terms">
      <div className="rr-tools">
        <h2>Accept imported terms</h2>
        {progress && (
          <strong role="status">
            {busy ? "Accepting · " : "Accepted "}
            {number(progress.done)} of {number(progress.total)}
          </strong>
        )}
      </div>
      {drafts.length > 0 && (
        <p>
          <strong>{terms(drafts.length)}</strong> from {source} are still drafts
          and agree with their source rows · {money(premium)} base premium.
          Accepting records them as issued without opening each one.
        </p>
      )}
      {!drafts.length && !busy && (
        <p>
          {progress?.done
            ? "No more draft terms agree with their source rows."
            : "No draft terms agree with their source rows yet."}
        </p>
      )}
      {held > 0 && (
        <p>
          {terms(held)} cannot be accepted together because{" "}
          {held === 1 ? "it differs" : "they differ"} from the source, sit
          outside these files or have an owner question. Choose{" "}
          <strong>Draft terms</strong> below and open each one.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {!open && drafts.length > 0 && !retry && (
        <div>
          <button
            type="button"
            className="agency-button primary"
            disabled={busy}
            onClick={() => setOpen(true)}
          >
            Review and accept {terms(drafts.length)}
          </button>
        </div>
      )}
      {(open || retry) && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              String(new FormData(e.currentTarget).get("note") || "").trim(),
            );
          }}
        >
          <ul>
            <li>
              Each term keeps its import reference as the evidence of issuance.
              Accept only terms the previous system showed as issued.
            </li>
            <li>
              Expected commission is created for each direct-bill term with a
              commission rate, dated at the term&apos;s start, as it is when a
              term is issued by hand.
            </li>
            <li>
              Terms are saved in sets of {ACCEPT_SET}. A set is saved whole or
              not at all. Nothing is sent to a carrier or a client.
            </li>
          </ul>
          <fieldset disabled={busy || retry}>
            <label className="agency-field">
              <span>Note for each policy&apos;s history</span>
              <textarea
                name="note"
                rows={2}
                required
                maxLength={500}
                placeholder="How you confirmed these terms were in force in the previous system"
              />
            </label>
            <label className="dr-check">
              <input type="checkbox" required />I compared the source counts
              and premium above with the previous system&apos;s own totals.
            </label>
          </fieldset>
          <div className="dr-actions">
            {retry ? (
              <button
                type="button"
                className="agency-button primary"
                disabled={busy}
                onClick={() => void run()}
              >
                Retry same save
              </button>
            ) : (
              <button className="agency-button primary" disabled={busy}>
                {busy ? "Accepting…" : `Accept ${terms(drafts.length)}`}
              </button>
            )}
            {!busy && !retry && (
              <button
                type="button"
                className="agency-button"
                onClick={() => setOpen(false)}
              >
                Not now
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
