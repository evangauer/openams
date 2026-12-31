"use client";

import { memo, useRef, useState } from "react";
import { ArrowLeft, ClipboardPaste, Download, Upload } from "lucide-react";
import { MAX_RENT_UNITS, type AmsBuildingSchedule, type AmsRecord } from "@openams/contracts";
import { useAccountCommand } from "./account-command";
import { exportRows } from "./csv-export";
import { money } from "./model";
import { rentSummary, scheduleForRoll, unitColumns, type Exposure } from "./property-schedule";
import {
  reviewUnits,
  unitFileBytes,
  unitFileRows,
  type UnitReview,
  type UnitTarget,
} from "./unit-import-model";

type Props = { close: (message?: string) => void } & (
  | { draft: UnitTarget; apply: (schedule: AmsBuildingSchedule) => void }
  | { records: Exposure[]; saved: (records: AmsRecord[]) => void; lock: (busy: boolean) => void }
);

const units = (n: number) => `${n} ${n === 1 ? "unit" : "units"}`;
const annual = (value?: number) => (value === undefined ? "Blank" : money(value));
function locationOf(record: Exposure) {
  const a = record.data.address;
  return [a.line1, a.line2, a.city, a.state, a.postalCode].filter(Boolean).join(", ");
}
function buildingLabel(record: Exposure) {
  return [record.data.name, locationOf(record)].filter(Boolean).join(" · ");
}

const Changes = memo(function Changes({
  change,
  saved,
}: {
  change: UnitReview["changes"][number];
  saved: boolean;
}) {
  const { target, additions, schedule } = change;
  const before = rentSummary(target.schedule);
  const after = rentSummary(schedule);
  const count = schedule.rentRoll.length;
  return (
    <li>
      <div className="rr-heading">
        <strong>{target.name || "New building"}</strong>
        <span>{saved ? "Saved" : `+${units(additions.length)}`}</span>
      </div>
      <p>{target.record ? locationOf(target.record) : target.street}</p>
      <dl className="rr-facts rr-impact">
        <div>
          <dt>Units on roll</dt>
          <dd>
            {target.schedule?.rentRoll.length ?? 0} → {count}
          </dd>
        </div>
        <div>
          <dt>Monthly rent recorded</dt>
          <dd>{money(after.monthly)}</dd>
        </div>
        <div>
          <dt>Annual income on SOV</dt>
          <dd>
            {annual(before.annual)} → {annual(after.annual)}
          </dd>
        </div>
      </dl>
      {schedule.units === undefined && !after.incomplete && (
        <p>No total on file. Annual income assumes the roll covers every unit.</p>
      )}
      {after.incomplete && (
        <p className="rr-warning">
          Annual income will be blank.{" "}
          {schedule.units !== undefined &&
            schedule.units !== count &&
            `The building lists ${units(schedule.units)}. Check Total units in the building editor. `}
          {!!after.missing && `Rent missing for ${units(after.missing)}.`}
        </p>
      )}
      <details open={additions.length <= 5}>
        <summary>Unit details</summary>
        <div className="rr-unit-preview">
          {additions.map(({ unit, row }) => (
            <div className="rr-tenant" key={row}>
              <span>
                <strong>Unit {unit.unit}</strong>
                {unit.tenant && ` · ${unit.tenant}`}
              </span>
              <strong>
                {unit.use === "vacant"
                  ? "Vacant"
                  : unit.monthlyRentCents === undefined
                    ? "Rent missing"
                    : money(unit.monthlyRentCents)}
              </strong>
              <p>
                Row {row} · {unit.use}
                {unit.squareFeet && ` · ${unit.squareFeet} sq ft`}
                {unit.leaseStart && ` · Starts ${unit.leaseStart}`}
                {unit.leaseEnd && ` · Ends ${unit.leaseEnd}`}
                {unit.use === "commercial" && " · Check tenant certificate"}
              </p>
            </div>
          ))}
        </div>
      </details>
    </li>
  );
});

