"use client";

import { useState } from "react";
import { Plus, Trash2, Upload } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { MAX_RENT_UNITS, type AmsBuildingSchedule, type AmsRentUnit } from "@openams/contracts";
import { money } from "./model";
import { rentSummary, scheduleForRoll } from "./property-schedule";
import { UnitImport } from "./unit-import";

function Amount({
  label,
  cents,
  set,
}: {
  label: string;
  cents?: number;
  set: (value?: number) => void;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        min={0}
        max={1_000_000_000}
        step="0.01"
        inputMode="decimal"
        value={cents === undefined ? "" : cents / 100}
        onChange={(e) => set(e.target.value ? Math.round(Number(e.target.value) * 100) : undefined)}
      />
    </label>
  );
}

const attributes = [
  ["stories", "Stories", 1, 1000],
  ["units", "Total units", 1, 1_000_000],
  ["wiringYear", "Wiring update year", 1000, 9999],
  ["plumbingYear", "Plumbing update year", 1000, 9999],
  ["heatingYear", "Heating update year", 1000, 9999],
] as const;

export function RentRollFields({
  name,
  street,
  facts,
  schedule,
  set,
}: {
  name: string;
  street: string;
  facts: unknown;
  schedule: AmsBuildingSchedule | null | undefined;
  set: (value: AmsBuildingSchedule | null) => void;
}) {
  const rows = schedule?.rentRoll ?? [];
  const effective = scheduleForRoll(schedule, facts);
  const totals = rentSummary(effective);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const labels = new Map<string, number>();
  for (const row of rows) {
    const label = row.unit.trim().toLowerCase();
    labels.set(label, (labels.get(label) ?? 0) + 1);
  }
  const change = (patch: Partial<AmsBuildingSchedule>) => {
    const next = { rentRoll: rows, ...(patch.rentRoll ? effective : schedule), ...patch };
    set(
      next.rentRoll.length ||
        attributes.some(([key]) => next[key] !== undefined) ||
        next.annualRentCents !== undefined
        ? next
        : null,
    );
  };
  const edit = (index: number, patch: Partial<AmsRentUnit>) =>
    change({ rentRoll: rows.map((row, i) => (i === index ? { ...row, ...patch } : row)) });
  function add() {
    setRemoving(null);
    setExpanded(rows.length);
    change({ rentRoll: [...rows, { unit: "", use: "residential", tenant: "" }] });
  }
  return (
    <section className="agency-field agency-span rr-fields" aria-label="Building schedule">
      <h3>Statement of values</h3>
      <div className="account-exposure-fields">
        {attributes.map(([key, label, min, max]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              min={min}
              max={max}
              inputMode="numeric"
              placeholder={
                key === "units" && effective?.units !== undefined
                  ? String(effective.units)
                  : undefined
              }
              value={schedule?.[key] ?? ""}
              onChange={(e) =>
                change({ [key]: e.target.value ? Number(e.target.value) : undefined })
              }
            />
          </label>
        ))}
        {!rows.length && (
          <Amount
            label="Annual rental income ($)"
            cents={schedule?.annualRentCents}
            set={(annualRentCents) => change({ annualRentCents })}
          />
        )}
      </div>
      {schedule?.units === undefined && effective?.units !== undefined && (
        <p>Total units defaults to {effective.units} from the exposure schedule.</p>
      )}
      <div className="rr-heading">
        <h3>Rent roll {rows.length ? `· ${rows.length}` : ""}</h3>
        <div className="rr-actions">
          <Dialog open={importing} onOpenChange={setImporting}>
            <DialogTrigger asChild>
              <button
                type="button"
                className="agency-button"
                disabled={rows.length >= MAX_RENT_UNITS}
              >
                <Upload size={14} /> Import units
              </button>
            </DialogTrigger>
            <DialogContent className="agency-dialog rr-dialog" data-brand="openams" guard={false}>
              <DialogHeader>
                <DialogTitle>Import units</DialogTitle>
                <DialogDescription>
                  {[name, street].filter(Boolean).join(" · ") || "New building"}
                </DialogDescription>
              </DialogHeader>
              <div className="rr-body">
                <UnitImport
                  draft={{ name, street, schedule: effective }}
                  close={() => setImporting(false)}
                  apply={(value) => {
                    set(value);
                    setExpanded(null);
                    setRemoving(null);
                    setImported(true);
                    setImporting(false);
                  }}
                />
              </div>
            </DialogContent>
          </Dialog>
          <button
            type="button"
            className="agency-button"
            onClick={add}
            disabled={rows.length >= MAX_RENT_UNITS}
          >
            <Plus size={14} /> Add unit
          </button>
        </div>
      </div>
      {imported && rows.length > 0 && (
        <p role="status">Units added to this draft. Save the building to keep your changes.</p>
      )}
      {!rows.length ? (
        <p>Enter annual income above or add units to calculate it from monthly rents.</p>
      ) : (
        <>
          <p aria-live="polite">
            {money(totals.monthly)} monthly rent recorded · {totals.vacant} vacant
          </p>
          <p className={totals.incomplete ? "rr-warning" : ""}>
            {totals.incomplete
              ? `Annual income left blank. ${totals.units !== rows.length ? "Match total units to the rent roll. " : ""}${totals.missing ? "Enter rent for every occupied unit." : ""}`
              : `${money(totals.annual!)} annual income on the SOV (monthly rent × 12).`}
            {schedule?.annualRentCents !== undefined &&
              ` The entered ${money(schedule.annualRentCents)} applies only when there are no units on the roll.`}
          </p>
        </>
      )}
      <div className="rr-list">
        {rows.map((row, index) => {
          const id = row.unit || String(index + 1);
          const duplicate = (labels.get(row.unit.trim().toLowerCase()) ?? 0) > 1;
          const vacant = row.use === "vacant";
          const hasLease = row.tenant || row.monthlyRentCents || row.leaseStart || row.leaseEnd;
          const invalid = !row.unit.trim()
            ? "Enter a unit number or name."
            : duplicate
              ? "Use a unique unit number or name."
              : vacant && hasLease
                ? "Clear the tenant, rent and dates for a vacant unit."
                : row.leaseEnd && row.leaseStart && row.leaseEnd < row.leaseStart
                  ? "Check the lease dates."
                  : "";
          return (
            <div key={index} className="rr-unit">
              <button
                type="button"
                className="rr-unit-title"
                aria-expanded={expanded === index}
                onClick={() => {
                  setRemoving(null);
                  setExpanded(expanded === index ? null : index);
                }}
              >
                <span>
                  <strong>Unit {id}</strong>
                  {!vacant && ` · ${row.tenant || row.use}`}
                  {row.use === "commercial" && <small>Check tenant certificate</small>}
                  {invalid && <small>{invalid}</small>}
                </span>
                <span>
                  {vacant
                    ? "Vacant"
                    : row.monthlyRentCents === undefined
                      ? "Rent missing"
                      : money(row.monthlyRentCents)}
                </span>
              </button>
              {expanded === index && (
                <div>
                  <div className="account-exposure-fields">
                    <label>
                      Unit number or name
                      <input
                        required
                        autoFocus={!row.unit}
                        maxLength={60}
                        value={row.unit}
                        onChange={(e) => edit(index, { unit: e.target.value })}
                      />
                    </label>
                    <label>
                      Use
                      <select
                        value={row.use}
                        onChange={(e) => edit(index, { use: e.target.value as AmsRentUnit["use"] })}
                      >
                        <option value="residential">Residential</option>
                        <option value="commercial">Commercial</option>
                        <option value="other">Other</option>
                        <option value="vacant">Vacant</option>
                      </select>
                    </label>
                    <label>
                      Square feet
                      <input
                        type="number"
                        min={1}
                        max={1_000_000_000}
                        inputMode="numeric"
                        value={row.squareFeet ?? ""}
                        onChange={(e) =>
                          edit(index, {
                            squareFeet: e.target.value ? Number(e.target.value) : undefined,
                          })
                        }
                      />
                    </label>
                    {(!vacant || hasLease) && (
                      <>
                        <label>
                          Tenant
                          <input
                            maxLength={150}
                            value={row.tenant}
                            onChange={(e) => edit(index, { tenant: e.target.value })}
                          />
                        </label>
                        <Amount
                          label="Monthly rent ($)"
                          cents={row.monthlyRentCents}
                          set={(monthlyRentCents) => edit(index, { monthlyRentCents })}
                        />
                        <label>
                          Lease start
                          <input
                            type="date"
                            value={row.leaseStart ?? ""}
                            onChange={(e) =>
                              edit(index, { leaseStart: e.target.value || undefined })
                            }
                          />
                        </label>
                        <label>
                          Lease end
                          <input
                            type="date"
                            min={row.leaseStart}
                            value={row.leaseEnd ?? ""}
                            onChange={(e) => edit(index, { leaseEnd: e.target.value || undefined })}
                          />
                        </label>
                      </>
                    )}
                  </div>
                  <div className="rr-heading">
                    {removing === index ? (
                      <>
                        <button
                          type="button"
                          className="agency-button"
                          onClick={() => {
                            setRemoving(null);
                            setExpanded(null);
                            change({ rentRoll: rows.filter((_, i) => i !== index) });
                          }}
                        >
                          Confirm removal
                        </button>
                        <button
                          type="button"
                          className="agency-button"
                          onClick={() => setRemoving(null)}
                        >
                          Keep unit
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="account-text-button"
                          onClick={() => setRemoving(index)}
                        >
                          <Trash2 size={14} /> Remove unit
                        </button>
                        <button
                          type="button"
                          className="agency-button"
                          onClick={() => setExpanded(null)}
                        >
                          Done
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {rows.length >= MAX_RENT_UNITS && <p>Up to {MAX_RENT_UNITS} units per building.</p>}
    </section>
  );
}
