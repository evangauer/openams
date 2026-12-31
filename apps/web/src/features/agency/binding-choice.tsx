"use client";

import { useState } from "react";
import {
  amsCalendarDate,
  monthsLong,
  type AmsBinding,
} from "@openams/contracts";
import { dateLabel, money, type AmsRecord } from "./model";
import { quotedMarkets, type Opportunity } from "./opportunity-model";
import { addMonths, onlyQuote, termMonths } from "./sale-model";

export function Check({ children }: { children: React.ReactNode }) {
  return (
    <label className="bind-check">
      <input type="checkbox" name="confirmed" required />
      {children}
    </label>
  );
}

export function Choice({
  record,
  files,
  day,
  timeZone,
  contact,
  months,
}: {
  record: Opportunity;
  /** The person this account's instructions usually come from. */
  contact: string;
  /** Default length when the reviewed proposal has none on file. */
  months: number;
  files: AmsRecord<"documents">[];
  day: string;
  timeZone: string;
}) {
  const quotes = quotedMarkets(record.data.markets);
  const comparing = (marketId: string) =>
    files.filter((f) =>
      f.data.submissionOutput?.comparison?.options.some(
        (o) => o.marketId === marketId,
      ),
    );
  /** What there is only one of is already chosen. */
  const only = (marketId: string) => {
    const saved = marketId ? comparing(marketId) : [];
    return !marketId || saved.length > 1 ? "" : saved[0]?.id || "external";
  };
  const [marketId, pick] = useState(
    () => onlyQuote(record.data.markets)?.id || "",
  );
  const [proposal, select] = useState(() => only(marketId));
  const market = quotes.find((m) => m.id === marketId);
  const comparisons = comparing(marketId);
  const start =
    record.data.preparation?.effectiveDate || record.data.expirationDate || "";
  const [term, setTerm] = useState({
    from: start,
    to: start && addMonths(start, months),
  });
  const file = comparisons.find((f) => f.id === proposal);
  const wording = file?.data.submissionOutput?.comparison?.options.find(
    (o) => o.marketId === marketId,
  );
  const effective = wording?.offer?.effectiveDate ?? term.from;
  const expiration = wording?.offer?.expirationDate ??
    (wording?.months ? effective && addMonths(effective, wording.months) : term.to);
  const earliest = market?.tracking?.lastContactOn || market?.submittedOn || "";
  const prepared = file
    ? amsCalendarDate(new Date(file.createdAt), timeZone)
    : "";
  return (
    <>
      <h3>Which quote did the client choose?</h3>
      <p className="op-hint">
        Record a decision you received. Choosing a quote here does not request
        or confirm coverage.
      </p>
      <div className="bind-options">
        {quotes.map((q) => (
          <label
            key={q.id}
            className="bind-option"
            data-selected={q.id === marketId}
          >
            <input
              type="radio"
              name="marketId"
              required
              checked={marketId === q.id}
              value={q.id}
              onChange={() => {
                pick(q.id);
                select(only(q.id));
              }}
            />
            <span>
              <strong>{q.carrier}</strong>
              {q.reference && <small>Ref. {q.reference}</small>}
              <small>{q.terms || "No quote terms recorded"}</small>
            </span>
            <strong>{money(q.premiumCents)}</strong>
          </label>
        ))}
      </div>
      {market && (
        <div className="op-grid" key={marketId}>
          <label className="agency-field agency-span">
            <span>Proposal reviewed by client</span>
            <select
              required
              name="proposal"
              value={proposal}
              onChange={(e) => select(e.target.value)}
            >
              <option value="" disabled>
                Choose the exact proposal
              </option>
              {comparisons.map((f) => (
                <option key={f.id} value={f.id}>
                  {dateLabel(amsCalendarDate(new Date(f.createdAt), timeZone))}{" "}
                  · {f.data.name}
                </option>
              ))}
              <option value="external">Other proposal or earlier copy</option>
            </select>
          </label>
          {file && wording && (
            <div className="agency-span sp-callout">
              <a
                className="sp-original"
                download
                href={`/api/agency/documents/${file.id}/content`}
              >
                Review saved comparison
              </a>
              <p>{wording.terms}</p>
              {wording.months && (
                <p>
                  This quote covers {monthsLong(wording.months)} from the
                  requested effective date.
                </p>
              )}
            </div>
          )}
          {proposal === "external" && (
            <>
              <label className="agency-field agency-span">
                <span>Proposal reference</span>
                <input
                  name="reference"
                  maxLength={500}
                  placeholder="File name, date or document reference"
                  required
                />
              </label>
              <label className="agency-field agency-span">
                <span>Agreed terms and exclusions</span>
                <textarea
                  required
                  rows={3}
                  maxLength={2000}
                  name="terms"
                  defaultValue={market.terms}
                  placeholder="Use the accepted wording. This goes into the request draft."
                />
              </label>
            </>
          )}
          <label className="agency-field">
            <span>Authorized by</span>
            <input
              name="chosenBy"
              maxLength={500}
              required
              defaultValue={contact}
              placeholder="Client or authorized representative"
            />
          </label>
          <label className="agency-field">
            <span>Decision date</span>
            <input
              type="date"
              name="decisionOn"
              min={prepared > earliest ? prepared : earliest}
              max={day}
              defaultValue={day}
              required
            />
          </label>
          <label className="agency-field agency-span">
            <span>Client authorization reference</span>
            <input
              name="authorization"
              maxLength={500}
              required
              placeholder="Where to find the client's written instructions"
            />
          </label>
          <label className="agency-field">
            <span>Requested effective date</span>
            <input
              type="date"
              name="effectiveDate"
              min={
                record.data.renewal
                  ? record.data.expirationDate || undefined
                  : undefined
              }
              readOnly={!!wording?.offer?.effectiveDate}
              value={effective}
              onChange={(e) =>
                setTerm({
                  from: e.target.value,
                  to: e.target.value
                    ? addMonths(
                        e.target.value,
                        term.from && term.to
                          ? termMonths(term.from, term.to)
                          : months,
                      )
                    : term.to,
                })
              }
              required
            />
          </label>
          <label className="agency-field">
            <span>Requested expiration date</span>
            <input
              type="date"
              name="expirationDate"
              required
              readOnly={!!wording?.months || !!wording?.offer?.expirationDate}
              value={expiration}
              onChange={(e) => setTerm({ ...term, to: e.target.value })}
            />
          </label>
          <div className="agency-span">
            <Check key={`${proposal}:${effective}:${expiration}`}>
              I verified the client’s authorization, selected quote, dates and
              agreed terms.
            </Check>
          </div>
        </div>
      )}
    </>
  );
}

