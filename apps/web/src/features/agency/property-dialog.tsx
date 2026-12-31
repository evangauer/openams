"use client";

import { useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Building2, ChevronDown, Download, Plus, Upload } from "lucide-react";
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
import { UnitImport } from "./unit-import";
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
  saved: (records: AmsRecord[], announce?: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState<"buildings" | "units" | null>(null);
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
  function closeImport(note?: string) {
    setImporting(null);
    setMessage(note ?? "");
  }
  if (!edit && !buildings.length) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy) {
          setOpen(value);
          closeImport();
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
            {importing ? `Import ${importing}` : "Rent rolls & statement of values"}
          </DialogTitle>
          <DialogDescription>{account.data.name}</DialogDescription>
        </DialogHeader>
        <div className="rr-body">
          {importing === "units" && edit ? (
            <UnitImport
              records={active}
              saved={(rows) => saved(rows, false)}
              lock={setBusy}
              close={closeImport}
            />
          ) : importing === "buildings" && edit ? (
            <BuildingImport
              account={account}
              buildings={buildings}
              saved={saved}
              lock={setBusy}
              busy={busy}
              close={closeImport}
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
                    <Menu.Root>
                      <Menu.Trigger asChild>
                        <button type="button" className="agency-button">
                          <Upload size={15} /> Import CSV <ChevronDown size={14} />
                        </button>
                      </Menu.Trigger>
                      <Menu.Portal>
                        <Menu.Content className="account-add-menu" align="start" sideOffset={6}>
                          <Menu.Item onSelect={() => setImporting("buildings")}>
                            Import buildings
                          </Menu.Item>
                          <Menu.Item
                            disabled={!buildings.length}
                            onSelect={() => setImporting("units")}
                          >
                            {buildings.length
                              ? "Import units"
                              : "Add a building before importing units"}
                          </Menu.Item>
                        </Menu.Content>
                      </Menu.Portal>
                    </Menu.Root>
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
