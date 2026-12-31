"use client";

import { useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { MAX_RENT_UNITS, type AmsBuildingSchedule, type AmsRentUnit } from "@openams/contracts";
import { money } from "./model";
import { rentSummary } from "./property-schedule";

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
  schedule,
  set,
}: {
  schedule: AmsBuildingSchedule | null | undefined;
  set: (value: AmsBuildingSchedule | null) => void;
}) {
  const rows = schedule?.rentRoll ?? [];
  const totals = rentSummary(schedule);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const change = (patch: Partial<AmsBuildingSchedule>) => {
    const next = { rentRoll: rows, ...schedule, ...patch };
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
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLInputElement>(".rr-unit:last-child input")?.focus(),
    );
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
      <div className="rr-heading">
        <h3>Rent roll {rows.length ? `· ${rows.length}` : ""}</h3>
        <button
          type="button"
          className="agency-button"
          onClick={add}
          disabled={rows.length >= MAX_RENT_UNITS}
        >
          <Plus size={14} /> Add unit
        </button>
      </div>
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
      <div ref={list} className="rr-list">
        {rows.map((row, index) => {
          const id = row.unit || String(index + 1);
          const duplicate = rows.some(
            (other, i) =>
              i !== index && other.unit.trim().toLowerCase() === row.unit.trim().toLowerCase(),
          );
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
              <div hidden={expanded !== index} onInvalidCapture={() => setExpanded(index)}>
                <div className="account-exposure-fields">
                  <label>
                    Unit number or name
                    <input
                      required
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
                          onChange={(e) => edit(index, { leaseStart: e.target.value || undefined })}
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
            </div>
          );
        })}
      </div>
      {rows.length >= MAX_RENT_UNITS && <p>Up to {MAX_RENT_UNITS} units per building.</p>}
    </section>
  );
}
