"use client";

import { useState, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import {
  previewInput,
  type Al3Check,
  type Al3Preview as Preview,
} from "@openams/contracts/al3-preview";
import type { AmsRecord } from "./model";
import {
  compareOnDevice,
  expectedHeader,
  termHeader,
  type LocalResult,
} from "./local-al3";

export function LocalComparison({
  policies,
  save,
  back,
}: {
  policies?: AmsRecord[];
  save: (blob: Blob, name: string) => void;
  back: () => void;
}) {
  const [csv, setCsv] = useState(!policies?.length);
  const [result, setResult] = useState<LocalResult>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const checksum = useRef<HTMLInputElement>(null);
  const delivery = useRef<HTMLInputElement>(null);
  const terms = useRef<HTMLInputElement>(null);
  const expected = useRef<HTMLInputElement>(null);

  async function read() {
    setProblem("");
    const file = delivery.current?.files?.[0];
    const termFile = terms.current?.files?.[0];
    if (!file || (csv ? !termFile : !policies)) {
      setProblem("Choose a download and a policy source.");
      return;
    }
    setBusy(true);
    try {
      const source = csv
        ? { terms: termFile!, expected: expected.current?.files?.[0] }
        : { policies: policies! };
      const digest = checksum.current?.value.trim();
      const next = await compareOnDevice(file, source, digest);
      setResult(
        digest
          ? { ...next, source: next.source + " · Checksum verified" }
          : next,
      );
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : "Could not compare the selected files.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Local AL3 comparison">
      <div className="carrier-row">
        <button className="agency-button quiet" disabled={busy} onClick={back}>
          <ArrowLeft size={14} />
          Back to inbox
        </button>
        {result && (
          <button
            className="agency-button"
            onClick={() => setResult(undefined)}
          >
            Clear comparison
          </button>
        )}
      </div>
      {result ? (
        <>
          <p className="carrier-local-source">
            On this device · {result.source}
          </p>
          {result.outcomes ? (
            <ExpectedResults rows={result.rows} outcomes={result.outcomes} />
          ) : (
            <Comparison
              preview={result}
              busy={busy}
              run={async (action) => {
                setBusy(true);
                try {
                  await action();
                } finally {
                  setBusy(false);
                }
              }}
              checkTerms={async (checks) => result.compare(checks)}
            />
          )}
        </>
      ) : (
        <form
          className="carrier-local"
          autoComplete="off"
          onChange={() => setProblem("")}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void read();
          }}
        >
          <label className="agency-field">
            <span>Completed download</span>
            <input required type="file" ref={delivery} disabled={busy} />
            <small>AL3, DAT or a numbered file up to 20 MB</small>
          </label>
          <label className="agency-field">
            <span>Compare against</span>
            <select
              value={csv ? "csv" : "book"}
              disabled={busy}
              onChange={(event) => setCsv(event.target.value === "csv")}
            >
              <option value="book" disabled={!policies?.length}>
                Loaded OpenAMS policies ({policies?.length ?? 0})
              </option>
              <option value="csv">Policy terms CSV</option>
            </select>
          </label>
          {csv ? (
            <>
              <label className="agency-field">
                <span>Policy terms CSV</span>
                <input
                  type="file"
                  required
                  accept=".csv"
                  ref={terms}
                  disabled={busy}
                />
                <small>
                  Include all matching terms and renewals, even if a number
                  changed.
                </small>
              </label>
              <label className="agency-field">
                <span>Expected transactions CSV (optional)</span>
                <input
                  type="file"
                  accept=".csv"
                  ref={expected}
                  disabled={busy}
                />
                <small>
                  Supply an independent list for a batch check, or enter types
                  and dates by hand.
                </small>
              </label>
              <div className="carrier-row">
                <button
                  className="agency-button"
                  type="button"
                  onClick={() =>
                    save(
                      new Blob([termHeader + "\n"], { type: "text/csv" }),
                      "terms.csv",
                    )
                  }
                >
                  Terms template
                </button>
                <button
                  className="agency-button"
                  type="button"
                  onClick={() =>
                    save(
                      new Blob([expectedHeader + "\n"], { type: "text/csv" }),
                      "expected.csv",
                    )
                  }
                >
                  Expected transactions template
                </button>
              </div>
              <small>
                UTF-8, up to 200 KB each. Use the template columns and
                YYYY-MM-DD dates. For each transaction, enter the expected term
                reference or REVIEW.
              </small>
            </>
          ) : (
            <small>
              Uses policy terms from the last workspace load. Reload the
              workspace first if records may have changed.
            </small>
          )}
          <details>
            <summary>Verify source checksum (optional)</summary>
            <label className="agency-field">
              <span>SHA-256 from the completed export</span>
              <input
                ref={checksum}
                disabled={busy}
                type="text"
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
              />
            </label>
          </details>
          {problem && <p role="alert">{problem}</p>}
          <button
            className="agency-button primary"
            disabled={busy}
            type="submit"
          >
            {busy ? "Reading…" : "Compare on this device"}
          </button>
        </form>
      )}
    </section>
  );
}

