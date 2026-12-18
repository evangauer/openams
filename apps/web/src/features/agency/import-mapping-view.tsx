// The column-matching step and the reconciliation panel of the Import agency records
// dialog. Both are controlled and render only what they are given; reading files and
// calling the API stay in import-dialog.tsx.
import { useId } from "react";
import { importHeaders, type ImportKind } from "./import-csv";
import {
  IGNORE_COLUMN,
  describeMappingIssues,
  importFieldLabel,
  importKindLabels,
  requiredImportHeaders,
  sourceColumnName,
  type ImportMapping,
  type ImportMappingCheck,
  type ImportReconciliation,
  type ImportTable,
} from "./import-mapping";
import { money } from "./model";
import "./import-mapping.css";

const preview = (value: string | undefined) => {
  const text = (value ?? "").replace(/\s+/g, " ");
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
};

export function ImportColumnMapping({
  kind,
  table,
  mapping,
  check,
  onChange,
  onIgnoreUndecided,
}: {
  kind: ImportKind;
  table: ImportTable;
  mapping: ImportMapping;
  check: ImportMappingCheck;
  onChange: (index: number, choice: string | null) => void;
  /** Ignore every column still undecided: a deliberate choice, never applied for you. */
  onIgnoreUndecided?: () => void;
}) {
  const id = useId();
  const required = requiredImportHeaders[kind];
  const optional = importHeaders[kind].filter((header) => !required.includes(header));
  const used = new Map<string, number>();
  mapping.forEach((choice) => {
    if (choice && choice !== IGNORE_COLUMN) used.set(choice, (used.get(choice) ?? 0) + 1);
  });
  const issues = describeMappingIssues(check);
  const option = (header: string, index: number) => {
    const taken = mapping[index] !== header && used.has(header);
    return (
      <option key={header} value={header}>
        {importFieldLabel(header)}
        {taken ? " · already chosen" : ""}
      </option>
    );
  };
  return (
    <fieldset className="import-map" aria-describedby={`${id}-help`}>
      <legend>Match your columns to {importKindLabels[kind].toLowerCase()}</legend>
      <p id={`${id}-help`}>
        This file doesn&apos;t use the template headers. Choose the OpenAMS field for each
        column, or ignore it. Matching happens in this browser; nothing is sent until you
        validate. Sample values come from the first data row.
      </p>
      <ol className="import-map-rows">
        {table.headers.map((_, index) => {
          const name = sourceColumnName(table, index);
          const choice = mapping[index] ?? null;
          const duplicate = choice && choice !== IGNORE_COLUMN && (used.get(choice) ?? 0) > 1;
          const state =
            choice === null ? "Needs a choice" : choice === IGNORE_COLUMN ? "Ignored" : duplicate ? "Chosen twice" : "Mapped";
          return (
            <li key={index} data-state={choice === null || duplicate ? "attention" : choice === IGNORE_COLUMN ? "ignored" : "mapped"}>
              <div className="import-map-source">
                <strong>{name}</strong>
                <small>
                  {table.rows[0]?.[index] ? <>e.g. “{preview(table.rows[0][index])}”</> : "first row blank"}
                </small>
              </div>
              <label className="import-map-choice">
                <span className="import-map-visually-hidden">OpenAMS field for column {name}</span>
                <select
                  value={choice ?? ""}
                  aria-invalid={choice === null || duplicate ? true : undefined}
                  aria-describedby={`${id}-state-${index}`}
                  onChange={(event) => onChange(index, event.target.value || null)}
                >
                  <option value="" disabled>
                    Choose a field…
                  </option>
                  <option value={IGNORE_COLUMN}>Ignore this column</option>
                  <optgroup label="Required">{required.map((header) => option(header, index))}</optgroup>
                  <optgroup label="Optional">{optional.map((header) => option(header, index))}</optgroup>
                </select>
              </label>
              <span className="import-map-state" id={`${id}-state-${index}`}>
                {state}
              </span>
            </li>
          );
        })}
      </ol>
      <div className="import-map-summary" role="status" aria-live="polite">
        {check.ready ? (
          <p>
            <strong>Ready to validate.</strong> {check.mapped} mapped, {check.ignored} ignored,{" "}
            {table.rows.length} {table.rows.length === 1 ? "row" : "rows"} read locally.
          </p>
        ) : (
          <>
            <p>
              <strong>Mapping not finished.</strong> {check.mapped} mapped, {check.ignored} ignored,{" "}
              {check.undecided.length} undecided.
            </p>
            <ul>
              {issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
            {onIgnoreUndecided && check.undecided.length > 0 && (
              <button type="button" className="agency-button" onClick={onIgnoreUndecided}>
                Ignore {check.undecided.length === 1 ? "the undecided column" : `all ${check.undecided.length} undecided columns`}
              </button>
            )}
          </>
        )}
      </div>
    </fieldset>
  );
}

export function ImportReconciliationSummary({
  kind,
  reconciliation,
}: {
  kind: ImportKind;
  reconciliation: ImportReconciliation;
}) {
  const r = reconciliation;
  const p = r.premium;
  return (
    <section className="import-recon" aria-label="Dry-run reconciliation" data-balanced={r.balanced}>
      <dl className="import-recon-counts">
        <div>
          <dt>Source rows</dt>
          <dd>{r.sourceRows}</dd>
        </div>
        <div>
          <dt>Ready</dt>
          <dd>{r.ready}</dd>
        </div>
        <div>
          <dt>Already present</dt>
          <dd>{r.existing}</dd>
        </div>
        <div>
          <dt>Errors</dt>
          <dd>{r.errors}</dd>
        </div>
      </dl>
      {p && (
        <table className="import-recon-premium">
          <caption>Policy premium reconciliation</caption>
          <tbody>
            <tr>
              <th scope="row">Source file</th>
              <td>{money(p.source)}</td>
            </tr>
            <tr>
              <th scope="row">Ready to import as drafts</th>
              <td>{money(p.ready)}</td>
            </tr>
            <tr>
              <th scope="row">Already present</th>
              <td>{money(p.existing)}</td>
            </tr>
            <tr>
              <th scope="row">In rows with errors</th>
              <td>{money(p.errors)}</td>
            </tr>
            {p.unaccounted !== 0 && (
              <tr>
                <th scope="row">Not reported by the dry run</th>
                <td>{money(p.unaccounted)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {r.balanced ? (
        <p className="import-recon-state" role="status">
          {kind === "policies" && p
            ? `Balanced: ${r.sourceRows} source rows and ${money(p.source)} premium are fully accounted for.`
            : `Balanced: all ${r.sourceRows} source rows are accounted for.`}
        </p>
      ) : (
        <p className="import-recon-state" role="alert">
          <strong>Does not reconcile.</strong>{" "}
          {!r.rowsBalanced &&
            `The dry run accounts for ${r.ready + r.existing + r.errors} of ${r.sourceRows} source rows${r.unaccounted ? ` (${r.unaccounted} unmatched)` : ""}. `}
          {p && !p.balanced &&
            `Source premium ${money(p.source)} vs ready ${money(p.ready)} + present ${money(p.existing)} + errors ${money(p.errors)}${p.reported !== p.ready ? `; the server reports ${money(p.reported)} ready` : ""}. `}
          Import is held until the dry run balances. Validate again.
        </p>
      )}
    </section>
  );
}