type Conditions = AmsBinding["conditions"];
export function Plan({
  binding: b,
  conditions,
  update,
  destination,
}: {
  binding: AmsBinding;
  /** Where this carrier takes bind requests, as far as the records say. */
  destination: string;
  conditions: Conditions;
  update: (rows: Conditions) => void;
}) {
  function change(id: string, patch: Partial<Conditions[number]>) {
    update(conditions.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }
  return (
    <>
      {!b.request && <h3>Prepare bind request</h3>}
      <div className="op-grid" hidden={!!b.request}>
        <label className="agency-field agency-span">
          <span>Request destination</span>
          <input
            name="recipient"
            maxLength={500}
            defaultValue={destination}
            placeholder="Underwriting desk, email or portal"
          />
        </label>
        <label className="agency-field agency-span">
          <span>Additional instructions for the underwriter</span>
          <textarea
            rows={2}
            name="instructions"
            maxLength={2000}
            defaultValue={b.instructions}
            placeholder="Optional. Only include details intended for the recipient."
          />
        </label>
      </div>
      <div className="op-grid">
        <label className="agency-field">
          <span>Next review</span>
          <input
            name="reviewOn"
            type="date"
            required={!!b.request}
            defaultValue={b.reviewOn || ""}
          />
        </label>
      </div>
      <div className="op-heading bind-conditions">
        <h3>
          Conditions{" "}
          <small>
            {conditions.filter((c) => c.status === "open").length} open
          </small>
        </h3>
        {conditions.length < 30 && (
          <button
            type="button"
            className="agency-button"
            onClick={() =>
              update([
                ...conditions,
                {
                  id: crypto.randomUUID(),
                  label: "",
                  dueBefore: b.request ? "issue" : "request",
                  dueDate: "",
                  status: "open",
                  evidence: "",
                },
              ])
            }
          >
            Add condition
          </button>
        )}
      </div>
      <p className="op-hint">
        Track each outstanding item and when it must be cleared. These notes
        stay internal.
      </p>
      {conditions.map((c, i) => {
        const saved = b.conditions.find((row) => row.id === c.id);
        const closed = saved && saved.status !== "open";
        return (
          <fieldset
            className="op-market"
            key={c.id}
            aria-label={`Condition ${i + 1}`}
            disabled={closed}
          >
            <div className="op-heading">
              <strong>Condition {i + 1}</strong>
              {!saved && (
                <button
                  type="button"
                  className="op-link"
                  onClick={() =>
                    update(conditions.filter((x) => x.id !== c.id))
                  }
                >
                  Remove
                </button>
              )}
            </div>
            <div className="op-grid">
              <label className="agency-field">
                <span>Required item</span>
                <input
                  value={c.label}
                  readOnly={!!saved}
                  required
                  maxLength={500}
                  onChange={(e) => change(c.id, { label: e.target.value })}
                />
              </label>
              <label className="agency-field">
                <span>Clear before</span>
                <select
                  value={c.dueBefore}
                  disabled={!!saved || !!b.request}
                  onChange={(e) =>
                    change(c.id, {
                      dueBefore: e.target.value as typeof c.dueBefore,
                    })
                  }
                >
                  <option value="request">Bind request</option>
                  <option value="issue">Issued term review</option>
                </select>
              </label>
              <label className="agency-field">
                <span>Due date</span>
                <input
                  type="date"
                  value={c.dueDate}
                  required
                  onChange={(e) => change(c.id, { dueDate: e.target.value })}
                />
              </label>
              <label className="agency-field">
                <span>Condition status</span>
                <select
                  value={c.status}
                  onChange={(e) =>
                    change(c.id, {
                      status: e.target.value as typeof c.status,
                      evidence: "",
                    })
                  }
                >
                  <option value="open">Open</option>
                  <option value="satisfied">Satisfied</option>
                  <option value="waived">Waived</option>
                </select>
              </label>
              {c.status !== "open" && (
                <label className="agency-field agency-span">
                  <span>
                    {c.status === "waived"
                      ? "Waiver reason and authority"
                      : "Evidence reference"}
                  </span>
                  <input
                    value={c.evidence}
                    required
                    maxLength={500}
                    onChange={(e) => change(c.id, { evidence: e.target.value })}
                  />
                </label>
              )}
            </div>
          </fieldset>
        );
      })}
    </>
  );
}
