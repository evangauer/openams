"use client";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  FileCheck2,
  Search,
  RefreshCw,
} from "lucide-react";
import { termHeader } from "@openams/contracts";
import type { OpportunityProps } from "./opportunities";
import { dateLabel, human, money, today, request } from "./model";
import { useAccountCommand } from "./account-command";
import { CarrierFiles, saveCarrierFile } from "./carrier-files";
import {
  amount,
  attention,
  changeRows,
  changePath,
  outdated,
  prioritize,
  readyGroups,
  states,
  summary,
  type Batch,
  type Entry,
} from "./carrier-change-model";
import { OpenFiles } from "./change-inbox";
import { FileOneDocument } from "./file-documents";
import { ReadyChanges } from "./change-ready";
import { DownloadRulesButton } from "./download-rules";
import { increaseThreshold } from "./premium-comparison";
import { useRowWindow } from "./row-window";
import { ChangeSource, message, Original } from "./change-source";
import { ChangeDetail, type Run } from "./change-detail";
import { searchFor } from "./search-text";
import { useKept } from "./list-filters";
import "./download-reconciliation.css";
import "./carrier-changes.css";

type Props = OpportunityProps & {
  target?: string;
  file?: string;
  refresh: () => Promise<void>;
  /** Called when the person leaves the page. */
  left: () => void;
};

function Rows({
  props,
  rows: unsorted,
  run,
  locked,
  historical = false,
}: {
  props: Props;
  rows: Entry[];
  run?: Run;
  locked: boolean;
  historical?: boolean;
}) {
  const rows = useMemo(() => [...unsorted].sort(prioritize), [unsorted]);
  const [filter, changeFilter] = useKept("filter", run ? "all" : "attention");
  const [search, setSearch] = useKept("search", "");
  const [kind, changeKind] = useKept("kind", "");
  const [open, expand] = useState(() =>
    run && props.file
      ? rows.find((r) => r.index + 1 === Number(props.file))?.key
      : undefined,
  );
  const day = today(props.session.timeZone);
  const ready = useMemo(
    () =>
      new Set(
        historical
          ? []
          : readyGroups(rows, day, increaseThreshold(props.book)).flatMap(
              (group) => group.rows.map(({ entry }) => entry.key),
            ),
      ),
    [rows, day, props.book, historical],
  );
  const finds = searchFor(search);
  const found = rows.filter(
    ({ row, batch, account }) =>
      (!kind || row.fact.kind === kind) &&
      finds(
        row.fact.reference,
        row.fact.number,
        row.fact.carrier,
        account?.data.name,
        batch.data.name,
      ),
  );
  const groups: [string, string, Entry[]][] = [
    [
      "attention",
      "Needs attention",
      found.filter((r) => attention(r) && !ready.has(r.key)),
    ],
    ["ready", "Ready to record", found.filter((r) => ready.has(r.key))],
    ["held", "On hold", found.filter((r) => r.state === "held")],
    ["matched", "Matched", found.filter((r) => r.state === "matched")],
    ["rule", "Recorded by rule", found.filter((r) => r.row.recording?.rule)],
    ["closed", "Closed", found.filter((r) => r.state === "dismissed")],
    ["all", "All", found],
  ];
  const entries = groups.find(([key]) => key === filter)![2];
  const { shown, more } = useRowWindow(entries);
  return (
    <section className="dr-panel">
      <div className="portal-tabs" role="group" aria-label="Show changes">
        {groups
          .filter(([key, , items]) => key !== "rule" || items.length || filter === key)
          .map(([key, label, items]) => (
          <button
            key={key}
            onClick={() => changeFilter(key)}
            aria-pressed={filter === key}
          >
            {label} <span>{items.length}</span>
          </button>
        ))}
      </div>
      <div className="dr-between">
        <label className="agency-search">
          <Search size={17} />
          <input
            placeholder="Policy, account, file or reference"
            type="search"
            aria-label="Search carrier changes"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select
          value={kind}
          aria-label="Filter by transaction type"
          onChange={(e) => changeKind(e.target.value)}
        >
          <option value="">All types</option>
          <option value="cancellation">Cancellations</option>
          <option value="endorsement">Endorsements</option>
          <option value="new_business">New business</option>
          <option value="reinstatement">Reinstatements</option>
          <option value="renewal">Renewals</option>
        </select>
      </div>
      <div className="cc-items">
        {shown.map((entry) => {
          const { key, row, account, state, due } = entry;
          const { fact } = row;
          const active = key === open;
          return (
            <div key={key}>
              <button
                className="dr-item cc-row"
                aria-expanded={active}
                onClick={() => expand(active ? undefined : key)}
              >
                <span>
                  <strong>{fact.number}</strong>
                  <small>{account?.data.name || fact.carrier}</small>
                </span>
                <span>
                  {human(fact.kind)}
                  <small>
                    {fact.reference} · {dateLabel(fact.effectiveDate)}
                  </small>
                </span>
                <span className="cc-outcome">
                  {amount(fact) !== null ? money(amount(fact)!) : "—"}
                  <small>
                    {state === "stale"
                      ? "Policy records changed"
                      : summary(row)}
                  </small>
                </span>
                <span>
                  <span
                    className="dr-state"
                    data-state={
                      state === "matched"
                        ? "complete"
                        : state === "dismissed"
                          ? "closed"
                          : "held"
                    }
                  >
                    {states[state]}
                  </span>
                  {row.recording && !due && (
                    <small>
                      {row.recording.rule
                        ? "Recorded by rule"
                        : "Recorded from this file"}
                    </small>
                  )}
                  {due && (
                    <small data-late={day > due}>
                      {due === day ? "Due today" : "Due " + dateLabel(due)}
                    </small>
                  )}
                </span>
                <ChevronDown size={16} />
              </button>
              {active && (
                <ChangeDetail
                  entry={entry}
                  props={props}
                  run={run}
                  locked={locked}
                  historical={historical}
                />
              )}
            </div>
          );
        })}
      </div>
      {more}
      {!entries.length && (
        <div className="dr-empty">
          <FileCheck2 size={26} />
          <strong>
            {rows.length
              ? "No changes in this view"
              : "No change files reconciled yet"}
          </strong>
          <p>
            {rows.length
              ? filter === "attention"
                ? "Nothing is in doubt. Choose All to see every change."
                : "Choose All or adjust the filters."
              : "Choose a .changes.csv in Carrier files, or enter a change from a stored AL3 transaction."}
          </p>
        </div>
      )}
    </section>
  );
}

