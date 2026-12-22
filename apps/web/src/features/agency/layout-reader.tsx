"use client";
import { useEffect, useRef, useState } from "react";
import { al3Layout, type Al3Layout, type Al3Reading } from "@openams/contracts";
import {
  amount,
  arrivalSummary,
  changePath,
  readingFiles,
  readingLabel,
  type Arrival,
} from "./carrier-change-model";
import { dateLabel, money, request } from "./model";
import { useRowWindow } from "./row-window";

type Saved = {
  layout: Al3Layout;
  savedAt: string;
  savedBy: string;
  onArrival?: boolean;
} | null;
type Reading = {
  name: string;
  layout: { name: string; savedAt: string };
  /** Set when this file was read as it arrived. */
  arrival?: Arrival | null;
  rows: Al3Reading[];
};
const failed = (e: unknown) =>
  e instanceof Error ? e.message : "Refresh and try again.";

/**
 * Reads a stored download with the agency's own layout and saves what read
 * cleanly as a change file for review. Reading alone saves and changes nothing.
 */
export function LayoutReader({
  hash,
  navigate,
}: {
  hash: string;
  navigate: (path: string) => void;
}) {
  const [saved, setSaved] = useState<Saved>();
  const [reading, setReading] = useState<Reading>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    setReading(undefined);
    (async () => {
      const current = await request<{ saved: Saved }>("carrier-files/layout", {
        signal,
      });
      if (signal.aborted) return;
      setSaved(current.saved);
      if (!current.saved) return;
      const next = await request<Reading>(`carrier-files/${hash}/read`, {
        signal,
      });
      if (!signal.aborted) setReading(next);
    })().catch((e) => {
      if (!signal.aborted) setError(failed(e));
    });
    return () => abort.abort();
  }, [hash, attempt]);

  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(failed(e));
    } finally {
      setBusy(false);
    }
  }
  const load = (file: File) =>
    act(async () => {
      if (file.size > 60_000) throw new Error("Use a layout under 60 KB.");
      let value: unknown;
      try {
        value = JSON.parse(await file.text());
      } catch {
        throw new Error("The layout is not valid JSON.");
      }
      const parsed = al3Layout.safeParse(value);
      if (!parsed.success) {
        const [issue] = parsed.error.issues;
        throw new Error(
          `Check ${issue.path.join(" → ") || "the layout"}: ${issue.message}`,
        );
      }
      await request("carrier-files/layout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      retry((n) => n + 1);
    });
  const remove = () =>
    act(async () => {
      await request("carrier-files/layout/remove", { method: "POST" });
      setSaved(null);
      setReading(undefined);
    });
  const arrive = (on: boolean) =>
    act(async () => {
      const next = await request<{ saved: Saved }>(
        "carrier-files/layout/arrival",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ on }),
        },
      );
      setSaved(next.saved);
    });
  // Changes saved on arrival with the layout that is still loaded.
  const arrival =
    saved && reading?.arrival?.files.length && reading.arrival.at > saved.savedAt
      ? reading.arrival
      : null;
  const files = reading ? readingFiles(hash, reading.rows) : [];
  const total = files.reduce((sum, file) => sum + file.changes, 0);
  const missed = reading?.rows.filter((row) => !row.fact) ?? [];
  const [onlyMissed, showMissed] = useState(false);
  const { shown, more } = useRowWindow(
    onlyMissed && missed.length ? missed : (reading?.rows ?? []),
  );
  const save = () =>
    act(async () => {
      let first = "";
      for (const file of files) {
        const result = await request<{ sha256: string }>("carrier-files", {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            "x-file-name": file.name,
          },
          body: new Blob([file.csv], { type: "application/octet-stream" }),
        });
        first ||= result.sha256;
      }
      navigate(files.length === 1 ? changePath(first) : changePath());
    });

  return (
    <div className="cc-reader">
      <h2>Read changes from this file</h2>
      <input
        ref={picker}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const [file] = e.target.files || [];
          e.target.value = "";
          if (file) void load(file);
        }}
      />
      {saved === undefined && !error && <p role="status">Checking…</p>}
      {saved === null && (
        <>
          <p>
            OpenAMS reads the type, dates and amounts of each transaction only
            with your agency&apos;s own download layout: a small file that says
            where each value sits. OpenAMS does not include one. Load a layout
            you are licensed to use, or enter each change below.
          </p>
          <div>
            <button
              type="button"
              className="agency-button"
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              Load layout
            </button>
          </div>
        </>
      )}
      {saved && (
        <div className="dr-between">
          <span>
            Layout · <bdi>{saved.layout.name}</bdi>
            <small>Loaded {dateLabel(saved.savedAt)}</small>
          </span>
          <div className="dr-actions">
            <button
              type="button"
              className="dr-link"
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              Replace layout
            </button>
            <button
              type="button"
              className="dr-link"
              disabled={busy}
              onClick={() => void remove()}
            >
              Remove layout
            </button>
          </div>
        </div>
      )}
      {saved && (
        <label className="dr-check">
          <input
            type="checkbox"
            checked={!!saved.onArrival}
            disabled={busy}
            onChange={(e) => void arrive(e.target.checked)}
          />
          <span>
            Read and check each download when it arrives
            <small>
              New AL3, DAT and numbered files are read with this layout and
              checked against the policies. Differences go to their owners
              under Download exceptions. A manager reviews and records the
              changes, unless your agency turned on Automatic recording for
              their type on the Policy changes page. Nothing is acknowledged to
              the sender.
            </small>
          </span>
        </label>
      )}
      {saved && !reading && !error && (
        <p role="status">Reading the original…</p>
      )}
      {reading && (
        <>
          <p>
            {total} of {reading.rows.length}{" "}
            {reading.rows.length === 1 ? "transaction" : "transactions"} read
            completely. Check them against the original before saving. Saving
            adds a change file to the inbox for review. It changes no policy.
          </p>
          {!!missed.length && missed.length < reading.rows.length && (
            <label className="dr-check">
              <input
                type="checkbox"
                checked={onlyMissed}
                onChange={(e) => showMissed(e.target.checked)}
              />
              Show only the {missed.length} not read
            </label>
          )}
          {shown.map((row) => (
            <div
              className="cc-preview"
              key={row.message + "/" + row.transaction}
            >
              <strong>
                {row.number || "—"}
                <small>
                  M{row.message} · T{row.transaction}
                  {row.type && " · " + row.type}
                </small>
              </strong>
              {row.fact ? (
                <>
                  <span>
                    {readingLabel(row.fact)}
                    <small>{row.fact.reference}</small>
                  </span>
                  <span>
                    {row.fact.carrier}
                    <small>{row.fact.line}</small>
                  </span>
                  <span>
                    {dateLabel(row.fact.effectiveDate)}
                    <small>
                      {amount(row.fact) !== null
                        ? money(amount(row.fact)!)
                        : "No amount"}
                    </small>
                  </span>
                </>
              ) : (
                <span className="cc-unread">
                  Not read
                  <small>{row.problems.join(" ")}</small>
                </span>
              )}
            </div>
          ))}
          {more}
          {arrival && (
            <div>
              <p>{arrivalSummary(arrival)}.</p>
              <button
                type="button"
                className="agency-button primary"
                disabled={busy}
                onClick={() =>
                  navigate(
                    arrival.files.length === 1
                      ? changePath(arrival.files[0])
                      : changePath(),
                  )
                }
              >
                {arrival.files.length === 1
                  ? "Review the changes"
                  : "Open Policy changes"}
              </button>
            </div>
          )}
          {total > 0 && !arrival && (
            <div>
              <button
                type="button"
                className="agency-button primary"
                disabled={busy}
                onClick={() => void save()}
              >
                {busy
                  ? "Saving…"
                  : `Save ${total} ${total === 1 ? "change" : "changes"} for review`}
              </button>
              {files.length > 1 && (
                <small>
                  Saved as {files.length} change files of up to 50 rows.
                </small>
              )}
            </div>
          )}
        </>
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          {saved === undefined && (
            <button
              type="button"
              className="dr-link"
              onClick={() => {
                setError("");
                retry((n) => n + 1);
              }}
            >
              Retry
            </button>
          )}
        </p>
      )}
    </div>
  );
}
