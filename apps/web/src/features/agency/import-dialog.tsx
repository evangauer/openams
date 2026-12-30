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
import { chooseAgain } from "./file-box";
import { importSources, sourceClients } from "./import-clients";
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
  clientNotes,
  describeDate,
  describeRate,
  problemCsv,
  readImportRows,
  slashedDates,
  smallRates,
  unsaid,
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
  book: Book;
  file: string;
  rows: ImportFileRow[];
  check: ImportCheck;
  notes: ReturnType<typeof clientNotes> | null;
}
const unanswered = { status: "", type: "" };
/** No system can have this name, because names are trimmed. */
const ELSEWHERE = " ";
/** The first few names, and how many more there are. */
const listed = (names: string[]) =>
  new Intl.ListFormat("en-US").format(
    names.length > 4
      ? [...names.slice(0, 3), `${(names.length - 3).toLocaleString("en-US")} more`]
      : names,
  );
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
  if (/\.(xlsx?|numbers|ods)$/i.test(file.name))
    throw new Error("Save this spreadsheet as a CSV file first, then choose that file.");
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
/** Clients to look at before they are imported. */
function ClientNotes({ unsure, doubles, mistakable, retained }: ReturnType<typeof clientNotes>) {
  return (
    <>
      {retained.length > 0 && (
        <details className="import-draft-note">
          <summary>Existing clients kept their original IDs. See which IDs to use in later files.</summary>
          <ul>
            {retained.map(({ line, name, identity, suppliedId }) => (
              <li key={line}>Row {line} · {name} — use “{identity}”. The new ID “{suppliedId}” was not saved.</li>
            ))}
          </ul>
        </details>
      )}
      {unsure.length > 0 && (
        <p className="import-draft-note">
          {listed(unsure)} {unsure.length === 1 ? "is" : "are"} counted as already
          present because of the name, but the phone or email is different. If
          it’s someone else, add them by hand before you import policies, or
          theirs go to the client you have.
        </p>
      )}
      {mistakable.length > 0 && (
        <p className="import-draft-note">
          There {mistakable.length === 1 ? "is also a client" : "are also clients"} called{" "}
          {listed(mistakable)}. If{" "}
          {mistakable.length === 1
            ? "this row is someone else, correct it and import it"
            : "these rows are someone else, correct them and import them"}{" "}
          before the policies, or theirs go to{" "}
          {mistakable.length === 1 ? "that client" : "those clients"}.
        </p>
      )}
      {doubles.length > 0 && (
        <p className="import-draft-note">
          You may already have {listed(doubles.map(({ name }) => name))}. Importing adds{" "}
          {doubles.length === 1 ? "another one" : "them again as separate clients"}. If
          {doubles.length === 1 ? " it’s" : " they’re"} the same, join the two
          afterwards under Details on the client’s page.
          {doubles.some(({ archived }) => archived) &&
            " Restore an archived one from Accounts first."}
        </p>
      )}
    </>
  );
}