function ExpectedResults({
  rows,
  outcomes,
}: {
  rows: Preview["rows"];
  outcomes: NonNullable<LocalResult["outcomes"]>;
}) {
  const [filter, setFilter] = useState("all");
  const differences = outcomes.filter((item) => !item.agrees).length;
  const held = outcomes.filter(
    (item) => item.actual === "REVIEW" || !item.agrees,
  ).length;
  return (
    <section className="carrier-preview" aria-label="Batch comparison">
      <strong role="status">
        {rows.length} {rows.length === 1 ? "transaction" : "transactions"} ·{" "}
        {differences} {differences === 1 ? "difference" : "differences"} ·{" "}
        {held} for review
      </strong>
      <p>
        Types and dates come from your expected list. Verify the original before
        acting. No policy changes were made.
      </p>
      <div
        className="carrier-row"
        role="group"
        aria-label="Filter transactions"
      >
        {[
          { value: "all", label: "All", count: rows.length },
          { value: "review", label: "For review", count: held },
          { value: "different", label: "Differences", count: differences },
        ].map(({ value, label, count }) => (
          <button
            key={value}
            type="button"
            className={
              filter === value ? "agency-button primary" : "agency-button"
            }
            aria-pressed={filter === value}
            disabled={!count}
            onClick={() => setFilter(value)}
          >
            {label} ({count})
          </button>
        ))}
      </div>
      <ol>
        {rows.map((row, i) => {
          const { check, agrees, expected, actual } = outcomes[i];
          if (
            agrees &&
            (filter === "different" ||
              (filter === "review" && actual !== "REVIEW"))
          )
            return null;
          return (
            <li key={row.message + "-" + row.transaction}>
              <small>
                Message {row.message} · Transaction {row.transaction}
              </small>
              <strong>
                {row.number} · {check.kind} ·{" "}
                <time dateTime={check.effectiveDate}>
                  {check.effectiveDate}
                </time>
              </strong>
              <div className={!agrees ? "carrier-discrepancy" : ""}>
                {!agrees
                  ? "Expected " +
                    (expected === "REVIEW" ? "manual review" : expected) +
                    " · Found " +
                    (actual === "REVIEW" ? "no unique term" : actual)
                  : actual === "REVIEW"
                    ? "Manual review as expected"
                    : "Possible match · " + actual}
              </div>
              {row.candidate ? (
                <small>
                  {row.candidate.carrier} · {row.candidate.effectiveDate} to{" "}
                  {row.candidate.expirationDate} · {row.candidate.status}
                </small>
              ) : (
                <small>{row.issue}</small>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

type Entry = { kind: string; effectiveDate: string };
type Row = Preview["rows"][number];

export function Comparison({
  preview,
  checkTerms,
  busy,
  run,
}: {
  preview: Preview;
  checkTerms: (checks: Al3Check[]) => Promise<Preview>;
  busy: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const [entries, setEntries] = useState<Record<number, Entry>>({});
  const [results, setResults] = useState<Record<number, Row>>({});
  const [problem, setProblem] = useState("");
  const indexes = Object.keys(entries).map(Number);
  const any = preview.rows.some((row) => row.canCompare);

  function change(index: number, entry: Entry) {
    setProblem("");
    const next = { ...entries };
    if (entry.kind) next[index] = entry;
    else delete next[index];
    setEntries(next);
    const remaining = { ...results };
    delete remaining[index];
    setResults(remaining);
  }

  async function compare() {
    setProblem("");
    setResults({});
    const checks = indexes.map((index) => {
      const { message, transaction } = preview.rows[index];
      return { message, transaction, ...entries[index] };
    });
    try {
      const parsed = previewInput.safeParse({ checks });
      if (!parsed.success)
        throw new Error(
          "Enter a valid type and calendar date for each selected transaction.",
        );
      const response = await checkTerms(parsed.data.checks);
      setResults(
        Object.fromEntries(
          indexes.map((index) => [index, response.rows[index]]),
        ),
      );
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : "Could not check terms. Try again.",
      );
    }
  }

  const checked = Object.values(results);
  const matches = checked.filter((row) => row.candidate).length;
  return (
    <section className="carrier-preview" aria-label="AL3 comparison">
      <strong>
        {preview.rows.length}{" "}
        {preview.rows.length === 1 ? "transaction" : "transactions"}
      </strong>
      <p>
        Verify each policy number and carrier against the original.
        {any &&
          " Enter the type and date from the original to check terms. Entries clear when you close or refresh the comparison."}{" "}
        No policy changes will be applied.
      </p>
      <form
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (indexes.length && !busy) void run(compare);
        }}
      >
        <ol>
          {preview.rows.map((row, index) => {
            const entry = entries[index] ?? { kind: "", effectiveDate: "" };
            const result = results[index];
            const display = result ?? (entry.kind ? null : row);
            const label =
              "Message " + row.message + " · Transaction " + row.transaction;
            return (
              <li key={label}>
                <small>{label}</small>
                <strong>{row.number ?? "Manual review"}</strong>
                {row.lost && row.lost !== display?.issue && (
                  <small className="carrier-discrepancy">{row.lost}</small>
                )}
                {row.canCompare && (
                  <div
                    className="carrier-term-fields"
                    role="group"
                    aria-label={label}
                  >
                    <label className="agency-field">
                      <span>Transaction type</span>
                      <select
                        disabled={busy}
                        value={entry.kind}
                        onChange={(e) =>
                          change(index, { ...entry, kind: e.target.value })
                        }
                      >
                        <option value="">Number only</option>
                        <option value="renewal">Renewal</option>
                        <option value="endorsement">Endorsement</option>
                        <option value="cancellation">Cancellation</option>
                      </select>
                    </label>
                    {entry.kind && (
                      <label className="agency-field">
                        <span>
                          {entry.kind === "renewal"
                            ? "New term start"
                            : "Transaction effective date"}
                        </span>
                        <input
                          type="date"
                          required
                          disabled={busy}
                          value={entry.effectiveDate}
                          onChange={(e) =>
                            change(index, {
                              ...entry,
                              effectiveDate: e.target.value,
                            })
                          }
                        />
                      </label>
                    )}
                  </div>
                )}
                {display?.candidate ? (
                  <div>
                    <small>
                      {!result
                        ? "Number match only"
                        : entry.kind === "renewal"
                          ? "Possible prior term"
                          : "Possible term"}
                    </small>
                    {display.candidate.carrier} · {display.candidate.status}
                    <small>
                      {display.candidate.effectiveDate} to{" "}
                      {display.candidate.expirationDate}
                    </small>
                  </div>
                ) : (
                  <div>{display?.issue ?? "Pending term check"}</div>
                )}
              </li>
            );
          })}
        </ol>
        {any && (
          <div className="carrier-row">
            <button
              className="agency-button primary"
              type="submit"
              disabled={busy || !indexes.length}
            >
              Check terms
            </button>
            <span role="status">
              {checked.length > 0 && (
                <>
                  {checked.length} of {preview.rows.length} checked · {matches}{" "}
                  possible {matches === 1 ? "match" : "matches"}
                </>
              )}
            </span>
          </div>
        )}
        {problem && <p role="alert">{problem}</p>}
      </form>
    </section>
  );
}
