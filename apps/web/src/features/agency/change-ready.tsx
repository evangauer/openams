"use client";
import { useMemo, useState } from "react";
import { AlertTriangle, ChevronDown } from "lucide-react";
import type { OpportunityProps } from "./opportunities";
import { dateLabel, money, today } from "./model";
import {
  changePath,
  kindNames,
  readyGroups,
  recordingRequests,
  type Entry,
  type Ready,
} from "./carrier-change-model";
import { increaseThreshold } from "./premium-comparison";
import { recordProblem, recordRows, type Outcome } from "./record-rows";
import { premiumChange } from "./renewal-model";
import { useRowWindow } from "./row-window";

type Props = Pick<OpportunityProps, "book" | "session" | "saved" | "navigate">;
type Group = ReturnType<typeof readyGroups>[number];
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + "s"}`;
/** Short lists show every row. A long one shows only what stands out until opened. */
const SHORT = 8;

/** What saving this change does, in the words of its type. */
function effect({ entry, plan }: Ready) {
  const { fact } = entry.row;
  const on = dateLabel(fact.effectiveDate);
  switch (fact.kind) {
    case "renewal":
      return `New term ${on} to ${dateLabel(fact.expirationDate!)}`;
    case "new_business":
      return `Draft becomes issued, starting ${on}`;
    case "cancellation":
      return `Cancelled from ${on}`;
    case "reinstatement":
      return `Active again from ${on}`;
    case "endorsement":
      return plan.scheduled ? `Scheduled for ${on}` : `Effective ${on}`;
  }
}

function ReadyGroup({
  group,
  chosen,
  choose,
  locked,
  open: openRow,
}: {
  group: Group;
  chosen: (row: Ready) => boolean;
  choose: (rows: Ready[], on: boolean) => void;
  locked: boolean;
  open: (entry: Entry) => void;
}) {
  const { kind, rows } = group;
  const steep = rows.filter((row) => row.steep);
  const [whole, setWhole] = useState(rows.length <= SHORT);
  const { shown, more } = useRowWindow(whole ? rows : steep, "ready");
  const count = rows.filter(chosen).length;
  const change = rows.reduce((sum, { plan }) => sum + plan.to - plan.from, 0);
  const priced = kind === "renewal" || kind === "endorsement";
  return (
    <section className="cc-ready" aria-label={kindNames[kind]}>
      <div className="dr-between">
        <label className="dr-check">
          <input
            type="checkbox"
            disabled={locked}
            checked={count === rows.length}
            ref={(box) => {
              if (box) box.indeterminate = count > 0 && count < rows.length;
            }}
            onChange={(e) => choose(rows, e.target.checked)}
          />
          <span>
            <strong>
              {kindNames[kind]} · {count} of {rows.length}
            </strong>
            <small>
              {priced &&
                `${change < 0 ? "−" : "+"}${money(Math.abs(change))} in premium altogether`}
              {!!steep.length &&
                ` · ${plural(steep.length, "large increase")} to look at first`}
              {kind === "cancellation" &&
                "Coverage ends. Check each notice before you tick it."}
              {kind === "reinstatement" && "Coverage is in force again."}
              {kind === "new_business" &&
                "The draft on file agrees with the carrier."}
            </small>
          </span>
        </label>
        {rows.length > SHORT && (
          <button
            type="button"
            className="dr-link"
            aria-expanded={whole}
            onClick={() => setWhole(!whole)}
          >
            {whole ? "Show less" : `Show all ${rows.length}`}
            <ChevronDown size={14} />
          </button>
        )}
      </div>
      {!!shown.length && (
        <ul>
          {shown.map((row) => {
            const { entry, plan } = row;
            return (
              <li key={entry.key} data-steep={row.steep}>
                <label className="dr-check">
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={chosen(row)}
                    onChange={(e) => choose([row], e.target.checked)}
                  />
                  <span>
                    <strong>
                      <bdi>{plan.term.data.number}</bdi>
                    </strong>
                    <small>
                      {entry.account?.data.name || entry.row.fact.carrier}
                    </small>
                  </span>
                </label>
                <span>
                  {effect(row)}
                  <small>
                    <bdi>{entry.row.fact.reference}</bdi>
                  </small>
                </span>
                <span className="cc-change">
                  {plan.from === plan.to ? (
                    <>
                      {money(plan.to)}
                      <small>Term premium</small>
                    </>
                  ) : (
                    <>
                      {money(plan.from)} → {money(plan.to)}
                      <small>
                        {row.steep && <AlertTriangle size={13} aria-hidden />}{" "}
                        {premiumChange(plan.to, plan.from)}
                        {row.steep && " · Large increase"}
                      </small>
                    </>
                  )}
                </span>
                <button
                  type="button"
                  className="dr-link"
                  aria-label={`Details of ${entry.row.fact.reference} on ${plan.term.data.number}`}
                  onClick={() => openRow(entry)}
                >
                  Details
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {more}
    </section>
  );
}

/**
 * Changes from every checked file that agree with their policy and only wait to be
 * recorded. One person reviews them together. Each is still its own policy save.
 */
export function ReadyChanges({
  entries,
  locked,
  busy: report,
  book,
  session,
  saved,
  navigate,
}: Props & {
  entries: Entry[];
  locked: boolean;
  /** Keeps the rest of the page still while changes are being saved. */
  busy: (on: boolean) => void;
}) {
  const day = today(session.timeZone);
  const groups = useMemo(
    () => readyGroups(entries, day, increaseThreshold(book)),
    [entries, day, book],
  );
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [confirmed, confirm] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Outcome & { files: Map<number, string> }>();
  const chosen = ({ entry, plan }: Ready) =>
    choices[entry.key] ?? plan.kind !== "cancellation";
  const selected = groups.flatMap(({ rows }) => rows.filter(chosen));
  const off = locked || !!progress;

  async function record() {
    if (off || !selected.length || !confirmed) return;
    const requests = recordingRequests(selected.map(({ entry }) => entry));
    const total = selected.length;
    const done: Outcome = { recorded: [], failed: [] };
    const files = new Map<number, string>();
    setError("");
    setResult(undefined);
    report(true);
    try {
      for (const { batch, rows } of requests) {
        const before = done.recorded.length;
        setProgress(`Recording ${before + 1} of ${total}…`);
        const outcome = await recordRows(batch, rows, saved, (count) =>
          setProgress(`Recorded ${before + count} of ${total}…`),
        );
        done.recorded.push(...outcome.recorded);
        for (const item of outcome.failed) {
          files.set(done.failed.length, changePath(batch.data.sha256) + "/" + (item.index + 1));
          done.failed.push(item);
        }
      }
    } catch (e) {
      setError(recordProblem(e));
    } finally {
      confirm(false);
      setChoices({});
      setProgress("");
      report(false);
      if (done.recorded.length || done.failed.length)
        setResult({ ...done, files });
    }
  }
  const byKind = result && [
    ...result.recorded.reduce(
      (counts, { fact }) =>
        counts.set(fact.kind, (counts.get(fact.kind) ?? 0) + 1),
      new Map<keyof typeof kindNames, number>(),
    ),
  ];
  if (!groups.length && !result && !error && !progress) return null;
  const ready = groups.reduce((sum, { rows }) => sum + rows.length, 0);
  return (
    <section className="dr-panel" aria-label="Ready to record">
      {result && byKind && (
        <div className="cc-result" role="status">
          <strong>
            {result.recorded.length
              ? `${plural(result.recorded.length, "change")} recorded on ${result.recorded.length === 1 ? "its policy" : "their policies"}.`
              : "Nothing was recorded."}
          </strong>
          {!!byKind.length && (
            <p>
              {byKind
                .map(([kind, n]) => `${kindNames[kind]} ${n}`)
                .join(" · ")}
              . Nothing was sent to a carrier or a client.
            </p>
          )}
          {!!result.failed.length && (
            <>
              <p>
                {plural(result.failed.length, "change")} not recorded. Review{" "}
                {result.failed.length === 1 ? "it" : "each"} by itself:
              </p>
              <ul>
                {result.failed.slice(0, 20).map(({ row, message }, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      className="dr-link"
                      onClick={() => navigate(result.files.get(i)!)}
                    >
                      {row.fact.number} · {row.fact.reference}
                    </button>{" "}
                    {message}
                  </li>
                ))}
              </ul>
              {result.failed.length > 20 && (
                <p>And {result.failed.length - 20} more in the list below.</p>
              )}
            </>
          )}
        </div>
      )}
      {!!groups.length && (
        <>
          <div>
            <h2>
              Ready to record <small>{ready}</small>
            </h2>
            <p>
              These changes agree with their policy on the number, carrier and
              line, and are not on it yet. Look at what stands out, untick
              anything you want to check first, and record the rest together.
              Each is saved on its own policy with your name.
            </p>
          </div>
          {groups.map((group) => (
            <ReadyGroup
              key={group.kind}
              group={group}
              chosen={chosen}
              choose={(rows, on) =>
                setChoices((now) => ({
                  ...now,
                  ...Object.fromEntries(rows.map(({ entry }) => [entry.key, on])),
                }))
              }
              locked={off}
              open={(entry) =>
                navigate(
                  changePath(entry.batch.data.sha256) + "/" + (entry.index + 1),
                )
              }
            />
          ))}
          <form
            className="cc-confirm"
            onSubmit={(e) => {
              e.preventDefault();
              void record();
            }}
          >
            <label className="dr-check">
              <input
                type="checkbox"
                required
                disabled={off || !selected.length}
                checked={confirmed}
                onChange={(e) => confirm(e.target.checked)}
              />
              <span>
                I reviewed the {plural(selected.length, "ticked change")}{" "}
                against what the carrier sent.
              </span>
            </label>
            <button
              className="agency-button primary"
              disabled={off || !selected.length || !confirmed}
            >
              Record {plural(selected.length, "change")}
            </button>
          </form>
        </>
      )}
      {progress && <p role="status">{progress} Keep this page open.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