export function ImportDialog({
  book: records,
  loading,
  refreshError,
  session,
  close,
  done,
  saved,
}: {
  book: Book | null;
  /** Whether newer records are on their way. */
  loading: boolean;
  refreshError?: string;
  session: AgencySession;
  close: () => void;
  done: () => void;
  saved: (records: AmsRecord[]) => void;
}) {
  const [kind, setKind] = useState<ImportKind>("accounts");
  // What a person said about where this file is from. When that is somewhere new, also the
  // systems there were by then: theirs is another one once its clients are in.
  const [typed, setTyped] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState<string[] | null>(null);
  // The chosen file, read in this browser only. Nothing leaves it before "Validate".
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [fileError, setFileError] = useState("");
  // Column choices per import type, so switching type and back keeps a person's work.
  const [mappings, setMappings] = useState<Partial<Record<ImportKind, ImportMapping>>>({});
  const [dateOrder, setDateOrder] = useState<ImportDateOrder | null>(null);
  const [rateStyle, setRateStyle] = useState<"fraction" | "percent">("fraction");
  // What a person says about clients their list says nothing about.
  const [answers, setAnswers] = useState(unanswered);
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
  // A plan resolves names against one book. Keep the receipt after our own import,
  // but never send an unconfirmed plan after the records it used have changed.
  const book = loading || refreshError ? null : records;
  const current = !!book && review?.book === book;
  const check = current || outcomes || busy === "Importing" ? review?.check ?? null : null;
  const totals = check && outcomes ? importTotals(check, outcomes) : null;
  useEffect(() => {
    if (busy) return;
    const target = error || outcomes ? feedback.current : review ? reviewed.current : null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [review, error, outcomes, busy]);
  useEffect(() => () => checking.current?.abort(), [book]);
  useEffect(() => {
    if (review && !check) {
      setReview(null);
      setLeaveOut(false);
      setError("Agency records changed. Validate this file again.");
    }
  }, [review, check]);

  // The systems the agency's clients came from. Two can both have a client 1001, and a file
  // doesn't show which one it is from, so a person says it for each. Only the first list, with
  // nothing to be mixed up with, is named after its file. A browser calls a second copy
  // "clients (1)".
  const sources = useMemo(() => importSources(records), [records]);
  const known = sources.find((name) => name.toLowerCase() === typed?.trim().toLowerCase());
  const taken = !!known && !!elsewhere?.includes(known);
  const naming = !sources.length || taken || (!!elsewhere && !known);
  const fileName = loaded?.file.name.replace(/( \(\d+\))?\.csv$/i, "").trim().slice(0, 80);
  const source =
    (naming ? (typed ?? (records && !elsewhere && fileName)) : known) || "";
  const table = loaded?.table ?? null;
  const mapping: ImportMapping = useMemo(
    () =>
      table
        ? (mappings[kind] ?? suggestImportMapping(kind, table.headers, table.rows))
        : [],
    [table, mappings, kind],
  );
  const templateFile = useMemo(
    () => !!table && isTemplateHeaders(kind, table.headers, table.rows),
    [kind, table],
  );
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
  const asks = useMemo(
    () => ({
      status: unsaid(kind, table, mapping, "status"),
      type: unsaid(kind, table, mapping, "type"),
    }),
    [table, mapping, kind],
  );
  function answer(field: keyof typeof answers, value: string) {
    invalidate();
    setAnswers((current) => ({ ...current, [field]: value }));
  }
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
    if (loaded) {
      setTyped(null);
      setElsewhere(null);
    }
    setLoaded(null);
    setMappings({});
    setDateOrder(null);
    setRateStyle("fraction");
    setAnswers(unanswered);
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
      if (!loaded) throw new Error("Choose a CSV file first.");
      if (!book)
        throw new Error("Your records are still loading. Try again in a moment.");
      if (!source.trim()) throw new Error("Say where this list is from.");
      if (taken)
        throw new Error(
          `You already have clients from “${known}”. If this list is from there too, choose it above. If not, give this system another name.`,
        );
      if (asks.status.rows && !answers.status)
        throw new Error("Say whether these are current clients or prospects.");
      if (asks.type.rows && !answers.type)
        throw new Error("Say whether these are people or businesses.");
      // It is one of the known ones once the records are loaded again.
      setTyped(source.trim());
      const clients = sourceClients(book, source);
      const rows = readImportRows(kind, loaded.table, mapping, order, fractions, {
        ...answers,
        clients,
      });
      const next = await checkImport(
        kind,
        source.trim(),
        rows,
        sender(rows.length, signal),
      );
      if (!signal.aborted)
        setReview({
          book,
          file: loaded.file.name,
          rows,
          check: next,
          notes: kind === "accounts" ? clientNotes(rows, next.rows, clients) : null,
        });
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
    current &&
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
            Start with your clients, then their policies. Contacts, exposures,
            notes and tasks can follow. Save a spreadsheet as a CSV file and
            choose it here. Nothing is saved until you import, and a record you
            already have is never changed.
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
            <span>CSV file · up to 50,000 rows</span>
            <input
              aria-label="Import CSV file"
              aria-invalid={fileError ? true : undefined}
              type="file"
              accept=".csv"
              onClick={chooseAgain}
              onChange={(e) => void chooseFile(e.target.files?.[0] || null)}
            />
          </label>
          {sources.length > 0 && (
            <label className="agency-field agency-span">
              <span>Where this list is from</span>
              <select
                value={naming ? ELSEWHERE : (known ?? "")}
                onChange={(e) => {
                  const other = e.target.value === ELSEWHERE;
                  invalidate();
                  setElsewhere(other ? sources : null);
                  setTyped(other ? null : e.target.value);
                }}
              >
                {!naming && !known && (
                  <option value="" disabled>
                    Choose…
                  </option>
                )}
                {sources.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
                <option value={ELSEWHERE}>Another system</option>
              </select>
              {!naming && (
                <small>
                  A policy finds its client among those from the same system, and
                  nobody from there is added twice.
                </small>
              )}
            </label>
          )}
          {naming && (
            <label className="agency-field agency-span">
              <span>{sources.length ? "Name of that system" : "Where this list is from"}</span>
              <input
                value={source}
                maxLength={80}
                placeholder="Your old system, or the name of the file"
                onChange={(e) => {
                  invalidate();
                  setTyped(e.target.value);
                }}
              />
              <small>
                Choose this name again for every list from there. It’s how a
                policy finds its client, and how nobody is added twice.
              </small>
            </label>
          )}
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
        {table && !review && (mapping.includes("occurred_at") || mapping.includes("source_created_at")) && (
          <p className="import-map-template">Times without a time zone are read as UTC.</p>
        )}
        {loaded?.windows && (
          <p className="import-map-template" role="status">
            This file is not in UTF-8, so it was read as Windows text. Check a few
            names with accents after the import.
          </p>
        )}
        {table && (columns || dates || rate || asks.status.rows > 0 || asks.type.rows > 0) && (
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
            {asks.status.rows > 0 && (
              <ImportReading
                label="Are these current clients or prospects?"
                value={answers.status}
                options={{
                  active: "Current clients",
                  prospect: "Prospects",
                  inactive: "Former clients",
                }}
                note={
                  asks.status.all
                    ? "This list doesn’t say."
                    : `${rowsText(asks.status.rows)} of this list ${asks.status.rows === 1 ? "doesn’t" : "don’t"} say.`
                }
                onChange={(next) => answer("status", next)}
              />
            )}
            {asks.type.rows > 0 && (
              <ImportReading
                label="Are these people or businesses?"
                value={answers.type}
                options={{ person: "People", business: "Businesses" }}
                note={
                  asks.type.all
                    ? "This list doesn’t say. If it has both, add a column with Person or Business in each row."
                    : `${rowsText(asks.type.rows)} of this list ${asks.type.rows === 1 ? "doesn’t" : "don’t"} say.`
                }
                onChange={(next) => answer("type", next)}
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
            {review.notes && !totals && <ClientNotes {...review.notes} />}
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
                  ? "Nothing new can be imported from this file yet. Correct the rows above in your file, then choose it again."
                  : "Nothing new to import: every row is already present and will be preserved."
                : check.kind === "tasks"
                  ? "Tasks arrive open and unassigned. Review due dates and assign an active agency owner before relying on the work queue."
                  : "If the import stops partway, choose the same file again. Nothing is added twice."}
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
        {refreshError && !loading ? (
          <p className="agency-form-error" role="alert">
            {refreshError} <button className="agency-button" onClick={done}>Retry loading records</button>
          </p>
        ) : check &&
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
          {(!check || (!current && totals && (!totals.complete || totals.errors > 0))) && (
            <button
              type="button"
              className="agency-button primary"
              disabled={!!busy || !!refreshError || accepting || !!fileError || (columns !== null && !columns.ready)}
              onClick={() => void validate()}
            >
              {busy ? "Checking…" : "Validate without importing"}
            </button>
          )}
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
                      ...((asks.status.rows > 0 || asks.type.rows > 0) && { answers }),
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
