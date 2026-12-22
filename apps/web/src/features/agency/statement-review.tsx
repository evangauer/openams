"use client";
import { useMemo, useRef, useState } from "react";
import { STATEMENT_SET } from "@openams/contracts";
import { Check, CheckCheck } from "lucide-react";
import { useAccountCommand } from "./account-command";
import { dateLabel, human, money, type AmsRecord, type Book } from "./model";
import { useRowWindow } from "./row-window";
import {
  fitsRemaining,
  reviewStatement,
  rowsTotal,
  type Comparison,
  type ReviewedRow,
} from "./statement-model";
import "./financials.css";

type Statement = AmsRecord<"statements">;
/** What a person decides for one row, as the API takes it. */
interface Decision {
  rowId: string;
  commissionId?: string | null;
  expectedCommissionVersion?: string;
  reviewedMissingFields?: boolean;
  accepted?: boolean;
  addToPolicyId?: string;
  withoutPolicy?: boolean;
}
const FILTERS = {
  all: "All rows",
  agrees: "Agree",
  look: "To look at",
  matched: "Matched",
  posted: "Posted",
};
type Filter = keyof typeof FILTERS;
const groupOf = ({ row, fit }: ReviewedRow): Filter =>
  row.status === "unmatched"
    ? fit === "agrees"
      ? "agrees"
      : "look"
    : row.status;
const chosen = ({ commission }: Comparison) => ({
  commissionId: commission.id,
  expectedCommissionVersion: commission.version,
});
const sets = <T,>(items: T[]) =>
  Array.from({ length: Math.ceil(items.length / STATEMENT_SET) }, (_, index) =>
    items.slice(index * STATEMENT_SET, (index + 1) * STATEMENT_SET),
  );

export function StatementReview({
  record,
  book,
  canWrite,
  day,
  saved,
}: {
  record: Statement;
  book: Book;
  canWrite: boolean;
  day: string;
  saved: (records: AmsRecord[]) => void;
}) {
  const rows = useMemo(() => reviewStatement(record, book), [record, book]);
  const [filter, setFilter] = useState<Filter>("all");
  const [basis, setBasis] = useState("");
  const [progress, setProgress] = useState("");
  const { data } = record;
  const [date, setDate] = useState(() => {
    const paid = data.rows.map((row) => row.paidDate ?? data.statementDate);
    const last = paid.sort().at(-1)!;
    return last > day ? day : last;
  });
  // Sets are saved one after the other, each against the statement the last one left.
  const latest = useRef(record);
  const mutation = useAccountCommand((records) => {
    latest.current =
      (records.find((r) => r.kind === "statements" && r.id === record.id) as
        | Statement
        | undefined) ?? latest.current;
    saved(records);
  });
  const { busy, uncertain, error } = mutation;
  const locked = busy || uncertain || !!progress;

  const groups = new Map<Filter, ReviewedRow[]>();
  for (const row of rows) {
    const group = groupOf(row);
    groups.set(group, [...(groups.get(group) ?? []), row]);
  }
  const agreeing = groups.get("agrees") ?? [];
  const incomplete = rows.filter((row) => row.fit === "incomplete");
  const matched = groups.get("matched") ?? [];
  const shown = useRowWindow(
    filter === "all" ? rows : (groups.get(filter) ?? []),
  );

  async function send(
    action: "statement.match" | "statement.post",
    all: Record<string, unknown>[],
    reason: string,
    doing: string,
  ) {
    latest.current = record;
    for (const [index, input] of all.entries()) {
      if (all.length > 1) setProgress(`${doing} ${index + 1} of ${all.length}…`);
      const ok = await mutation.run(() => ({
        id: crypto.randomUUID(),
        kind: "statements",
        action,
        recordId: record.id,
        expectedVersion: latest.current.version,
        data: input,
        reason,
      }));
      if (!ok) break;
    }
    setProgress("");
  }
  const match = (decisions: Decision[], reason = "") =>
    send(
      "statement.match",
      sets(decisions).map((matches) => ({ matches })),
      reason,
      "Matching set",
    );
  const totals = {
    all: rowsTotal(data.rows),
    posted: rowsTotal((groups.get("posted") ?? []).map(({ row }) => row)),
    matched: rowsTotal(matched.map(({ row }) => row)),
  };
  return (
    <section className="agency-statement-review">
      <div className="agency-import-totals">
        <strong>{money(totals.all)} on the statement</strong>
        <span>{money(totals.posted)} posted</span>
        <span>{money(totals.matched)} matched</span>
        <span>
          {money(totals.all - totals.posted - totals.matched)} still to match
        </span>
      </div>
      {error && (
        <div className="agency-form-error" role="alert">
          {error}
          {uncertain && (
            <button
              className="agency-button"
              disabled={busy}
              onClick={() => void mutation.retry()}
            >
              Retry same save
            </button>
          )}
        </div>
      )}
      {progress && <p role="status">{progress}</p>}
      {canWrite && agreeing.length > 0 && (
        <div className="fin-step">
          <span>
            <strong>
              {agreeing.length}{" "}
              {agreeing.length === 1 ? "row agrees" : "rows agree"} with what
              was expected
            </strong>
            <small>Same policy term, transaction and amount.</small>
          </span>
          <button
            className="agency-button primary"
            disabled={locked}
            onClick={() =>
              void match(
                agreeing.map(({ row, best }) => ({
                  rowId: row.id,
                  ...chosen(best!),
                })),
              )
            }
          >
            <CheckCheck size={15} /> Match{" "}
            {agreeing.length === 1 ? "it" : `all ${agreeing.length}`}
          </button>
        </div>
      )}
      {canWrite && incomplete.length > 1 && (
        <div className="fin-step">
          <label className="agency-field">
            <span>
              {incomplete.length} rows have the exact amount expected, but the
              statement leaves out details
            </span>
            <input
              value={basis}
              maxLength={2000}
              disabled={locked}
              placeholder="How you know they are right"
              onChange={(event) => setBasis(event.target.value)}
            />
            <small>{leftOut(incomplete)}</small>
          </label>
          <button
            className="agency-button"
            disabled={locked || !basis.trim()}
            onClick={() =>
              void match(
                incomplete.map(({ row, best }) => ({
                  rowId: row.id,
                  ...chosen(best!),
                  reviewedMissingFields: true,
                })),
                basis.trim(),
              )
            }
          >
            Match all {incomplete.length}
          </button>
        </div>
      )}
      {canWrite && matched.length > 0 && (
        <div className="fin-step">
          <label className="agency-field">
            <span>Date the money reached the bank</span>
            <input
              type="date"
              value={date}
              max={day}
              disabled={locked}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          <button
            className="agency-button primary"
            disabled={locked || !date}
            onClick={() =>
              void send(
                "statement.post",
                sets(matched).map(() => ({ date })),
                "",
                "Posting set",
              )
            }
          >
            Post {matched.length} {matched.length === 1 ? "row" : "rows"} ·{" "}
            {money(totals.matched)}
          </button>
        </div>
      )}
      <div className="fin-filters" role="group" aria-label="Filter rows">
        {(Object.keys(FILTERS) as Filter[]).map((id) => {
          const count = id === "all" ? rows.length : groups.get(id)?.length;
          return count || id === "all" ? (
            <button
              key={id}
              type="button"
              className="fin-filter"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {FILTERS[id]} <span>{count}</span>
            </button>
          ) : null;
        })}
      </div>
      {shown.shown.length ? (
        shown.shown.map((item) => (
          <Row
            // A saved decision starts the row's own controls over.
            key={`${item.row.id}:${item.row.status}`}
            item={item}
            statement={data}
            canWrite={canWrite}
            locked={locked}
            match={match}
          />
        ))
      ) : (
        <p>No rows here.</p>
      )}
      {shown.more}
    </section>
  );
}
function leftOut(rows: ReviewedRow[]) {
  const names = [...new Set(rows.flatMap((item) => item.best?.missing ?? []))];
  return `Not on the statement: ${names.join(", ")}.`;
}

