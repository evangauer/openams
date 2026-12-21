"use client";
import { useMemo, useState } from "react";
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
  prioritize,
  states,
  summary,
  type Batch,
  type Entry,
} from "./carrier-change-model";
import { NewFiles } from "./change-inbox";
import { ChangeSource, message, Original } from "./change-source";
import { ChangeDetail, type Run } from "./change-detail";
import "./download-reconciliation.css";
import "./carrier-changes.css";

type Props = OpportunityProps & { target?: string; file?: string };

function Rows({
  props,
  batches,
  run,
  locked,
  historical = false,
}: {
  props: Props;
  batches: Batch[];
  run?: Run;
  locked: boolean;
  historical?: boolean;
}) {
  const rows = useMemo(
    () => changeRows(props.book, batches, historical).sort(prioritize),
    [props.book, batches, historical],
  );
  const [filter, changeFilter] = useState(run ? "all" : "attention");
  const [search, setSearch] = useState("");
  const [kind, changeKind] = useState("");
  const [open, expand] = useState(() =>
    run && props.file
      ? rows.find((r) => r.index + 1 === Number(props.file))?.key
      : undefined,
  );
  const day = today(props.session.timeZone);
  const found = rows.filter(
    ({ row, batch, account }) =>
      (!kind || row.fact.kind === kind) &&
      [
        row.fact.reference,
        row.fact.number,
        row.fact.carrier,
        account?.data.name,
        batch.data.name,
      ].some((v) => v?.toLowerCase().includes(search.toLowerCase().trim())),
  );
  const groups: [string, string, Entry[]][] = [
    ["attention", "Needs attention", found.filter(attention)],
    ["held", "On hold", found.filter((r) => r.state === "held")],
    ["matched", "Matched", found.filter((r) => r.state === "matched")],
    ["closed", "Closed", found.filter((r) => r.state === "dismissed")],
    ["all", "All", found],
  ];
  const entries = groups.find(([key]) => key === filter)![2];
  return (
    <section className="dr-panel">
      <div className="dr-actions dr-filters">
        {groups.map(([key, label, items]) => (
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
        <label className="dr-search">
          <Search size={16} />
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
        {entries.map((entry) => {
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
              ? "Choose All or adjust the filters."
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
}: {
  props: Props;
  batch: Batch;
  run: Run;
  locked: boolean;
}) {
  const [history, setHistory] = useState<Batch>();
  const [loading, wait] = useState(false);
  const [error, setError] = useState("");
  const shown = history || batch;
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
        {error && <p role="alert">{error}</p>}
      </section>
      <Rows
        props={props}
        batches={[shown]}
        locked={locked || loading}
        run={run}
        historical={!!history}
      />
    </>
  );
}

export function CarrierChanges(props: Props) {
  const { target, file, navigate, session, book } = props;
  const al3 = target === "al3";
  const hash = al3 ? file : target;
  const batches = (book.carrierchanges || []) as Batch[];
  const batch = batches.find((b) => b.data.sha256 === hash);
  const mutation = useAccountCommand(props.saved);
  const locked = mutation.busy || mutation.uncertain;
  const [inbox, refresh] = useState(0);
  const check = (sha256: string, decision?: Parameters<Run>[0]) =>
    mutation.run(() => ({
      id: crypto.randomUUID(),
      kind: "carrierchanges",
      action: "carrier.reconcile",
      recordId: batch?.id,
      expectedVersion: batch?.version,
      data: { sha256, decision },
      reason: "",
    }));
  const run: Run = (decision) => {
    if (hash && !al3 && !locked) void check(hash, decision);
  };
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
            Check new business, renewals, endorsements, cancellations and
            reinstatements against the policies.
            A policy changes only when you review a row and choose to record it.
            Nothing is sent to the carrier and no money moves.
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
                onClick={() => refresh((n) => n + 1)}
              >
                <RefreshCw size={15} /> Refresh files
              </button>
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
      {!target ? (
        <>
          <NewFiles
            key={inbox}
            batches={batches}
            navigate={navigate}
            check={check}
            locked={locked}
          />
          <Rows props={props} batches={batches} locked={locked} />
        </>
      ) : !hash || !/^[a-f0-9]{64}$/.test(hash) ? (
        <p role="alert">Select a valid carrier file.</p>
      ) : batch && !al3 ? (
        <BatchRecord
          props={props}
          key={batch.id}
          batch={batch}
          locked={locked}
          run={run}
        />
      ) : (
        <ChangeSource
          hash={hash}
          al3={al3}
          navigate={navigate}
          locked={locked}
          run={() => run()}
        />
      )}
    </section>
  );
}
