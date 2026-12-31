"use client";

import { useState } from "react";
import { Building2, Download, Plus, Upload } from "lucide-react";
import type { AmsRecord } from "@openams/contracts";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { exportRows } from "./csv-export";
import type { EditIntent } from "./editor";
import { BuildingImport } from "./building-import";
import { BuildingList } from "./building-list";
import { rentRollRows, statementRows, type Exposure } from "./property-schedule";

export function PropertyDialog({
  account,
  records,
  edit,
  saved,
}: {
  account: AmsRecord<"accounts">;
  records: Exposure[];
  edit?: (intent: EditIntent) => void;
  saved: (records: AmsRecord[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = records
    .filter((r) => !r.archivedAt && r.data.kind === "building")
    .sort(
      (a, b) =>
        a.data.name.localeCompare(b.data.name, "en-US", { numeric: true }) ||
        a.id.localeCompare(b.id),
    );
  const buildings = active.map((row) => row.data);
  const hasUnits = buildings.some((b) => b.buildingSchedule?.rentRoll.length);
  if (!edit && !buildings.length) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy) {
          setOpen(value);
          setImporting(false);
          setMessage("");
        }
      }}
    >
      <DialogTrigger asChild>
        <button type="button" className="account-text-button rr-launch">
          <Building2 size={16} /> Rent rolls &amp; SOV
        </button>
      </DialogTrigger>
      <DialogContent
        className="agency-dialog rr-dialog"
        data-brand="openams"
        guard={false}
        showClose={!busy}
      >
        <DialogHeader>
          <DialogTitle>
            {importing ? "Import buildings" : "Rent rolls & statement of values"}
          </DialogTitle>
          <DialogDescription>{account.data.name}</DialogDescription>
        </DialogHeader>
        <div className="rr-body">
          {importing && edit ? (
            <BuildingImport
              account={account}
              buildings={buildings}
              saved={saved}
              lock={setBusy}
              busy={busy}
              close={(note) => {
                setImporting(false);
                setMessage(note ?? "");
              }}
            />
          ) : (
            <>
              {message && <p role="status">{message}</p>}
              {buildings.length === 0 && (
                <p>
                  Add a building or import a CSV. Each building can have a rent roll. Monthly rents
                  feed the annual income on your statement of values.
                </p>
              )}
              <div className="rr-actions">
                {edit && (
                  <>
                    <button
                      type="button"
                      className="agency-button"
                      onClick={() => {
                        setMessage("");
                        edit({
                          kind: "exposures",
                          accountId: account.id,
                          initial: { kind: "building" },
                        });
                      }}
                    >
                      <Plus size={15} /> Add building
                    </button>
                    <button
                      type="button"
                      className="agency-button"
                      onClick={() => setImporting(true)}
                    >
                      <Upload size={15} /> Import CSV
                    </button>
                  </>
                )}
                {buildings.length > 0 && (
                  <button
                    type="button"
                    className="agency-button primary"
                    onClick={() =>
                      exportRows(
                        statementRows(account.data.name, buildings),
                        "statement-of-values.csv",
                      )
                    }
                  >
                    <Download size={15} /> Export SOV
                  </button>
                )}
                {hasUnits && (
                  <button
                    type="button"
                    className="agency-button"
                    onClick={() => exportRows(rentRollRows(buildings), "rent-roll.csv")}
                  >
                    <Download size={15} /> Export rent roll
                  </button>
                )}
              </div>
              <BuildingList
                buildings={buildings}
                edit={
                  edit
                    ? (index) => {
                        setMessage("");
                        edit({
                          kind: "exposures",
                          record: active[index],
                          accountId: active[index].data.accountId,
                        });
                      }
                    : undefined
                }
              />
              {!!buildings.length && (
                <p>
                  The SOV lists building facts and annual income.{" "}
                  {hasUnits && "Only the rent roll CSV includes tenant names and lease details. "}
                  Downloads stay on this device.
                </p>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
