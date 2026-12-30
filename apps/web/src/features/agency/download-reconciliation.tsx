"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  FileCheck2,
  Download,
  Search,
} from "lucide-react";
import type { Al3Preview } from "@openams/contracts/al3-preview";
import { useUnsaved } from "@/components/ui/question";
import { type AmsRecord, dateLabel, money, request, today } from "./model";
import type { OpportunityProps } from "./opportunities";
import { CarrierFiles, downloadOriginal } from "./carrier-files";
import { marketingPath } from "./renewal-model";
import {
  downloadIndex,
  downloadPath,
  due,
  states,
  type Placement,
} from "./download-model";
import { DownloadDecision } from "./download-decision";
import { searchFor } from "./search-text";
import { useKept } from "./list-filters";
import "./download-reconciliation.css";

type Props = OpportunityProps & { target?: string; file?: string };
type Index = ReturnType<typeof downloadIndex>;
type Preview = Al3Preview & { name: string };
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "Check the file and try again.";

function Picker({
  props,
  id,
  label,
}: {
  props: Props;
  id?: string;
  label?: string;
}) {
  return (
    <CarrierFiles
      session={props.session}
      policies={props.book.policies}
      label={label}
      changes={props.navigate}
      reconcile={(hash) => props.navigate(downloadPath(id, hash))}
    />
  );
}
function Status({ row }: { row: Placement }) {
  return (
    <span className="dr-state" data-state={row.state}>
      {states[row.state]}
    </span>
  );
}
function Queue({ props, rows }: { props: Props; rows: Placement[] }) {
  const { session, navigate } = props;
  const day = today(session.timeZone);
  const [filter, setFilter] = useKept("filter", "open");
  const [search, setSearch] = useKept("search", "");
  const finds = searchFor(search);
  const names = new Map(session.members.map((m) => [m.id, m.name]));
  const items = rows.filter((r) =>
    finds(
      r.account.data.name,
      r.binding.applicant,
      r.binding.line,
      r.binding.carrier,
      r.policy?.data.number,
      r.deal.data.title,
      names.get(r.deal.data.producerId),
    ),
  );
  const groups: [string, string, Placement[]][] = [
    ["open", "Open", items.filter((r) => r.state !== "complete")],
    [
      "held",
      "Needs attention",
      items.filter((r) => r.state === "held" || r.state === "stale"),
    ],
    ["pending", "Awaiting review", items.filter((r) => r.state === "pending")],
    ["cleared", "Cleared", items.filter((r) => r.state === "cleared")],
    ["complete", "Reconciled", items.filter((r) => r.state === "complete")],
  ];
  const visible = groups.find(([key]) => key === filter)![2];
  return (
    <>
      <header className="agency-page-header">
        <div>
          <h1>Download reconciliation</h1>
          <p>
            Compare carrier downloads with confirmed proposals and policy terms.
          </p>
        </div>
        <div className="dr-actions">
          <button
            className="agency-button"
            onClick={() => navigate("documents/changes")}
          >
            Policy changes
          </button>
          <button
            className="agency-button primary"
            onClick={() => navigate("documents/exceptions")}
          >
            Download exceptions
          </button>
          <Picker props={props} />
        </div>
      </header>
      <section className="dr-panel dr-queue">
        <div className="portal-tabs" role="group" aria-label="Show reviews">
          {groups.map(([value, label, matches]) => (
            <button
              key={value}
              aria-pressed={value === filter}
              onClick={() => setFilter(value)}
            >
              {label} <span>{matches.length}</span>
            </button>
          ))}
        </div>
        <label className="agency-search">
          <Search size={17} />
          <input
            type="search"
            value={search}
            placeholder="Account, market, policy or producer"
            aria-label="Search download reviews"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {visible.map((row) => {
          const b = row.binding;
          return (
            <button
              className="dr-item"
              key={row.deal.id}
              onClick={() => navigate(downloadPath(row.deal.id))}
            >
              <span>
                <strong>{row.account.data.name}</strong>
                <small>
                  {b.line} ·{" "}
                  {row.deal.data.renewal ? "Renewal" : "New business"}
                </small>
              </span>
              <span>
                {b.carrier}
                <small>
                  {row.policy?.data.number ||
                    "Effective " + dateLabel(b.effectiveDate)}
                </small>
              </span>
              <span>
                {money(b.premiumCents)}
                <small>Accepted premium</small>
              </span>
              <span>
                <Status row={row} />
                <small data-late={row.state !== "complete" && due(row) < day}>
                  {row.state === "complete"
                    ? "Closed"
                    : due(row) === day
                      ? "Due today"
                      : dateLabel(due(row))}{" "}
                  · {names.get(row.deal.data.producerId) || "Producer"}
                </small>
              </span>
              <ArrowRight size={16} />
            </button>
          );
        })}
        {!visible.length && (
          <div className="dr-empty">
            <FileCheck2 size={24} />
            <strong>
              {rows.length
                ? "No matching reviews"
                : "No confirmed proposals yet"}
            </strong>
            <p>
              {rows.length
                ? "Try a different filter or search."
                : "Record a written confirmation in Proposal to bind to start a review."}
            </p>
            <button
              className="agency-button"
              onClick={() => navigate("opportunities/bind")}
            >
              Open bind work
            </button>
          </div>
        )}
      </section>
    </>
  );
}