export function UnitImport(props: Props) {
  const draft = "draft" in props;
  const [selected, setSelected] = useState("");
  const [paste, setPaste] = useState(false);
  const [source, setSource] = useState("");
  const [filename, setFilename] = useState("");
  const [review, setReview] = useState<UnitReview>();
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const command = useAccountCommand(draft ? () => {} : props.saved);
  const flight = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const single = draft || props.records.length === 1 || !!selected;
  function lock(value: boolean) {
    setBusy(value);
    if (!draft) props.lock(value);
  }

  function check(text: string) {
    try {
      const targets = draft
        ? [props.draft]
        : props.records
            .filter((r) => !selected || r.id === selected)
            .map((record) => ({
              name: record.data.name,
              street: record.data.address.line1,
              schedule: scheduleForRoll(record.data.buildingSchedule, record.data.values),
              record,
            }));
      if (!targets.length) throw new Error("Choose an active building.");
      const result = reviewUnits(text, targets);
      setProblems(result.problems);
      if (!result.problems.length) setReview(result);
    } catch (error) {
      setProblems([
        error instanceof Error ? error.message : "Check the unit template and try again.",
      ]);
    }
  }

  async function read(file: File) {
    lock(true);
    setPaste(false);
    setProblems([]);
    setSource("");
    setFilename("");
    try {
      if (file.size > unitFileBytes) throw new Error("Choose a file up to 1 MB.");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      setFilename(file.name);
      setSource(text);
      check(text);
    } catch (error) {
      setProblems([
        error instanceof TypeError
          ? "Save the spreadsheet as UTF-8 CSV and try again."
          : "Choose a readable CSV up to 1 MB.",
      ]);
    } finally {
      lock(false);
    }
  }

  async function confirm() {
    if (flight.current || !review?.count) return;
    if (draft) {
      props.apply(review.changes[0].schedule);
      return;
    }
    flight.current = true;
    lock(true);
    try {
      for (let i = done; i < review.changes.length; i++) {
        const { target, schedule } = review.changes[i];
        const record = target.record!;
        // Retry just the unconfirmed building, preserving the original command and version.
        const ok = await command.run(() => ({
          id: crypto.randomUUID(),
          action: "update",
          kind: "exposures",
          recordId: record.id,
          expectedVersion: record.version,
          data: { buildingSchedule: schedule },
          reason: "Rent roll unit import",
        }));
        if (!ok) return;
        setDone(i + 1);
      }
      props.close(
        `Added ${units(review.count)}.${review.skipped ? ` Skipped ${review.skipped} unchanged.` : ""}`,
      );
    } finally {
      flight.current = false;
      lock(false);
    }
  }

  return (
    <>
      <div className="rr-heading">
        <button
          type="button"
          className="account-text-button"
          onClick={() => props.close()}
          disabled={busy}
        >
          <ArrowLeft size={15} /> {draft ? "Back to building" : "Back to schedule"}
        </button>
        {!review && (
          <button
            type="button"
            className="account-text-button"
            onClick={() =>
              exportRows([single ? unitColumns.slice(2) : [...unitColumns]], "unit-template.csv")
            }
          >
            <Download size={15} /> Download template
          </button>
        )}
        {review && !done && !command.error && (
          <button
            type="button"
            className="account-text-button"
            disabled={busy}
            onClick={() => setReview(undefined)}
          >
            {paste ? "Edit rows" : "Change file"}
          </button>
        )}
      </div>
      {!review ? (
        <>
          {!draft && props.records.length > 1 && (
            <label className="agency-field">
              Building
              <select
                value={selected}
                disabled={busy}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setProblems([]);
                }}
              >
                <option value="">Match by building name</option>
                {props.records.map((r) => (
                  <option key={r.id} value={r.id}>
                    {buildingLabel(r)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!draft && props.records.length === 1 && (
            <strong>{buildingLabel(props.records[0])}</strong>
          )}
          <p>
            Use one row per unit.{" "}
            {single
              ? "Include a Unit column with each unit’s number or name."
              : "Include Building and Unit columns. Add Address for buildings with the same name."}
          </p>
          <div className="rr-source">
            <div className="rr-actions">
              <button
                type="button"
                className={paste || source ? "agency-button" : "agency-button primary"}
                disabled={busy}
                onClick={() => fileInput.current?.click()}
              >
                <Upload size={15} /> {filename ? "Choose another file" : "Choose file"}
              </button>
              <input
                hidden
                aria-label="Unit file"
                ref={fileInput}
                type="file"
                accept=".csv,.tsv,text/csv,text/tab-separated-values"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void read(file);
                }}
              />
              {!paste && (
                <button
                  type="button"
                  className="agency-button"
                  disabled={busy}
                  onClick={() => {
                    setPaste(true);
                    setFilename("");
                    setSource("");
                    setProblems([]);
                  }}
                >
                  <ClipboardPaste size={15} /> Paste rows
                </button>
              )}
              {filename && <span>{filename}</span>}
            </div>
            {paste && (
              <label className="agency-field">
                Paste from a spreadsheet
                <textarea
                  autoFocus
                  value={source}
                  rows={5}
                  maxLength={unitFileBytes + 1}
                  spellCheck={false}
                  placeholder={
                    single
                      ? "Unit, Tenant, Use, Monthly rent"
                      : "Building, Unit, Tenant, Use, Monthly rent"
                  }
                  onChange={(e) => {
                    setSource(e.target.value);
                    setProblems([]);
                  }}
                />
              </label>
            )}
            {!paste && !filename && <p>CSV or TSV up to 1 MB. Review the changes before saving.</p>}
            {(paste || source) && (
              <button
                type="button"
                className="agency-button primary"
                disabled={busy || !source.trim()}
                onClick={() => check(source)}
              >
                Review units
              </button>
            )}
          </div>
          {problems.length > 0 && (
            <div role="alert" className="rr-warning">
              <strong>Nothing added. Fix these issues and try again.</strong>
              <ul>
                {problems.slice(0, 10).map((problem, i) => (
                  <li key={i}>{problem}</li>
                ))}
              </ul>
              {problems.length > 10 &&
                `Plus ${problems.length - 10} more. Check again after correcting these rows.`}
            </div>
          )}
          <p>
            Enter monthly rent in dollars. Use residential, commercial, vacant or other. A blank Use
            means residential.
          </p>
          <details className="rr-guide">
            <summary>Column names, dates and limits</summary>
            <p>{(single ? unitColumns.slice(2) : unitColumns).join(" · ")}</p>
            <p>
              Use YYYY-MM-DD or M/D/YYYY for dates. Import up to{" "}
              {unitFileRows.toLocaleString("en-US")} rows at a time and {MAX_RENT_UNITS} units per
              building. Existing units stay unchanged.
            </p>
          </details>
        </>
      ) : (
        <>
          <div role="status">
            <strong>
              {review.count ? `${units(review.count)} to add` : "No new units"}
              {review.skipped ? ` · ${review.skipped} unchanged` : ""}
            </strong>
            {!!review.count && (
              <p>
                {draft
                  ? "Save the building after adding these units to keep your changes."
                  : "Each building saves separately. Existing units and building details stay unchanged."}
              </p>
            )}
          </div>
          {review.count > 0 && (
            <>
              <ul className="rr-buildings">
                {review.changes.map((change, i) => (
                  <Changes key={i} change={change} saved={i < done} />
                ))}
              </ul>
              <div className="rr-confirm">
                {command.error && (
                  <p role="alert" className="rr-warning">
                    {review.changes[done]?.target.name} · {command.error} Saved buildings stay on
                    the account.
                  </p>
                )}
                <div className="rr-actions">
                  <button
                    type="button"
                    className="agency-button primary"
                    onClick={confirm}
                    disabled={busy || command.conflict}
                  >
                    {busy
                      ? "Saving…"
                      : command.uncertain
                        ? "Retry same save"
                        : done
                          ? "Continue import"
                          : draft
                            ? `Add ${units(review.count)} to building`
                            : `Save ${units(review.count)}`}
                  </button>
                  {!draft && (busy || done > 0 || command.error) && (
                    <p role="status">
                      {done} of {review.changes.length}{" "}
                      {review.changes.length === 1 ? "building" : "buildings"} confirmed
                    </p>
                  )}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