function BatchRecord({
  props,
  batch,
  run,
  locked,
  recording,
}: {
  props: Props;
  batch: Batch;
  run: Run;
  locked: boolean;
  recording: (on: boolean) => void;
}) {
  const [history, setHistory] = useState<Batch>();
  const [loading, wait] = useState(false);
  const [error, setError] = useState("");
  const shown = history || batch;
  const rows = useMemo(
    () => changeRows(props.book, [shown], !!history),
    [props.book, shown, history],
  );
  async function read(n: number) {
    setError("");
    if (n === batch.revision) {
      setHistory(undefined);
      return;
    }
    wait(true);
    try {
      setHistory(
        (
          await request<{ record: Batch }>(
            `records/carrierchanges/${batch.id}/revisions/${n}`,
          )
        ).record,
      );
    } catch (e) {
      setError(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <section className="dr-panel">
        <div className="dr-between">
          <div>
            <h2>
              <bdi>{shown.data.name}</bdi>
            </h2>
            <small title={shown.data.sha256}>
              Checked {dateLabel(shown.updatedAt)} · SHA-256{" "}
              {shown.data.sha256.slice(0, 12)}
            </small>
          </div>
          <div className="dr-actions">
            <Original name={shown.data.name} sha256={shown.data.sha256} />
            {batch.revision > 1 && (
              <select
                aria-label="Reconciliation revision"
                disabled={loading || locked}
                value={shown.revision}
                onChange={(e) => void read(Number(e.target.value))}
              >
                {Array.from(
                  { length: batch.revision },
                  (_, i) => batch.revision - i,
                ).map((n) => (
                  <option key={n} value={n}>
                    Revision {n}
                    {n === batch.revision ? " · Current" : ""}
                  </option>
                ))}
              </select>
            )}
            {!history && (
              <button
                disabled={locked || loading}
                className="agency-button"
                onClick={() => run()}
              >
                <RefreshCw size={15} />
                Recheck file
              </button>
            )}
          </div>
        </div>
        {history && (
          <p className="dr-alert">
            Earlier review · Read only. Select the current revision to take
            action.
          </p>
        )}
        {!!shown.data.unread?.length && (
          <div className="dr-alert">
            <strong>
              {shown.data.unread.length}{" "}
              {shown.data.unread.length === 1 ? "row was" : "rows were"} not
              read and not checked
            </strong>
            {shown.data.unread.map(({ line, number, problem }) => (
              <div key={line}>
                Row {line}
                {number && (
                  <>
                    {" "}
                    · <bdi>{number}</bdi>
                  </>
                )}{" "}
                · {problem}
              </div>
            ))}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
      {!history && rows.length > 1 && (
        <ReadyChanges
          {...props}
          entries={rows}
          locked={locked || loading}
          busy={recording}
        />
      )}
      <Rows
        props={props}
        rows={rows}
        locked={locked || loading}
        run={run}
        historical={!!history}
      />
    </>
  );
}

export function CarrierChanges(props: Props) {
  const { target, file, navigate, session, book, left } = props;
  useEffect(() => left, [left]);
  const al3 = target === "al3";
  const document = target === "document";
  const hash = al3 || document ? file : target;
  const batches = (book.carrierchanges || []) as Batch[];
  const batch = batches.find((b) => b.data.sha256 === hash);
  const mutation = useAccountCommand(props.saved);
  const [recording, setRecording] = useState(false);
  const locked = mutation.busy || mutation.uncertain || recording;
  const [inbox, refresh] = useState(0);
  const [loading, load] = useState(false);
  const [status, report] = useState("");
  const rows = useMemo(
    () => (target ? [] : changeRows(book, batches)),
    [target, book, batches],
  );
  const old = useMemo(() => outdated(rows), [rows]);
  const check = (
    sha256: string,
    decision?: Parameters<Run>[0],
    prior: Batch | undefined = batch,
  ) =>
    mutation.run(() => ({
      id: crypto.randomUUID(),
      kind: "carrierchanges",
      action: "carrier.reconcile",
      recordId: prior?.id,
      expectedVersion: prior?.version,
      data: { sha256, decision },
      reason: "",
    }));
  const run: Run = (decision) => {
    if (hash && !al3 && !locked) void check(hash, decision);
  };
  // New downloads are read, checked and recorded without this page.
  async function reload() {
    load(true);
    report("");
    await props.refresh().finally(() => load(false));
    refresh((n) => n + 1);
  }
  async function recheck() {
    setRecording(true);
    try {
      for (const [i, file] of old.entries()) {
        report(`Checking ${i + 1} of ${old.length} · ${file.data.name}`);
        if (!(await check(file.data.sha256, undefined, file))) {
          report(`Stopped at ${file.data.name}. Earlier checks are saved.`);
          return;
        }
      }
      report(
        `Checked ${old.length} ${old.length === 1 ? "file" : "files"} against the latest policies.`,
      );
    } finally {
      setRecording(false);
    }
  }
  const picker = (
    <CarrierFiles
      session={session}
      policies={book.policies}
      changes={navigate}
      received={() => refresh((n) => n + 1)}
      reconcile={(id) => navigate("documents/reconcile/file/" + id)}
    />
  );
  return (
    <section className="dr cc" aria-label="Carrier change reconciliation">
      <button
        className="dr-link"
        disabled={locked}
        onClick={() => navigate(target ? changePath() : "documents/reconcile")}
      >
        <ArrowLeft size={15} />
        {target ? "All carrier changes" : "Download reconciliation"}
      </button>
      <header className="agency-page-header">
        <div>
          <h1>Policy changes from carrier files</h1>
          <p>
            New business, renewals, endorsements, cancellations and
            reinstatements are checked against the policies. A policy changes
            when a person records the change here, or by a rule your agency
            turned on. Nothing is sent to the carrier and no money moves.
          </p>
        </div>
        {!locked && (
          <div className="dr-actions">
            {!target && (
              <button
                className="agency-button"
                onClick={() =>
                  saveCarrierFile(
                    new Blob([termHeader + "\r\n"], { type: "text/csv" }),
                    "template.changes.csv",
                  )
                }
              >
                Download template
              </button>
            )}
            {!target && (
              <button
                className="agency-button"
                disabled={loading}
                onClick={() => void reload()}
              >
                <RefreshCw size={15} /> {loading ? "Refreshing…" : "Refresh"}
              </button>
            )}
            {!target && (
              <DownloadRulesButton
                book={book}
                saved={props.saved}
                disabled={loading}
              />
            )}
            <button
              className="agency-button"
              onClick={() => navigate("documents/exceptions")}
            >
              Download exceptions
            </button>
            {picker}
          </div>
        )}
      </header>
      {mutation.busy && target && (
        <p role="status">Checking the original and policy history…</p>
      )}
      {mutation.error && (
        <div role="alert">
          {mutation.error}
          {mutation.uncertain && (
            <button
              disabled={mutation.busy}
              className="dr-link"
              onClick={() => void mutation.retry()}
            >
              Retry same save
            </button>
          )}
        </div>
      )}
      {status && <p role="status">{status}</p>}
      {!target ? (
        <>
          <OpenFiles
            key={inbox}
            book={book}
            saved={props.saved}
            batches={batches}
            navigate={navigate}
            check={check}
            locked={locked}
          />
          {!!old.length && !recording && (
            <section className="dr-panel" aria-label="Policies changed">
              <div className="dr-between">
                <p>
                  {old.length === 1
                    ? "1 file was checked before one of its policies changed."
                    : `${old.length} files were checked before some of their policies changed.`}{" "}
                  Check again to see what is left to record.
                </p>
                <button
                  type="button"
                  className="agency-button"
                  disabled={locked}
                  onClick={() => void recheck()}
                >
                  <RefreshCw size={15} /> Check again
                </button>
              </div>
            </section>
          )}
          <ReadyChanges
            {...props}
            entries={rows}
            locked={locked}
            busy={setRecording}
          />
          <Rows props={props} rows={rows} locked={locked} />
        </>
      ) : !hash || !/^[a-f0-9]{64}$/.test(hash) ? (
        <p role="alert">Select a valid carrier file.</p>
      ) : document ? (
        <FileOneDocument
          key={hash}
          hash={hash}
          book={book}
          saved={props.saved}
          open={props.open}
        />
      ) : batch && !al3 ? (
        <BatchRecord
          props={props}
          key={batch.id}
          batch={batch}
          locked={locked}
          run={run}
          recording={setRecording}
        />
      ) : (
        <ChangeSource
          hash={hash}
          al3={al3}
          refresh={props.refresh}
          navigate={navigate}
          locked={locked}
          run={() => run()}
        />
      )}
    </section>
  );
}
