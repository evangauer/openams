"use client";

import { useRef, useState } from "react";
import type { AmsRecord } from "@openams/contracts";
import { exportRows } from "./csv-export";
import { useAccountCommand } from "./account-command";
import { buildingColumns, buildingKey, readBuildings, type Building } from "./property-schedule";
import { BuildingList } from "./building-list";

export function BuildingImport({
  account,
  buildings,
  saved,
  busy,
  lock,
  close,
}: {
  account: AmsRecord<"accounts">;
  buildings: Building[];
  saved: (records: AmsRecord[]) => void;
  busy: boolean;
  lock: (busy: boolean) => void;
  close: (message?: string) => void;
}) {
  const [rows, setRows] = useState<Building[]>([]);
  const [done, setDone] = useState(0);
  const [problem, setProblem] = useState("");
  const command = useAccountCommand(saved);
  const flight = useRef(false);
  async function review(file: File) {
    setProblem("");
    setRows([]);
    setDone(0);
    lock(true);
    try {
      if (file.size > 200_000) throw new Error("Choose a CSV up to 200 KB.");
      setRows(readBuildings(await file.text(), account.id, buildings));
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : "Could not read the file.");
    } finally {
      lock(false);
    }
  }
  async function save() {
    if (flight.current || !rows.length) return;
    flight.current = true;
    lock(true);
    setProblem("");
    try {
      // Each row uses the same versioned, auditable command as Add exposure.
      // A lost response replays just the unconfirmed command, never the whole file.
      const existing = new Set(buildings.map(buildingKey));
      for (let index = done; index < rows.length; index++) {
        const data = rows[index];
        if (existing.has(buildingKey(data)) && !(index === done && command.uncertain)) {
          setProblem(
            `Row ${index + 2} is now on the account. Review the remaining buildings before importing again.`,
          );
          return;
        }
        const ok = await command.run(() => ({
          id: crypto.randomUUID(),
          action: "create",
          kind: "exposures",
          data,
          reason: "Building schedule CSV import",
        }));
        if (!ok) return;
        setDone(index + 1);
      }
      close(`Added ${rows.length} ${rows.length === 1 ? "building" : "buildings"}.`);
    } finally {
      flight.current = false;
      lock(false);
    }
  }
  return (
    <>
      <div className="rr-actions">
        <button type="button" className="agency-button" onClick={() => close()} disabled={busy}>
          Back to schedule
        </button>
        <button
          type="button"
          className="agency-button"
          onClick={() => exportRows([buildingColumns], "building-template.csv")}
        >
          Download template
        </button>
      </div>
      <p>
        One building per row. Include a building name and keep the template headings for the columns
        you use. Existing buildings stay unchanged.
      </p>
      {!rows.length && (
        <label className="rr-upload">
          Building CSV · up to 100 buildings
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void review(file);
            }}
          />
        </label>
      )}
      {rows.length > 0 && (
        <>
          <div className="rr-actions">
            <button
              type="button"
              disabled={busy || !!problem}
              className="agency-button primary"
              onClick={save}
            >
              {busy
                ? "Importing…"
                : command.uncertain
                  ? "Retry same save"
                  : done
                    ? "Continue import"
                    : `Add ${rows.length} ${rows.length === 1 ? "building" : "buildings"}`}
            </button>
            <p role="status">
              {done} of {rows.length} saved to {account.data.name}
            </p>
          </div>
          <p>Check the rows below. Each building saves separately.</p>
        </>
      )}
      {(problem || command.error) && (
        <p className="rr-warning" role="alert">
          {problem || command.error}{" "}
          {rows.length > 0 && `Saved rows stay on the account. ${rows.length - done} remaining.`}
        </p>
      )}
      {rows.length > 0 && <BuildingList buildings={rows.slice(done)} />}
    </>
  );
}
