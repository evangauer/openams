"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowDownToLine, Upload } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { importKindFromValue, importTemplates, utf8ByteLength, REVIEWED_BATCH_MAX_JSON_BYTES, type ImportKind } from "./import-csv";
import {
  IGNORE_COLUMN,
  checkImportMapping,
  describeMapping,
  importKindLabels,
  importRowsFromTable,
  isTemplateHeaders,
  readImportTable,
  reconcileImportPlan,
  suggestImportMapping,
  type ImportMapping,
  type ImportTable,
} from "./import-mapping";
import { ImportColumnMapping, ImportReconciliationSummary } from "./import-mapping-view";
import { request, money, type AgencySession, type Book } from "./model";
import { WholeHistory } from "./history";
import dynamic from "next/dynamic";

const MigrationResults = dynamic(() =>
  import("./migration-report").then((m) => m.MigrationResults),
);
interface Plan {
  fingerprint: string;
  ready: number;
  existing: number;
  errors: number;
  premiumCents: number;
  rows: { line: number; identity: string; status: string; message: string }[];
}
interface Result {
  complete: boolean;
  created: number;
  existing: number;
  errors: number;
  processedRows: number;
  totalRows: number;
  outcomes: { line: number; status: string; message: string }[];
}
interface Loaded {
  file: File;
  text: string;
  table: ImportTable;
}
export function ImportDialog({
  book,
  session,
  close,
  done,
}: {
  book: Book | null;
  session: AgencySession;
  close: () => void;
  done: () => void;
}) {
  const [kind, setKind] = useState<ImportKind>("accounts");
  const [source, setSource] = useState("");
  const [file, setFile] = useState<File | null>(null);
  // The chosen file, read in this browser only. Nothing leaves it before "Validate".
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [fileError, setFileError] = useState("");
  // Column choices per import type, so switching type and back keeps a person's work.
  const [mappings, setMappings] = useState<Partial<Record<ImportKind, ImportMapping>>>({});
  const [input, setInput] = useState<{
    kind: ImportKind;
    source: string;
    rows: Record<string, unknown>[];
  } | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Bumped by every change that makes a dry run stale, and by every new file read, so a
  // late answer for an earlier state is dropped instead of shown against the current one.
  const review = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = error || result ? feedback.current : plan ? review.current : null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [plan, error, result]);
  const revision = useRef(0);
  const reading = useRef(0);
  const table = loaded?.table ?? null;
  const mapping: ImportMapping = table
    ? (mappings[kind] ?? suggestImportMapping(kind, table.headers))
    : [];
  const templateFile = table ? isTemplateHeaders(kind, table.headers) : false;
  const check = table && !templateFile ? checkImportMapping(kind, table, mapping) : null;
  const reconciliation =
    plan && input ? reconcileImportPlan(input.kind, input.rows, plan) : null;
  function invalidate() {
    revision.current++;
    setInput(null);
    setPlan(null);
    setResult(null);
    setError("");
  }
  async function chooseFile(next: File | null) {
    invalidate();
    const token = ++reading.current;
    setFile(next);
    setLoaded(null);
    setMappings({});
    setFileError("");
    if (!next) return;
    try {
      if (next.size > 200_000) throw new Error("Use a file under 200 KB.");
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(await next.arrayBuffer());
      } catch {
        throw new Error("Use a readable UTF-8 CSV file.");
      }
      const read = readImportTable(text);
      if (token !== reading.current) return;
      setLoaded({ file: next, text, table: read });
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
  function template() {
    const url = URL.createObjectURL(
      new Blob([importTemplates[kind]], { type: "text/csv" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `agency-${kind}-template.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function validate() {
    const token = ++revision.current;
    setBusy(true);
    setError("");
    setResult(null);
    setPlan(null);
    setInput(null);
    try {
      if (!source.trim() || !file)
        throw new Error("Name the source system and choose a CSV file.");
      if (fileError) throw new Error(fileError);
      if (!loaded || loaded.file !== file)
        throw new Error("The CSV is still being read. Try again in a moment.");
      const value = {
        kind,
        source: source.trim(),
        rows: importRowsFromTable(kind, loaded.text, loaded.table, mapping),
      };
      if (utf8ByteLength(JSON.stringify(value.rows)) > REVIEWED_BATCH_MAX_JSON_BYTES)
        throw new Error("Use a smaller batch. The mapped records exceed the upload limit.");
      const next = await request<Plan>("import/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
      if (token !== revision.current) return;
      setInput(value);
      setPlan(next);
    } catch (e) {
      if (token !== revision.current) return;
      setError(e instanceof Error ? e.message : "Validation failed.");
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!plan || !input || !reconciliation?.balanced || !canImport || busy) return;
    const token = revision.current;
    setBusy(true);
    setError("");
    try {
      const next = await request<Result>("import/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input, fingerprint: plan.fingerprint }),
      });
      done();
      if (token !== revision.current) return;
      setResult(next);
    } catch (e) {
      if (token !== revision.current) return;
      setError(
        e instanceof Error
          ? e.message
          : "Import result is unconfirmed. Retry the same file.",
      );
    } finally {
      setBusy(false);
    }
  }
  const reviewKind = input?.kind ?? kind;
  const canImport =
    !!plan && !!reconciliation?.balanced && plan.ready > 0 && !plan.errors && !result?.complete;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="agency-dialog">
        <DialogHeader>
          <DialogTitle>Bring your book with you.</DialogTitle>
          <DialogDescription>
            Start with accounts and policy terms, then bring over contacts,
            exposures and activity. Use an OpenAMS template or match the columns
            of a CSV export. Source identities and historical attribution
            are preserved; imports never overwrite agency records.
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={busy} className="agency-form-grid">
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
            <span>CSV file · up to 250 rows · template or legacy export</span>
            <input
              aria-label="Import CSV file"
              aria-invalid={fileError ? true : undefined}
              type="file"
              accept=".csv"
              onChange={(e) => void chooseFile(e.target.files?.[0] || null)}
            />
          </label>
          <button type="button" className="agency-button" onClick={template}>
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
        {table && templateFile && !plan && (
          <p className="import-map-template" role="status">
            Headers match the {importKindLabels[kind].toLowerCase()} template ·{" "}
            {table.rows.length} {table.rows.length === 1 ? "row" : "rows"} read
            locally. Nothing is sent until you validate.
          </p>
        )}
        {table && check && (
          <fieldset disabled={busy} className="import-map-wrap">
            <ImportColumnMapping
              kind={kind}
              table={table}
              mapping={mapping}
              check={check}
              onChange={chooseColumn}
              onIgnoreUndecided={ignoreUndecided}
            />
          </fieldset>
        )}
        <div className="import-validate">
          <button
            type="button"
            className="agency-button primary"
            disabled={busy || !!fileError || (check !== null && !check.ready)}
            onClick={() => void validate()}
          >
            {busy && !plan ? "Working…" : "Validate without importing"}
          </button>
        </div>
        {plan && reconciliation && (
          <div ref={review} tabIndex={-1} className="agency-import-review">
            <ImportReconciliationSummary
              kind={reviewKind}
              reconciliation={reconciliation}
            />
            {reviewKind === "policies" && (
              <p className="import-draft-note">
                {result
                  ? `Created ${result.created} draft policy ${result.created === 1 ? "term" : "terms"}.`
                  : `New terms start as drafts. Ready premium is ${money(plan.premiumCents)}.`}{" "}
                Record carrier-confirmed issuance before treating a term as
                active. To accept the terms that agree with this file together,
                use Reports → Migration reconciliation.
              </p>
            )}
            <p>
              {plan.errors
                ? `Nothing will be imported while ${plan.errors} ${plan.errors === 1 ? "row has an error" : "rows have errors"}. Correct the source file and validate again.`
                : plan.ready === 0
                  ? "Nothing new to import: every row is already present and will be preserved."
                  : reviewKind === "tasks"
                    ? "Tasks arrive open and unassigned. Review due dates and assign an active agency owner before relying on the work queue."
                    : "External IDs match records from this source and make interrupted imports safe to retry."}
            </p>
            <div className="agency-import-rows">
              {(result?.outcomes || plan.rows).map((row) => (
                <div key={row.line}>
                  <strong>
                    Row {row.line} · {row.status}
                  </strong>
                  <span>{row.message}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        {error && (
          <div ref={feedback} tabIndex={-1} className="agency-form-error" role="alert">
            {error}
          </div>
        )}
        {result && !error && (
          <div ref={feedback} tabIndex={-1} className="agency-form-note" role="status">
            {result.complete
              ? "Import complete."
              : "Import stopped; review the result and retry the same file to continue safely."}{" "}
            {result.created} created, {result.existing} preserved,{" "}
            {result.processedRows} of {result.totalRows} processed.
          </div>
        )}
        {book && input && plan && (result || (plan.existing > 0 && !plan.ready && !plan.errors)) && (
          <WholeHistory book={book} kinds={input.kind === "notes" ? ["notes"] : []}>
            {(full) => (
              <MigrationResults
                key={plan.fingerprint}
                book={full}
                session={session}
                source={input.source}
                files={[{ ...input, name: file?.name ?? input.kind + ".csv" }]}
              />
            )}
          </WholeHistory>
        )}
        <footer className="agency-form-footer import-actions">
          <button className="agency-button" onClick={close} disabled={busy}>
            Close
          </button>
          {plan && (
            <button
              className="agency-button"
              disabled={busy}
              onClick={() => {
                const url = URL.createObjectURL(
                  new Blob(
                    [
                      JSON.stringify(
                        {
                          source: input?.source ?? source,
                          kind: reviewKind,
                          exportedAt: new Date().toISOString(),
                          mapping:
                            table && !isTemplateHeaders(reviewKind, table.headers)
                              ? describeMapping(table, mapping)
                              : "template headers",
                          reconciliation,
                          plan,
                          result,
                        },
                        null,
                        2,
                      ),
                    ],
                    { type: "application/json" },
                  ),
                );
                const a = document.createElement("a");
                a.href = url;
                a.download = `agency-import-${reviewKind}-${plan.fingerprint.slice(0, 12)}.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download reconciliation
            </button>
          )}
          {canImport && (
            <button
              className="agency-button primary"
              onClick={() => void apply()}
              disabled={busy}
            >
              <Upload size={15} />
              {busy
                ? "Importing…"
                : result
                  ? "Retry reviewed import"
                  : `Import ${plan.ready} reviewed ${plan.ready === 1 ? "record" : "records"}`}
            </button>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
