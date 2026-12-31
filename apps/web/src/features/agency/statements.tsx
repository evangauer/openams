"use client";
import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { AmsStatementSchema } from "@openams/contracts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormError } from "@/components/ui/form-error";
import { chooseAgain } from "./file-box";
import { dateLabel, human, money, today, type AmsRecord } from "./model";
import { rowsTotal } from "./statement-model";
import { useRowWindow } from "./row-window";
import {
  parseStatementCsv,
  statementTemplate,
  inspectStatementCsv,
  statementColumns,
  columnLabels,
  splitStatement,
  STATEMENT_FILE_BYTES,
  type StatementMapping,
  type StatementDateFormat,
} from "./statement-csv";
import { useAccountCommand } from "./account-command";
type Statement = AmsRecord<"statements">;
export function StatementImport({
  close,
  saved,
  timeZone,
}: {
  close: () => void;
  saved: (records: AmsRecord[]) => void;
  timeZone?: string;
}) {
  const [carrier, setCarrier] = useState("");
  const [reference, setReference] = useState("");
  const [date, setDate] = useState(today(timeZone));
  const [file, setFile] = useState<File | null>(null);
  // A long file is saved as several statements.
  const [preview, setPreview] = useState<Statement["data"][] | null>(null);
  const [done, setDone] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mutation = useAccountCommand(saved);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<StatementMapping | null>(null);
  const [dateFormat, setDateFormat] = useState<StatementDateFormat>("iso");
  const fileRead = useRef(0);
  const rows = preview?.flatMap((part) => part.rows) ?? [];
  const shown = useRowWindow(rows, "statement");
  async function selectFile(selected: File | null) {
    const version = ++fileRead.current;
    setFile(selected);
    setHeaders([]);
    setMapping(null);
    setError("");
    if (!selected) return;
    setBusy(true);
    try {
      if (selected.size > STATEMENT_FILE_BYTES)
        throw new Error("Choose a CSV under 2 MB.");
      const info = inspectStatementCsv(await selected.text());
      if (version === fileRead.current) {
        setHeaders(info.headers);
        setMapping(info.mapping);
      }
    } catch (failure) {
      if (version === fileRead.current)
        setError(
          failure instanceof Error ? failure.message : "Cannot read file.",
        );
    } finally {
      if (version === fileRead.current) setBusy(false);
    }
  }
  async function review() {
    setError("");
    setBusy(true);
    try {
      if (!file || !mapping || file.size > STATEMENT_FILE_BYTES)
        throw new Error("Choose a CSV under 2 MB.");
      const bytes = await file.arrayBuffer();
      const hash = [
        ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      ]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      const rows = parseStatementCsv(new TextDecoder().decode(bytes), {
        mapping,
        dateFormat,
      });
      const statements = splitStatement(reference.trim(), rows).map((part) => {
        const parsed = AmsStatementSchema.safeParse({
          carrier,
          statementDate: date,
          sourceName: file.name,
          sourceSha256: hash,
          ...part,
          notes: `CSV date format: ${dateFormat}. Reviewed column mapping: ${statementColumns.map((key) => `${columnLabels[key]} = ${mapping[key] || "not supplied"}`).join("; ")}.`,
        });
        if (!parsed.success)
          throw new Error(
            parsed.error.issues
              .map((issue) => `${issue.path.join(" ")}: ${issue.message}`)
              .slice(0, 3)
              .join(" · "),
          );
        return parsed.data;
      });
      setDone(0);
      setPreview(statements);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cannot read statement.");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!preview) return;
    for (let next = done; next < preview.length; next += 1) {
      const ok = await mutation.run(() => ({
        id: crypto.randomUUID(),
        kind: "statements",
        action: "create",
        data: preview[next],
        reason:
          "Imported carrier statement for review; source fingerprint and column mapping preserved.",
      }));
      if (!ok) return;
      setDone(next + 1);
    }
    close();
  }
  function download() {
    const url = URL.createObjectURL(
      new Blob([statementTemplate], { type: "text/csv" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "direct-bill-statement-template.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy && !mutation.busy && !mutation.uncertain) close();
      }}
    >
      <DialogContent data-brand="openams" className="agency-dialog">
        <DialogHeader>
          <DialogTitle>Review a carrier statement</DialogTitle>
          <DialogDescription>
            Import the carrier’s actual transactions, then match and post them
            against expected direct-bill commissions.
          </DialogDescription>
        </DialogHeader>
        <fieldset
          disabled={busy || mutation.busy || mutation.uncertain || !!preview}
          className="agency-form-grid"
        >
          <label className="agency-field">
            <span>Writing carrier</span>
            <input
              aria-label="Statement carrier"
              value={carrier}
              onChange={(e) => setCarrier(e.target.value)}
            />
          </label>
          <label className="agency-field">
            <span>Unique statement / batch reference</span>
            <input
              aria-label="Statement reference"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </label>
          <label className="agency-field">
            <span>Statement date</span>
            <input
              type="date"
              aria-label="Statement date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <label className="agency-field">
            <span>Statement CSV</span>
            <input
              type="file"
              accept=".csv"
              aria-label="Statement CSV"
              onClick={chooseAgain}
              onChange={(e) => void selectFile(e.target.files?.[0] || null)}
            />
          </label>
          {mapping && (
            <>
              <label className="agency-field">
                <span>Dates in this file</span>
                <select
                  aria-label="Statement date format"
                  value={dateFormat}
                  onChange={(e) =>
                    setDateFormat(e.target.value as StatementDateFormat)
                  }
                >
                  <option value="iso">YYYY-MM-DD</option>
                  <option value="us">MM/DD/YYYY</option>
                  <option value="day_first">DD/MM/YYYY</option>
                </select>
              </label>
              <div className="agency-field agency-span">
                <strong>Review column mapping</strong>
                <p>
                  Policy number, term effective date, and paid commission are
                  required. Missing transaction details need explicit review
                  when matching. Rows without a paid date use the statement
                  date.
                </p>
              </div>
              {statementColumns.map((key) => (
                <label className="agency-field" key={key}>
                  <span>
                    {columnLabels[key]}
                    {["policy_number", "effective_date", "commission"].includes(
                      key,
                    )
                      ? " *"
                      : ""}
                  </span>
                  <select
                    aria-label={`Map ${columnLabels[key].toLowerCase()}`}
                    value={mapping[key]}
                    onChange={(e) =>
                      setMapping(
                        (previous) =>
                          previous && { ...previous, [key]: e.target.value },
                      )
                    }
                  >
                    <option value="">Not supplied</option>
                    {headers.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </>
          )}
          <button type="button" className="agency-button" onClick={download}>
            Download statement template
          </button>
        </fieldset>
        {preview && (
          <div className="agency-import-review">
            <div className="agency-import-totals">
              <strong>
                {rows.length.toLocaleString("en-US")} transactions
              </strong>
              <span>{money(rowsTotal(rows))} statement commission</span>
            </div>
            <div className="agency-import-rows">
              {shown.shown.map((row) => (
                <div key={row.id}>
                  <strong>{row.policyNumber}</strong>
                  <span>
                    {row.transaction
                      ? human(row.transaction)
                      : "Transaction type not supplied"}{" "}
                    ·{" "}
                    {row.premiumCents == null
                      ? "Premium not supplied"
                      : `${money(row.premiumCents)} premium`}
                    · {money(row.commissionCents)} commission · Paid{" "}
                    {dateLabel(row.paidDate || date)}
                  </span>
                </div>
              ))}
              {shown.more}
            </div>
            <p>
              Compare the total with the statement.{" "}
              {preview.length > 1 &&
                `It is saved as ${preview.length} statements of up to ${preview[0].rows.length} rows. `}
              No commission is posted during import. Every row starts unmatched.
            </p>
            {done > 0 && (
              <p role="status">
                {done} of {preview.length} saved.
              </p>
            )}
          </div>
        )}
        <FormError message={error || mutation.error} />
        <footer className="agency-form-footer">
          <button
            className="agency-button"
            onClick={() => (preview ? setPreview(null) : close())}
            disabled={busy || mutation.busy || mutation.uncertain || done > 0}
          >
            {preview ? "Back to file" : "Cancel"}
          </button>
          {!preview ? (
            <button
              className="agency-button primary"
              onClick={() => void review()}
              disabled={!mapping || busy}
            >
              Review rows
            </button>
          ) : (
            <button
              className="agency-button primary"
              onClick={() => void save()}
              disabled={busy || mutation.busy}
            >
              <Upload size={15} />
              {mutation.busy
                ? "Saving…"
                : mutation.uncertain
                  ? "Retry same import"
                  : done
                    ? "Save the rest"
                    : "Save statement for matching"}
            </button>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