function PlacementLinks({ row, props }: { row: Placement; props: Props }) {
  const renewal = row.deal.data.renewal;
  return (
    <div className="dr-actions">
      {row.policy && (
        <button
          className="agency-button"
          onClick={() => props.open(row.policy!)}
        >
          {row.policy.data.status === "draft"
            ? "Open policy draft"
            : "Open issued policy"}
        </button>
      )}
      <button
        className="agency-button"
        onClick={() => props.navigate("opportunities/bind/" + row.deal.id)}
      >
        Proposal to bind
      </button>
      {renewal && (
        <button
          className="dr-link"
          onClick={() =>
            props.navigate(marketingPath(renewal.caseId, renewal.policyId))
          }
        >
          Renewal marketing
        </button>
      )}
    </div>
  );
}

function SavedReview({
  review: r,
  props,
}: {
  review: AmsRecord<"downloadreviews">;
  props: Props;
}) {
  const [reading, setReading] = useState(false);
  const [history, showHistory] = useState<AmsRecord<"downloadreviews">>();
  const [error, setError] = useState("");
  const event = history || r,
    d = event.data;
  const member =
    props.session.members.find((m) => m.id === event.updatedBy)?.name ||
    "Former manager";
  return (
    <section className="dr-panel">
      <div className="dr-between">
        <h2>Review record</h2>
        {r.revision > 1 && (
          <label>
            Revision{" "}
            <select
              disabled={reading}
              aria-label="Review revision"
              value={event.revision}
              onChange={async (e) => {
                const revision = Number(e.target.value);
                setError("");
                if (revision === r.revision) {
                  showHistory(undefined);
                  return;
                }
                try {
                  setReading(true);
                  const result = await request<{
                    record: AmsRecord<"downloadreviews">;
                  }>(`records/downloadreviews/${r.id}/revisions/${revision}`);
                  showHistory(result.record);
                } catch (err) {
                  setError(errorText(err));
                } finally {
                  setReading(false);
                }
              }}
            >
              {Array.from({ length: r.revision }, (_, i) => r.revision - i).map(
                (n) => (
                  <option key={n} value={n}>
                    {n}
                    {n === r.revision ? " · Current" : ""}
                  </option>
                ),
              )}
            </select>
          </label>
        )}
      </div>
      <p>
        <strong>
          {d.status === "cleared"
            ? "Cleared"
            : d.status === "held"
              ? "On hold"
              : "Withdrawn"}
        </strong>{" "}
        · {member} · {dateLabel(event.updatedAt)}
        {d.followUpOn && " · Due " + dateLabel(d.followUpOn)}
      </p>
      <p>
        File {d.sha256.slice(0, 12)} · Message {d.message} · Transaction{" "}
        {d.transaction} · {d.number} · Policy revision {d.policyRevision}
      </p>
      <p>
        {d.differences.length
          ? "Differences · " + d.differences.join(", ")
          : "No recorded differences"}{" "}
        ·{" "}
        {d.facts.premiumCents === null
          ? "Premium pending"
          : money(d.facts.premiumCents) + " reported"}
      </p>
      {history && (
        <p className="dr-alert">
          Earlier staff entry · {d.facts.carrier || "Carrier pending"} ·{" "}
          {d.facts.line || "Line pending"} · {dateLabel(d.facts.effectiveDate)}{" "}
          – {dateLabel(d.facts.expirationDate)} · Taxes{" "}
          {d.facts.taxCents === null ? "pending" : money(d.facts.taxCents)} ·{" "}
          Fees {d.facts.feeCents === null ? "pending" : money(d.facts.feeCents)}{" "}
          · Coverage {d.facts.coverage}. Selecting a revision only changes this
          history panel.
        </p>
      )}
      <p className="dr-text">{d.review}</p>
      {d.resolution && (
        <p className="dr-text">
          <strong>Resolution </strong>
          {d.resolution}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function DownloadFile({
  props,
  index,
  selected,
  hash,
}: {
  props: Props;
  index: Index;
  selected?: Placement;
  hash: string;
}) {
  const [file, load] = useState<Preview>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [transaction, choose] = useState("");
  const [target, pick] = useState("");
  const [dirty, mark] = useState(false);
  const [locked, lock] = useState(false);
  const stored = selected?.review?.data;
  const [edit, setEdit] = useState(false);
  const linked = stored?.sha256 === hash;
  const closed = selected?.state === "complete";
  useEffect(() => {
    const abort = new AbortController();
    request<Preview>(`carrier-files/${hash}/preview`, { signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted) load(data);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(errorText(e));
      });
    return () => abort.abort();
  }, [hash, attempt]);
  const entries = file?.rows || [];
  const previous = linked
    ? entries.find(
        (row) =>
          row.message === stored.message &&
          row.transaction === stored.transaction,
      )
    : undefined;
  const chosen = transaction ? entries[Number(transaction)] : previous;
  const existing =
    chosen &&
    index.rows.find(
      (r) =>
        r.deal.id !== selected?.deal.id &&
        r.review?.data.sha256 === hash &&
        r.review.data.message === chosen.message &&
        r.review.data.transaction === chosen.transaction,
    );
  const choices =
    chosen?.number && !existing && !closed
      ? index.options(chosen.number, selected)
      : [];
  const prior =
    previous && previous === chosen && selected?.policy
      ? { placement: selected, policy: selected.policy }
      : undefined;
  const option = target ? choices[Number(target)] : prior;
  const amend = !!prior && option?.placement.deal.id === selected?.deal.id;
  const { leave, question } = useUnsaved("Discard unsaved download review changes?", dirty);
  const content = chosen && option && (
    <DownloadDecision
      key={`${option.placement.deal.version}/${option.policy.version}/${chosen.message}/${chosen.transaction}/${edit}`}
      row={option.placement}
      policy={option.policy}
      source={{
        sha256: hash,
        message: chosen.message,
        transaction: chosen.transaction,
      }}
      props={props}
      previous={amend ? stored : undefined}
      readOnly={!!amend && !edit}
      dirty={mark}
      lock={lock}
      change={closed ? undefined : () => setEdit(true)}
    />
  );
  return (
    <>
      <section className="dr-panel">
        <div className="dr-between">
          <div>
            <h2>
              {file ? (
                <bdi>{file.name}</bdi>
              ) : error ? (
                "Download unavailable"
              ) : (
                "Checking download…"
              )}
            </h2>
            <p title={hash}>
              SHA-256 · {hash.slice(0, 12)}
              {file &&
                ` · ${entries.length} transaction${entries.length === 1 ? "" : "s"}`}
            </p>
          </div>
          <div className="dr-actions">
            {file && (
              <button
                className="dr-link"
                onClick={() =>
                  void downloadOriginal({
                    name: file.name,
                    sha256: hash,
                  }).catch((e) => setError(errorText(e)))
                }
              >
                <Download size={14} />
                Original
              </button>
            )}
            {!closed && !locked && !dirty && (
              <Picker
                props={props}
                id={selected?.deal.id}
                label="Choose another file"
              />
            )}
          </div>
        </div>
        {error && (
          <div role="alert">
            {error}{" "}
            <button
              className="dr-link"
              onClick={() => {
                setError("");
                retry((n) => n + 1);
              }}
            >
              Retry
            </button>
          </div>
        )}
        {file && (
          <div className="dr-selects">
            <label className="agency-field">
              <span>Download transaction</span>
              <select
                disabled={locked || closed}
                value={chosen ? String(entries.indexOf(chosen)) : ""}
                onChange={(e) => {
                  const next = e.target.value;
                  leave(() => {
                    choose(next);
                    pick("");
                    mark(false);
                    setEdit(false);
                  });
                }}
              >
                <option disabled value="">
                  Select message and policy number
                </option>
                {entries.map((r, i) => (
                  <option key={i} value={i} disabled={!r.number}>
                    M{r.message} · T{r.transaction} · {r.number || r.issue}
                  </option>
                ))}
              </select>
            </label>
            {existing && (
              <div>
                <p>
                  {existing.account.data.name} · {states[existing.state]}
                </p>
                <button
                  className="dr-link"
                  onClick={() => props.navigate(downloadPath(existing.deal.id))}
                >
                  Open existing review
                </button>
              </div>
            )}
            {chosen && !existing && (
              <label className="agency-field">
                <span>Confirmed proposal and policy</span>
                {prior ? (
                  <strong>
                    {prior.placement.account.data.name} ·{" "}
                    {prior.policy.data.number} · {prior.policy.data.carrier}
                  </strong>
                ) : (
                  <select
                    disabled={locked}
                    value={target}
                    onChange={(e) => {
                      const next = e.target.value;
                      leave(() => {
                        pick(next);
                        mark(false);
                      });
                    }}
                  >
                    <option value="">
                      {choices.length
                        ? "Verify the insured and select a term"
                        : "No eligible term"}
                    </option>
                    {choices.map(({ policy, placement }, i) => (
                      <option key={policy.id + placement.deal.id} value={i}>
                        {placement.account.data.name} ·{" "}
                        {dateLabel(policy.data.effectiveDate)} ·{" "}
                        {policy.data.status}
                        {choices.length > 1 &&
                          ` · ${policy.data.line} · ${policy.data.carrier} · ${placement.deal.data.title}`}
                      </option>
                    ))}
                  </select>
                )}
              </label>
            )}
          </div>
        )}
        {file && !entries.some((r) => r.number) && (
          <p role="alert">
            No transaction with a supported policy number. Check the original
            separately.
          </p>
        )}
        {chosen && !choices.length && !prior && !existing && (
          <p className="dr-alert">
            No matching draft or issued term with a confirmed proposal. Verify
            the number on the original. For a renewal, create or check the
            linked replacement draft first.
          </p>
        )}
        {!chosen && file && (
          <p>
            Only policy numbers and transaction positions are read from AL3. Use
            the original to verify a renewal or new-business issuance. Handle
            endorsements, cancellations and renewals without a proposal under
            Policy changes.
          </p>
        )}
        {choices.length > 1 && !option && !prior && (
          <p className="dr-alert">
            Multiple matches. Confirm the insured, term and market on the
            original before choosing.
          </p>
        )}
      </section>
      {content}
      {question}
    </>
  );
}

export function DownloadReconciliation(props: Props) {
  const index = useMemo(() => downloadIndex(props.book), [props.book]);
  const { target, file, navigate } = props;
  const row =
    target && target !== "file"
      ? index.rows.find((r) => r.deal.id === target)
      : undefined;
  const hash = file || row?.review?.data.sha256;
  const valid =
    (!target || row || (target === "file" && file)) &&
    (!hash || /^[a-f0-9]{64}$/.test(hash));
  return (
    <section aria-label="Download reconciliation" className="dr">
      <button
        className="dr-link"
        onClick={() => navigate(target ? downloadPath() : "documents")}
      >
        <ArrowLeft size={15} />
        {target ? "Download reconciliation" : "Documents"}
      </button>
      {!valid ? (
        <p role="alert">
          This review is unavailable. Refresh agency records or return to the
          queue.
        </p>
      ) : !target ? (
        <Queue rows={index.rows} props={props} />
      ) : (
        <>
          <header className="agency-page-header">
            <div>
              <h1>{row?.account.data.name || "Reconcile download"}</h1>
              <p>
                {row
                  ? row.deal.data.title +
                    " · " +
                    row.binding.carrier +
                    " · " +
                    money(row.binding.premiumCents)
                  : "Choose a transaction and verify its policy before comparing terms."}
              </p>
            </div>
            {row && <Status row={row} />}
          </header>
          {row && <PlacementLinks row={row} props={props} />}
          {row?.state === "stale" && (
            <p className="dr-alert">
              The policy or applicant changed after clearance. Recheck the
              latest records before proceeding.
            </p>
          )}
          {row?.review && (
            <SavedReview
              key={row.review.version}
              review={row.review}
              props={props}
            />
          )}
          {row &&
            (
              props.book.downloadreviews as
                AmsRecord<"downloadreviews">[] | undefined
            )
              ?.filter(
                (r) =>
                  r.data.opportunityId === row.deal.id &&
                  r.data.status === "released",
              )
              .map((r) => (
                <details key={r.version} className="dr-panel">
                  <summary>
                    Withdrawn review · {r.data.number} ·{" "}
                    {dateLabel(r.updatedAt)}
                  </summary>
                  <SavedReview review={r} props={props} />
                </details>
              ))}
          {hash &&
          (!file ||
            row?.state !== "complete" ||
            file === row?.review?.data.sha256) ? (
            <DownloadFile
              key={hash + (row?.deal.version || "")}
              props={props}
              index={index}
              selected={row}
              hash={hash}
            />
          ) : (
            <section className="dr-panel">
              <h2>Choose the carrier original</h2>
              <p>
                Open the inbox to select a completed export or upload a copy.
                Choose Reconcile download beside the AL3 file.
              </p>
              <div>
                <Picker props={props} id={row?.deal.id} />
              </div>
            </section>
          )}
        </>
      )}
    </section>
  );
}