function Row({
  item,
  statement,
  canWrite,
  locked,
  match,
}: {
  item: ReviewedRow;
  statement: Statement["data"];
  canWrite: boolean;
  locked: boolean;
  match: (decisions: Decision[], reason?: string) => Promise<void>;
}) {
  const { row, fit, choices, policy } = item;
  const [picked, setPicked] = useState<string>();
  const [why, setWhy] = useState("");
  const [open, setOpen] = useState(false);
  const target =
    choices.find((choice) => choice.commission.id === picked) ??
    (fit === "agrees" || fit === "incomplete" || fit === "differs"
      ? item.best
      : undefined);
  const looking = canWrite && row.status === "unmatched";
  return (
    <article>
      <div className="fin-row-head">
        <span>
          <strong>{row.policyNumber}</strong>
          <small>
            {row.transaction ? human(row.transaction) : "Type not given"} ·{" "}
            {row.transactionDate
              ? dateLabel(row.transactionDate)
              : "date not given"}{" "}
            · Term from {dateLabel(row.effectiveDate)} ·{" "}
            {row.premiumCents == null
              ? "Premium not given"
              : `${money(row.premiumCents)} premium`}{" "}
            · Paid {dateLabel(row.paidDate || statement.statementDate)}
          </small>
        </span>
        <strong className="fin-open">{money(row.commissionCents)}</strong>
      </div>
      {row.status === "posted" ? (
        <small>
          <Check size={13} /> Posted {dateLabel(row.postedAt)}
          {row.withoutPolicy && " without a policy here"}
          {row.accepted && ", accepted as final"}
        </small>
      ) : row.status === "matched" ? (
        <div className="fin-row-act">
          <span>
            {row.withoutPolicy
              ? "Recorded without a policy here."
              : `Matched${row.accepted ? ", accepted as final" : ""}.`}
          </span>
          {canWrite && (
            <button
              className="agency-button quiet"
              disabled={locked}
              onClick={() =>
                void match([{ rowId: row.id, commissionId: null }])
              }
            >
              Unmatch
            </button>
          )}
        </div>
      ) : (
        <>
          <p>{explain(item, target)}</p>
          {looking && fit === "agrees" && !open && (
            <div className="fin-row-act">
              <button
                className="agency-button"
                disabled={locked}
                onClick={() =>
                  void match([{ rowId: row.id, ...chosen(item.best!) }])
                }
              >
                Match
              </button>
              <button
                className="agency-button quiet"
                disabled={locked}
                onClick={() => setOpen(true)}
              >
                Something else
              </button>
            </div>
          )}
          {looking && (fit !== "agrees" || open) && (
            <Decide
              item={item}
              target={target}
              pick={setPicked}
              why={why}
              setWhy={setWhy}
              locked={locked}
              decide={(decision) =>
                void match([{ rowId: row.id, ...decision }], why.trim())
              }
              canAdd={!!policy}
            />
          )}
        </>
      )}
    </article>
  );
}
/** One sentence on why a row needs a person. */
function explain({ row, fit, terms, policy }: ReviewedRow, target?: Comparison) {
  if (!policy)
    return terms.length
      ? `This policy is here, but no term starts ${dateLabel(row.effectiveDate)}. Its terms start ${terms
          .map((term) => dateLabel(term.data.effectiveDate))
          .join(", ")}.`
      : "No direct-bill policy with this number and carrier is recorded here.";
  if (!target)
    return fit === "new"
      ? "Nothing is open on this policy term for this amount."
      : "Choose what this pays.";
  const { remaining, missing, differs, commission } = target;
  const about = `${human(commission.data.transaction).toLowerCase()} transaction of ${dateLabel(commission.data.transactionDate)}`;
  const parts = [];
  if (row.commissionCents === remaining)
    parts.push(`This is the amount expected on the ${about}.`);
  else if (fit === "agrees")
    parts.push(
      `This is part of the premium at the rate expected on the ${about}. ${money(remaining)} is still open.`,
    );
  else
    parts.push(
      `${money(remaining)} is still expected on the ${about}, so this is ${money(Math.abs(remaining - row.commissionCents))} ${Math.abs(row.commissionCents) < Math.abs(remaining) ? "less" : "more"}.`,
    );
  if (differs.length) parts.push(`The ${differs.join(" and ")} differ.`);
  if (missing.length)
    parts.push(`The statement leaves out the ${missing.join(", ")}.`);
  return parts.join(" ");
}
function Decide({
  item,
  target,
  pick,
  why,
  setWhy,
  locked,
  decide,
  canAdd,
}: {
  item: ReviewedRow;
  target?: Comparison;
  pick: (id: string) => void;
  why: string;
  setWhy: (value: string) => void;
  locked: boolean;
  decide: (decision: Omit<Decision, "rowId">) => void;
  canAdd: boolean;
}) {
  const { row, choices, policy } = item;
  const explained = !!why.trim();
  const fits = target && fitsRemaining(row.commissionCents, target.remaining);
  const exact = target && row.commissionCents === target.remaining;
  const review = target && (target.missing.length || target.differs.length);
  const base = target && {
    ...chosen(target),
    ...(review && { reviewedMissingFields: true }),
  };
  return (
    <div className="fin-decide">
      {choices.length > 0 && (
        <select
          aria-label={`Expected commission for ${row.policyNumber}`}
          value={target?.commission.id ?? ""}
          disabled={locked}
          onChange={(event) => pick(event.target.value)}
        >
          <option value="">Choose the expected transaction</option>
          {choices.map(({ commission, remaining }) => (
            <option key={commission.id} value={commission.id}>
              {human(commission.data.transaction)} ·{" "}
              {dateLabel(commission.data.transactionDate)} ·{" "}
              {remaining ? `${money(remaining)} open` : "nothing open"}
            </option>
          ))}
        </select>
      )}
      <input
        aria-label={`Note for ${row.policyNumber}`}
        placeholder="Why this is right (kept with the record)"
        value={why}
        maxLength={2000}
        disabled={locked}
        onChange={(event) => setWhy(event.target.value)}
      />
      <div className="fin-actions">
        {fits && (
          <button
            className="agency-button"
            disabled={locked || (!!review && !explained)}
            onClick={() => decide(base!)}
          >
            {exact ? "Match" : "Match as part payment"}
          </button>
        )}
        {target && !exact && (
          <button
            className="agency-button"
            disabled={locked || !explained}
            onClick={() => decide({ ...base!, accepted: true })}
          >
            Accept as final
          </button>
        )}
        {canAdd && (
          <button
            className="agency-button"
            disabled={locked || !explained}
            onClick={() => decide({ addToPolicyId: policy!.id })}
          >
            Add as a new transaction
          </button>
        )}
        {!policy && (
          <button
            className="agency-button"
            disabled={locked || !explained}
            onClick={() => decide({ withoutPolicy: true })}
          >
            Record without a policy
          </button>
        )}
      </div>
      {!explained && (
        <small>
          {policy
            ? "Accepting, adding and matching despite a difference need a note."
            : "Add or correct the policy and come back, or record the money without one. That needs a note."}
        </small>
      )}
    </div>
  );
}
