"use client";
import { useMemo, useState } from "react";
import { ArrowLeft, ArrowDownToLine } from "lucide-react";
import { money, type AgencySession, type AmsRecord, type Book } from "./model";
import { PageHeader } from "./page-header";
import { exportRows } from "./csv-export";
import { importKindLabels } from "./import-mapping";
import {
  inventoryHeaders,
  readMigrationFiles,
  type MigrationFile,
} from "./migration-files";
import {
  compareMigrationExport,
  exportDifferenceRows,
} from "./migration-export";
import {
  migrationCsv,
  reconcileMigration,
  type MigrationRow,
} from "./migration-model";
import { MigrationAccept } from "./migration-accept";
import { readWholeHistory, WholeHistory } from "./history";
import "./renewal-report.css";
import "./migration-report.css";

const labels = {
  ...importKindLabels,
  tasks: "Tasks",
  owners: "Account owners",
  documents: "Documents",
};
const filters = {
  "Needs review": (r: MigrationRow) => !!r.checks.length,
  Differences: (r: MigrationRow) => r.outcome === "Different",
  Missing: (r: MigrationRow) => r.outcome === "Missing",
  Ambiguous: (r: MigrationRow) => r.outcome === "Ambiguous",
  "Outside files": (r: MigrationRow) => r.outcome === "Outside files",
  "Owner checks": (r: MigrationRow) =>
    r.checks.some((c) => /owner|producer/i.test(c)),
  "Draft terms": (r: MigrationRow) => r.checks.includes("Review draft term"),
  "All rows": () => true,
};
type Filter = keyof typeof filters;
const number = (n: number) => n.toLocaleString("en-US");
type Props = { book: Book; session: AgencySession };

