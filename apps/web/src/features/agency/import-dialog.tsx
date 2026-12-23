"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, Upload } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  importKindFromValue,
  importTemplates,
  OFFLINE_IMPORT_MAX_BYTES,
  type ImportKind,
} from "./import-csv";
import {
  checkImport,
  importTotals,
  runImport,
  type ImportCheck,
  type ImportOutcome,
} from "./import-load";
import {
  IGNORE_COLUMN,
  checkImportMapping,
  describeMapping,
  importKindLabels,
  isTemplateHeaders,
  readImportTable,
  reconcileImportPlan,
  suggestImportMapping,
  type ImportMapping,
  type ImportTable,
} from "./import-mapping";
import {
  ImportColumnMapping,
  ImportProblems,
  ImportReading,
  ImportReconciliationSummary,
} from "./import-mapping-view";
import {
  describeDate,
  describeRate,
  problemCsv,
  readImportRows,
  slashedDates,
  smallRates,
  type ImportDateOrder,
  type ImportFileRow,
} from "./import-rows";
import {
  request,
  money,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import { WholeHistory } from "./history";
import dynamic from "next/dynamic";

const MigrationResults = dynamic(() =>
  import("./migration-report").then((m) => m.MigrationResults),
);
interface Loaded {
  file: File;
  table: ImportTable;
  /** Not UTF-8, so read as the Windows text older systems write. */
  windows: boolean;
}
interface Review {
  file: string;
  rows: ImportFileRow[];
  check: ImportCheck;
}
const rowsText = (count: number) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? "row" : "rows"}`;
function download(content: string, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function readFile(file: File): Promise<Loaded> {
  if (file.size > OFFLINE_IMPORT_MAX_BYTES)
    throw new Error("Use a file up to 50 MB.");
  const bytes = await file.arrayBuffer();
  let text: string;
  let windows = false;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
    windows = true;
  }
  if (text.includes("\0")) throw new Error("Use a readable CSV file.");
  return { file, table: readImportTable(text), windows };
}
export function ImportDialog({
  book,
  session,
  close,
  done,
  saved,
}: {
  book: Book | null;
  session: AgencySession;
  close: () => void;
  done: () => void;
  saved: (records: AmsRecord[]) => void;
}) {
  const [kind, setKind] = useState<ImportKind>("accounts");
  const [source, setSource] = useState("");
  // The chosen file, read in this browser only. Nothing leaves it before "Validate".
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [fileError, setFileError] = useState("");
  // Column choices per import type, so switching type and back keeps a person's work.
  const [mappings, setMappings] = useState<Partial<Record<ImportKind, ImportMapping>>>({});
  const [dateOrder, setDateOrder] = useState<ImportDateOrder | null>(null);
  const [rateStyle, setRateStyle] = useState<"fraction" | "percent">("fraction");
  const [review, setReview] = useState<Review | null>(null);
  const [leaveOut, setLeaveOut] = useState(false);
  // What happened to each row so far. A new map each time, so the page follows it.
  const [outcomes, setOutcomes] = useState<ReadonlyMap<number, ImportOutcome> | null>(null);
  const [busy, setBusy] = useState<"" | "Checking" | "Importing">("");
  const [accepting, setAccepting] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState("");
  const reviewed = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const stopping = useRef(false);
  const [halting, setHalting] = useState(false);
  const checking = useRef<AbortController | null>(null);
  // Bumped by every new file, so a late read of an earlier one is dropped.
  const reading = useRef(0);
  const check = review?.check ?? null;
  const totals = check && outcomes ? importTotals(check, outcomes) : null;
  useEffect(() => {
    if (busy) return;
    const target = error || outcomes ? feedback.current : review ? reviewed.current : null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [review, error, outcomes, busy]);
  useEffect(() => () => checking.current?.abort(), []);

  const table = loaded?.table ?? null;
  const mapping: ImportMapping = useMemo(
    () =>
      table ? (mappings[kind] ?? suggestImportMapping(kind, table.headers)) : [],
    [table, mappings, kind],
  );
  const templateFile = table ? isTemplateHeaders(kind, table.headers) : false;
  const columns = table && !templateFile ? checkImportMapping(kind, table, mapping) : null;
  const dates = useMemo(
    () => (table ? slashedDates(kind, table, mapping) : null),
    [table, mapping, kind],
  );
  const order = dateOrder ?? dates?.order ?? "month_first";
  const rate = useMemo(
    () => (table ? smallRates(kind, table, mapping) : null),
    [table, mapping, kind],
  );
  const fractions = rate !== null && rateStyle === "fraction";
  const reconciliation = useMemo(
    () => check && review && reconcileImportPlan(check.kind, review.rows, check),
    [check, review],
  );
  // Left-out rows show as missing from the agency. A repeated row is not a second record.
  const files = useMemo(() => {
    if (!review) return [];
    const rows = review.rows.filter((row) => row.values && !row.repeats);
    return [
      {
        kind: review.check.kind,
        name: review.file,
        rows: rows.map((row) => row.values!),
        lines: rows.map((row) => row.line),
      },
    ];
  }, [review]);

  function invalidate() {
    checking.current?.abort();
    setReview(null);
    setOutcomes(null);
    setLeaveOut(false);
    setError("");
  }
  async function chooseFile(next: File | null) {
    invalidate();
    const token = ++reading.current;
    setLoaded(null);
    setMappings({});
    setDateOrder(null);
    setRateStyle("fraction");
    setFileError("");
    if (!next) return;
    try {
      const read = await readFile(next);
      if (token === reading.current) setLoaded(read);
    } catch (e) {
      if (token !== reading.current) return;
      setFileError(e instanceof Error ? e.message : "This CSV could not be read.");
    }
  }
  function chooseColumn(index: number, choice: string | null) {
    if (!table) return;
    invalidate();
    const nextMapping = [...mapping];
    nextMapping[index] = choice;
    setMappings((current) => ({ ...current, [kind]: nextMapping }));
  }
  function ignoreUndecided() {
    if (!table) return;
    invalidate();
    const nextMapping = table.headers.map((_, index) => mapping[index] ?? IGNORE_COLUMN);
    setMappings((current) => ({ ...current, [kind]: nextMapping }));
  }
  const sender = (total: number, signal?: AbortSignal) => {
    setProgress({ done: 0, total });
    return {
      post: <T,>(path: string, body: unknown) =>
        request<T>(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        }),
      progress: (count: number) => setProgress({ done: count, total }),
      wait: (ms: number) =>
        new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, ms);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(signal.reason);
          });
        }),
    };
  };
  async function validate() {
    invalidate();
    const { signal } = (checking.current = new AbortController());
    setBusy("Checking");
    try {
      if (!source.trim() || !loaded)
        throw new Error("Name the source system and choose a CSV file.");
      const rows = readImportRows(kind, loaded.table, mapping, order, fractions);
      const next = await checkImport(
        kind,
        source.trim(),
        rows,
        sender(rows.length, signal),
      );
      if (!signal.aborted)
        setReview({ file: loaded.file.name, rows, check: next });
    } catch (e) {
      if (!signal.aborted)
        setError(e instanceof Error ? e.message : "Validation failed.");
    } finally {
      setBusy("");
    }
  }
  async function apply() {
    if (!check || !canImport || busy) return;
    // Rows that were refused before are tried again. Saved ones are not.
    const answers = new Map(
      [...(outcomes ?? [])].filter(([, { status }]) => status !== "error"),
    );
    stopping.current = false;
    setHalting(false);
    setBusy("Importing");
    setError("");
    try {
      await runImport(
        check,
        answers,
        sender(check.ready + check.existing),
        () => stopping.current,
      );
    } catch (e) {
      const { created, total } = importTotals(check, answers);
      setError(
        `${e instanceof Error ? e.message : "The import could not be confirmed."} ${rowsText(created)} of ${total.toLocaleString("en-US")} saved so far. Continue to finish; saved rows are kept.`,
      );
    } finally {
      setOutcomes(answers);
      setBusy("");
      done();
    }
  }
  function stop() {
    stopping.current = true;
    setHalting(true);
    checking.current?.abort();
  }
  const problems = useMemo(
    () => [
      ...(check?.rows.filter((row) => row.status === "error") ?? []),
      ...[...(outcomes ?? [])].flatMap(([line, { status, message }]) =>
        status === "error" ? [{ line, message }] : [],
      ),
    ],
    [check, outcomes],
  );
  const canImport =
    !!check &&
    !!reconciliation?.balanced &&
    check.ready > 0 &&
    (!check.errors || leaveOut) &&
    !(totals?.complete && !totals.errors);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy && !accepting) close();
      }}
    >
      <DialogContent className="agency-dialog" guard={!totals?.complete}>
        <DialogHeader>
          <DialogTitle>Bring your book with you.</DialogTitle>
          <DialogDescription>
            Start with accounts and policy terms, then bring over contacts,
            exposures and activity. Use an OpenAMS template or match the columns
            of a CSV export. Source identities and historical attribution
            are preserved; imports never overwrite agency records.
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={!!busy || accepting} className="agency-form-grid">
          <label className="agency-field">
            <span>Import type</span>
            <select
              aria-label="Import type"
              value={kind}
              onChange={(e) => {
                const selected = importKindFromValue(e.target.value);
                if (!selected) return;
                invalidate();
                setKind(selected);
              }}
            >
              <option value="accounts">Accounts</option>
              <option value="policies">Policy terms</option>
              <option value="contacts">Contacts</option>
              <option value="exposures">Exposure schedules</option>
              <option value="notes">Notes and activity</option>
              <option value="tasks">Open tasks</option>
            </select>
          </label>
          <label className="agency-field">
            <span>Source system / migration name</span>
            <input
              value={source}
              maxLength={80}
              placeholder="e.g. Legacy AMS export"
              onChange={(e) => {
                setSource(e.target.value);
                invalidate();
              }}
            />
          </label>
          <label className="agency-field agency-span">
            <span>CSV file · the whole list, up to 50,000 rows</span>
            <input
              aria-label="Import CSV file"
              aria-invalid={fileError ? true : undefined}
              type="file"
              accept=".csv"
              onChange={(e) => void chooseFile(e.target.files?.[0] || null)}
            />
          </label>
          <button
            type="button"
            className="agency-button"
            onClick={() =>
              download(importTemplates[kind], "text/csv", `agency-${kind}-template.csv`)
            }
          >
            <ArrowDownToLine size={15} />
            Download {kind} template
          </button>
          {/* Fictional sample book (public/samples) so the import can be tried without real data. */}
          <a
            className="agency-button"
            href={`/samples/${kind}.csv`}
            download={`sample-book-${kind}.csv`}
          >
            <ArrowDownToLine size={15} />
            Fictional sample
          </a>
        </fieldset>
        {fileError && (
          <div className="agency-form-error" role="alert">
            {fileError}
          </div>
        )}
        {table && templateFile && !review && (
          <p className="import-map-template" role="status">
            Headers match the {importKindLabels[kind].toLowerCase()} template ·{" "}
            {rowsText(table.rows.length)} read locally. Nothing is sent until you
            validate.
          </p>
        )}
        {loaded?.windows && (
          <p className="import-map-template" role="status">
            This file is not in UTF-8, so it was read as Windows text. Check a few
            names with accents after the import.
          </p>
        )}
        {table && (columns || dates || rate) && (
          <fieldset disabled={!!busy || accepting} className="import-map-wrap">
            {columns && (
              <ImportColumnMapping
                kind={kind}
                table={table}
                mapping={mapping}
                check={columns}
                onChange={chooseColumn}
                onIgnoreUndecided={ignoreUndecided}
              />
            )}
            {dates && (
              <ImportReading
                label="Dates in this file"
                value={order}
                options={{ month_first: "Month/day/year", day_first: "Day/month/year" }}
                note={describeDate(dates.example, order)}
                onChange={(next) => {
                  invalidate();
                  setDateOrder(next);
                }}
              />
            )}
            {rate && (
              <ImportReading
                label="Commission rates in this file"
                value={rateStyle}
                options={{ fraction: "Fractions of 1", percent: "Percentages" }}
                note={describeRate(rate, fractions)}
                onChange={(next) => {
                  invalidate();
                  setRateStyle(next);
                }}
              />
            )}
          </fieldset>
        )}
        <div className="import-validate">
          <button
            type="button"
            className="agency-button primary"
            disabled={!!busy || accepting || !!fileError || (columns !== null && !columns.ready)}
            onClick={() => void validate()}
          >
            Validate without importing
          </button>
        </div>
        {busy && (
          <div className="import-progress">
            <progress
              aria-label={`${busy} rows`}
              max={progress.total || 1}
              value={progress.done}
            />
            <span>
              {busy} {progress.done.toLocaleString("en-US")} of{" "}
              {rowsText(progress.total)}
            </span>
            <button
              type="button"
              className="agency-button"
              disabled={busy === "Importing" && halting}
              onClick={stop}
            >
              {busy === "Importing" && halting ? "Stopping…" : "Stop"}
            </button>
          </div>
        )}
        {check && review && reconciliation && !busy && (
          <div ref={reviewed} tabIndex={-1} className="agency-import-review">
            <ImportReconciliationSummary
              kind={check.kind}
              reconciliation={reconciliation}
            />
            {problems.length > 0 && table && (
              <ImportProblems
                problems={problems}
                download={() =>
                  download(
                    `﻿${problemCsv(table, problems)}`,
                    "text/csv;charset=utf-8",
                    `${check.kind}-rows-to-fix.csv`,
                  )
                }
                leaveOut={check.ready > 0 && !outcomes ? leaveOut : null}
                others={check.ready}
                onLeaveOut={setLeaveOut}
              />
            )}
            {check.kind === "policies" && (
              <p className="import-draft-note">
                {totals
                  ? `Created ${totals.created.toLocaleString("en-US")} draft policy ${totals.created === 1 ? "term" : "terms"}.`
                  : `New terms start as drafts. Ready premium is ${money(check.premiumCents)}.`}{" "}
                Record carrier-confirmed issuance before treating a term as
                active. The terms that agree with this file can be accepted
                together once they are saved.
              </p>
            )}
            <p>
              {check.ready === 0
                ? check.errors
                  ? "Nothing new can be imported from this file yet. Correct the rows above and validate again."
                  : "Nothing new to import: every row is already present and will be preserved."
                : check.kind === "tasks"
                  ? "Tasks arrive open and unassigned. Review due dates and assign an active agency owner before relying on the work queue."
                  : "External IDs match records from this source and make interrupted imports safe to retry."}
            </p>
          </div>
        )}
        {error && (
          <div ref={feedback} tabIndex={-1} className="agency-form-error" role="alert">
            {error}
          </div>
        )}
        {totals && !busy && !error && (
          <div ref={feedback} tabIndex={-1} className="agency-form-note" role="status">
            {!totals.complete
              ? "Import stopped. Continue to finish; saved rows are kept."
              : totals.errors
                ? "Import finished, except for the rows listed above."
                : "Import complete."}{" "}
            {totals.created.toLocaleString("en-US")} created,{" "}
            {totals.existing.toLocaleString("en-US")} already present
            {totals.leftOut > 0 &&
              `, ${totals.leftOut.toLocaleString("en-US")} left out`}
            {!totals.complete &&
              `, ${(totals.total - totals.created - totals.existing - totals.errors).toLocaleString("en-US")} to go`}
            .
          </div>
        )}
        {check &&
          !busy &&
          (totals?.complete || (check.existing > 0 && !check.ready)) &&
          (book ? (
            <WholeHistory book={book} kinds={check.kind === "notes" ? ["notes"] : []}>
              {(full) => (
                <MigrationResults
                  book={full}
                  session={session}
                  source={check.source}
                  files={files}
                  saved={saved}
                  working={setAccepting}
                />
              )}
            </WholeHistory>
          ) : (
            <p className="import-map-template" role="status">
              Loading the saved records to compare…
            </p>
          ))}
        <footer className="agency-form-footer import-actions">
          <button
            className="agency-button"
            onClick={close}
            disabled={!!busy || accepting}
          >
            Close
          </button>
          {check && (
            <button
              className="agency-button"
              disabled={!!busy}
              onClick={() =>
                download(
                  JSON.stringify(
                    {
                      source: check.source,
                      kind: check.kind,
                      exportedAt: new Date().toISOString(),
                      mapping:
                        table && !templateFile
                          ? describeMapping(table, mapping)
                          : "template headers",
                      ...(dates && { dates: order }),
                      ...(rate && { commissionRates: rateStyle }),
                      reconciliation,
                      rows: check.rows.map((row) => ({
                        ...row,
                        ...(outcomes?.has(row.line) && {
                          result: outcomes.get(row.line),
                        }),
                      })),
                      result: totals,
                    },
                    null,
                    2,
                  ),
                  "application/json",
                  `agency-import-${check.kind}-${(check.parts[0]?.fingerprint ?? "not-ready").slice(0, 12)}.json`,
                )
              }
            >
              Download reconciliation
            </button>
          )}
          {canImport && check && (
            <button
              className="agency-button primary"
              onClick={() => void apply()}
              disabled={!!busy || accepting}
            >
              <Upload size={15} />
              {busy === "Importing"
                ? "Importing…"
                : totals
                  ? totals.complete
                    ? "Try the listed rows again"
                    : "Continue import"
                  : `Import ${check.ready.toLocaleString("en-US")} reviewed ${check.ready === 1 ? "record" : "records"}`}
            </button>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
