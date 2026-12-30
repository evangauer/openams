// The column-matching step and the reconciliation panel of the Import agency records
// dialog. Both are controlled and render only what they are given; reading files and
// calling the API stay in import-dialog.tsx.
import { useId, useState } from "react";
import { ArrowDownToLine } from "lucide-react";
import type { ImportKind } from "./import-csv";
import {
  IGNORE_COLUMN,
  clientFields,
  describeMappingIssues,
  importFieldLabel,
  importFields,
  importKindLabels,
  neededFields,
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
  const required = [...clientFields(kind), ...neededFields(kind)];
  const optional = importFields(kind).filter((header) => !required.includes(header));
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
            {table.rows.length.toLocaleString()}{" "}
            {table.rows.length === 1 ? "row" : "rows"} read locally.
            {check.makesIds &&
              (kind === "accounts"
                ? " This list has no IDs, so each client gets one made from their name and ZIP. Import it again and nobody is added twice."
                : " This list has no IDs, so each row gets one made from what it says. Import it again and nothing is added twice.")}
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

/** Something the file leaves open, with what it says itself. Without a value it asks. */
export function ImportReading<T extends string>({
  label,
  value,
  options,
  note,
  onChange,
}: {
  label: string;
  value: T | "";
  options: Record<T, string>;
  note: string;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="import-reading">
      <label className="agency-field">
        <span>{label}</span>
        <select
          value={value}
          aria-describedby={id}
          onChange={(event) => onChange(event.target.value as T)}
        >
          {!value && (
            <option value="" disabled>
              Choose…
            </option>
          )}
          {(Object.keys(options) as T[]).map((option) => (
            <option key={option} value={option}>
              {options[option]}
            </option>
          ))}
        </select>
      </label>
      <p id={id}>{note}</p>
    </div>
  );
}

const SHOWN_GROUPS = 8;
const SHOWN_ROWS = 6;
/** What needs attention, once per reason, with the rows it affects. */
export function ImportProblems({
  problems,
  download,
  leaveOut,
  others,
  onLeaveOut,
}: {
  problems: { line: number; message: string }[];
  download: () => void;
  /** Whether these rows are left out, or null when that isn't a choice now. */
  leaveOut: boolean | null;
  /** Rows that can be imported without them. */
  others: number;
  onLeaveOut: (leave: boolean) => void;
}) {
  const [all, showAll] = useState(false);
  const groups = new Map<string, { said: string; lines: number[] }>();
  for (const { line, message } of problems) {
    const reason = message.replace(/\brow \d+\b/, "an earlier row");
    const lines = [...(groups.get(reason)?.lines ?? []), line];
    // Only a row on its own can name the row it repeats.
    groups.set(reason, { said: lines.length > 1 ? reason : message, lines });
  }
  const reasons = [...groups.values()].sort((a, b) => b.lines.length - a.lines.length);
  const rows = (count: number) =>
    `${count.toLocaleString("en-US")} ${count === 1 ? "row" : "rows"}`;
  return (
    <section className="import-problems" aria-label="Rows that need attention">
      <h3>
        {rows(problems.length)} {problems.length === 1 ? "needs" : "need"} attention
      </h3>
      <ul>
        {reasons.slice(0, all ? undefined : SHOWN_GROUPS).map(({ said, lines }) => (
          <li key={said}>
            <strong>{rows(lines.length)}</strong>
            <span>
              {said}
              <small>
                Row {lines.slice(0, SHOWN_ROWS).map((n) => n.toLocaleString("en-US")).join(", ")}
                {lines.length > SHOWN_ROWS &&
                  ` and ${(lines.length - SHOWN_ROWS).toLocaleString("en-US")} more`}
              </small>
            </span>
          </li>
        ))}
      </ul>
      {reasons.length > SHOWN_GROUPS && !all && (
        <button type="button" className="agency-button" onClick={() => showAll(true)}>
          Show {reasons.length - SHOWN_GROUPS} more
        </button>
      )}
      <div>
        <button type="button" className="agency-button" onClick={download}>
          <ArrowDownToLine size={15} /> Download these rows
        </button>
        <p>Each row comes with what to fix. Correct the file and import it afterwards.</p>
      </div>
      {leaveOut !== null && (
        <label className="import-leave">
          <input
            type="checkbox"
            checked={leaveOut}
            onChange={(event) => onLeaveOut(event.target.checked)}
          />
          Leave {problems.length === 1 ? "this row" : "these rows"} out and import the
          other {others.toLocaleString("en-US")}
        </label>
      )}
    </section>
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
          <dd>{r.sourceRows.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Ready</dt>
          <dd>{r.ready.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Already present</dt>
          <dd>{r.existing.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Errors</dt>
          <dd>{r.errors.toLocaleString()}</dd>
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
            {p.unread > 0 && (
              <tr>
                <th scope="row">Rows whose premium cannot be read</th>
                <td>{p.unread.toLocaleString()}</td>
              </tr>
            )}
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
            ? `Balanced: ${r.sourceRows.toLocaleString()} source rows and ${money(p.source)} premium are fully accounted for.`
            : `Balanced: all ${r.sourceRows.toLocaleString()} source rows are accounted for.`}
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