export function MigrationResults({
  source,
  files,
  book,
  session,
  openRecord,
  saved,
  working,
}: Props & {
  source: string;
  files: MigrationFile[];
  openRecord?: (record: AmsRecord) => void;
  /** Called with changed records. Without it, terms cannot be accepted here. */
  saved?: (records: AmsRecord[]) => void;
  /** Whether terms are being accepted right now. */
  working?: (busy: boolean) => void;
}) {
  const scope = openRecord ? "source" : "batch";
  const report = useMemo(
    () => reconcileMigration(book, session, source, files, scope),
    [book, session, source, files, scope],
  );
  const [filter, choose] = useState<Filter>("Needs review");
  const [kind, select] = useState("");
  const [size, show] = useState(25);
  if (!report) return null;
  const { premium, rows, totals } = report;
  const selected = kind ? rows.filter((r) => r.kind === kind) : rows;
  const list = selected.filter(filters[filter]);
  const review = rows.filter(filters["Needs review"]).length;
  return (
    <section
      className="rr migration-results"
      aria-label="Saved record comparison"
    >
      <div className="rr-box">
        <div className="rr-tools">
          <h2>Saved record comparison</h2>
          <strong role="status">{number(review)} to review</strong>
        </div>
        <div className="agency-table-scroll">
          <table data-narrow="columns">
            <thead>
              <tr>
                <th>Record type</th>
                <th>Source rows</th>
                <th>Saved</th>
                <th>Values match</th>
                {openRecord && <th>Outside files</th>}
              </tr>
            </thead>
            <tbody>
              {totals.map((t) => (
                <tr key={t.kind}>
                  <td>{labels[t.kind]}</td>
                  <td>{number(t.source)}</td>
                  <td>{number(t.saved)}</td>
                  <td>{number(t.matched)}</td>
                  {openRecord && <td>{number(t.outside)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {premium && (
          <div className="migration-premium">
            <span>
              Source premium<strong>{money(premium.source)}</strong>
            </span>
            <span>
              Saved premium<strong>{money(premium.saved)}</strong>
            </span>
            <span>
              Saved less source
              <strong>{money(premium.saved - premium.source)}</strong>
            </span>
          </div>
        )}
      </div>
      <p>
        Values match when the mapped fields agree. Owner gaps and draft terms
        still need review.{" "}
        {openRecord
          ? "Outside files includes later additions under these accounts."
          : "This check covers this file only."}{" "}
        {premium && "Premium excludes taxes and fees."}
      </p>
      {saved && (
        <MigrationAccept source={source} rows={rows} saved={saved} working={working} />
      )}
      <section className="rr-box rr-cases">
        <div className="rr-tools">
          <select
            aria-label="Record type"
            value={kind}
            onChange={(e) => {
              select(e.target.value);
              show(25);
            }}
          >
            <option value="">All types</option>
            {totals.map((t) => (
              <option key={t.kind} value={t.kind}>
                {labels[t.kind]}
              </option>
            ))}
          </select>
          <select
            aria-label="Comparison results"
            value={filter}
            onChange={(e) => {
              choose(e.target.value as Filter);
              show(25);
            }}
          >
            {(Object.keys(filters) as Filter[]).map((k) => (
              <option key={k} value={k}>
                {k} ({number(selected.filter(filters[k]).length)})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="agency-button"
            disabled={!list.length}
            onClick={() =>
              exportRows(migrationCsv(source, list), "migration-comparison.csv")
            }
          >
            <ArrowDownToLine size={15} /> Export CSV
          </button>
        </div>
        {list.slice(0, size).map((r, i) => (
          <div className="migration-row" key={i}>
            <div>
              <strong>{r.identity}</strong>
              <small>
                {r.file ? r.file + " · Row " + r.line : labels[r.kind]}
              </small>
            </div>
            <div>
              {r.outcome}
              <small>{r.checks.join(" · ")}</small>
              {r.kind === "policies" && (
                <small>
                  Source{" "}
                  {r.sourcePremium === undefined ? "—" : money(r.sourcePremium)}{" "}
                  · Saved{" "}
                  {r.savedPremium === undefined ? "—" : money(r.savedPremium)}
                </small>
              )}
            </div>
            {r.record && openRecord && (
              <button
                type="button"
                className="agency-text-link"
                onClick={() => openRecord(r.record!)}
              >
                Open record
              </button>
            )}
          </div>
        ))}
        {!list.length && <p>No rows in this selection.</p>}
        {list.length > size && (
          <button
            type="button"
            className="agency-button"
            onClick={() => show(size + 25)}
          >
            Show more rows
          </button>
        )}
      </section>
    </section>
  );
}

function ExportCheck({ book, session }: Props) {
  const [result, setResult] = useState<{
    book: Book;
    rows: ReturnType<typeof compareMigrationExport>;
  } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = result?.book === book ? result.rows : null;
  const count = rows?.reduce(
    (sum, r) => sum + r.missing + r.changed + r.extra,
    0,
  );
  return (
    <details className="rr-box rr-gaps">
      <summary>Verify an agency JSON export</summary>
      <p>
        Compare the six import types and document metadata across this agency,
        including archived accounts. Other archived records and original file
        bytes are excluded. A changed record may reflect work saved after
        export.
      </p>
      <div className="rr-tools">
        <a href="/api/agency/export" download className="agency-button">
          Export agency records
        </a>
        <label className="agency-field">
          <span>Check downloaded JSON in this tab</span>
          <input
            type="file"
            accept=".json"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              setResult(null);
              setError("");
              if (!file) return;
              e.target.value = "";
              setBusy(true);
              try {
                if (file.size > 400 * 1024 * 1024)
                  throw new Error(
                    "Use an export up to 400 MB for this interactive check.",
                  );
                const text = new TextDecoder("utf-8", { fatal: true }).decode(
                  await file.arrayBuffer(),
                );
                const full = await readWholeHistory(
                  book,
                  ["notes", "documents"],
                  new AbortController().signal,
                );
                setResult({
                  book,
                  rows: compareMigrationExport(full, session, text),
                });
              } catch (e) {
                setError(
                  e instanceof Error
                    ? e.message
                    : "Could not compare this export.",
                );
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
      </div>
      {busy && <p role="status">Checking records…</p>}
      {error && <p role="alert">{error}</p>}
      {result && !rows && (
        <p role="status">
          Records changed. Choose the export again to compare.
        </p>
      )}
      {rows && (
        <>
          <p role="status">
            {count} {count === 1 ? "difference" : "differences"} across the
            checked record types.
          </p>
          {!!count && (
            <div className="rr-tools">
              <button
                type="button"
                className="agency-button"
                onClick={() =>
                  exportRows(
                    exportDifferenceRows(rows),
                    "agency-export-differences.csv",
                  )
                }
              >
                <ArrowDownToLine size={15} />
                Download IDs and revisions
              </button>
            </div>
          )}
          <div className="agency-table-scroll">
            <table data-narrow="columns">
              <thead>
                <tr>
                  <th>Record type</th>
                  <th>Workspace</th>
                  <th>Export</th>
                  <th>Missing from export</th>
                  <th>Changed</th>
                  <th>Export only</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.kind}>
                    <td>{labels[r.kind]}</td>
                    <td>{r.current}</td>
                    <td>{r.exported}</td>
                    <td>{r.missing}</td>
                    <td>{r.changed}</td>
                    <td>{r.extra}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </details>
  );
}

export function MigrationReport({
  book,
  session,
  navigate,
  openRecord,
  saved,
}: Props & {
  navigate: (path: string) => void;
  openRecord: (record: AmsRecord) => void;
  saved?: (records: AmsRecord[]) => void;
}) {
  const sources = useMemo(
    () =>
      [
        ...new Set(
          (
            [
              ...(book.accounts ?? []),
              ...(book.archivedAccounts ?? []),
            ] as AmsRecord<"accounts">[]
          )
            .filter((a) => a.data.externalId && a.data.source)
            .map((a) => a.data.source),
        ),
      ].sort(),
    [book],
  );
  const [source, setSource] = useState("");
  const [files, setFiles] = useState<MigrationFile[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="rr" aria-label="Migration reconciliation">
      <button className="rr-back" onClick={() => navigate("reports")}>
        <ArrowLeft size={14} /> Agency reports
      </button>
      <PageHeader
        eyebrow="Data review"
        title="Migration reconciliation"
        description="Compare mapped CSV files with the agency records loaded in this workspace. Files stay in this tab."
      />
      <form
        className="rr-box migration-form"
        onChange={() => {
          setError("");
          setFiles([]);
        }}
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          const input = e.currentTarget.elements.namedItem(
            "files",
          ) as HTMLInputElement;
          setBusy(true);
          setError("");
          setFiles([]);
          try {
            setFiles(await readMigrationFiles(Array.from(input.files ?? [])));
          } catch (err) {
            setError(
              err instanceof Error
                ? err.message
                : "Could not read these files.",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy} className="rr-filters">
          <label className="agency-field">
            <span>Import source</span>
            <input
              list="migration-sources"
              placeholder="Source used at import"
              required
              maxLength={80}
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </label>
          <datalist id="migration-sources">
            {sources.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <label className="agency-field">
            <span>Mapped files or batches</span>
            <input type="file" multiple required name="files" accept=".csv" />
          </label>
          <button
            type="submit"
            className="agency-button primary"
            disabled={!source.trim()}
          >
            {busy ? "Comparing…" : "Compare saved records"}
          </button>
        </fieldset>
        <p>
          Choose all batches of each type together. Use accounts.csv,
          policies.csv, contacts.csv, exposures.csv, notes.csv, tasks.csv or
          numbered files such as accounts.batch-001.csv. Only selected types are
          compared.
        </p>
        <details>
          <summary>Check ownership and documents</summary>
          <p>
            Include owners.csv with the expected service owner email and
            optional producer email for each account. Include documents.csv to
            compare names, byte counts and SHA-256 with stored metadata. Leave
            all three policy columns blank for account files. Verify original
            file recovery separately.
          </p>
          <div className="migration-templates">
            {(["owners", "documents"] as const).map((k) => (
              <button
                type="button"
                className="agency-text-link"
                key={k}
                onClick={() => exportRows([inventoryHeaders[k]], k + ".csv")}
              >
                Download {k}.csv template
              </button>
            ))}
          </div>
        </details>
        <p>
          Refresh before choosing files if a teammate made changes. The
          comparison uses source IDs and includes all terms and documents on
          those accounts for the selected types. Archived accounts are flagged.
          Other archived records are omitted.
        </p>
      </form>
      {error && <p role="alert">{error}</p>}
      <ExportCheck session={session} book={book} />
      {!!files.length && (
        <WholeHistory
          book={book}
          kinds={(["notes", "documents"] as const).filter((kind) =>
            files.some((file) => file.kind === kind),
          )}
        >
          {(full) => (
            <MigrationResults
              book={full}
              session={session}
              source={source.trim()}
              files={files}
              openRecord={openRecord}
              saved={saved}
            />
          )}
        </WholeHistory>
      )}
    </section>
  );
}
