"use client";

import { Plus, X } from "lucide-react";
import {
  dollarsToCents,
  quotedMarkets,
  type Market,
} from "./opportunity-model";
import { human, money } from "./model";
import { DueDay } from "./page-header";
import { findCarrier, type CarrierIndex } from "@openams/contracts";
import { CarrierReach } from "./carrier-reach";
import "./carriers.css";

type Props = {
  markets: Market[];
  chosen?: string;
  original: Market[];
  currentPremium: number | null;
  today: string;
  readOnly: boolean;
  update: (markets: Market[]) => void;
  showActivity: (market: Market) => void;
  locked: boolean;
  dirty: boolean;
  /** The carrier and market directory, by every name its entries answer to. */
  directory: CarrierIndex;
  directoryNames: string[];
};

export function MarketSubmissions({
  markets,
  chosen,
  original,
  showActivity,
  locked,
  dirty,
  currentPremium,
  today,
  readOnly,
  update,
  directory,
  directoryNames,
}: Props) {
  const quotes = quotedMarkets(markets);
  function change(id: string, patch: Partial<Market>) {
    update(markets.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }
  return (
    <section className="op-markets" aria-label="Market submissions">
      <div className="op-heading">
        <h3>
          Market submissions <small>{markets.length}</small>
        </h3>
        {!readOnly && markets.length < 30 && (
          <button
            type="button"
            className="agency-button"
            disabled={locked}
            onClick={() =>
              update([
                ...markets,
                {
                  id: crypto.randomUUID(),
                  carrier: "",
                  status: "planned",
                  submittedOn: null,
                  premiumCents: null,
                  reference: "",
                  terms: "",
                },
              ])
            }
          >
            <Plus size={14} />
            Add market
          </button>
        )}
      </div>
      <p className="op-hint">
        Save a market first, then open Market activity to email its packet or
        log a reply. Saving here does not send a submission or bind coverage.
      </p>
      <datalist id="op-market-names">
        {directoryNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      {quotes.length > 0 && (
        <div className="op-compare">
          <h4>Quote comparison</h4>
          {quotes.map((q) => {
            const change =
              currentPremium === null ? null : q.premiumCents - currentPremium;
            return (
              <div key={q.id}>
                <strong>{q.carrier || "Unnamed market"}</strong>
                <span>{money(q.premiumCents)}</span>
                {change !== null && (
                  <small>
                    {change === 0
                      ? "Same as current"
                      : `${money(Math.abs(change))} ${change > 0 ? "above" : "below"} current`}
                  </small>
                )}
                <p>{q.terms || "No terms recorded"}</p>
              </div>
            );
          })}
        </div>
      )}
      {markets.map((market, index) => {
        const saved = original.find((m) => m.id === market.id);
        const submitted = !!saved?.submittedOn;
        const tracked = !!saved?.tracking;
        return (
          <fieldset
            key={market.id}
            className="op-market"
            aria-label={`Market ${index + 1}`}
          >
            <div className="op-heading">
              <strong>Market {index + 1}</strong>
              {saved && (
                <button
                  className="op-link"
                  type="button"
                  disabled={locked || dirty}
                  title={
                    dirty
                      ? "Save changes before opening market activity"
                      : undefined
                  }
                  onClick={() => showActivity(saved)}
                >
                  {readOnly ||
                  market.id === chosen ||
                  ["withdrawn", "declined"].includes(saved.status)
                    ? "View activity"
                    : "Market activity"}
                </button>
              )}
              {!submitted && !readOnly && (
                <button
                  className="op-link"
                  disabled={locked}
                  type="button"
                  onClick={() =>
                    update(markets.filter((m) => m.id !== market.id))
                  }
                >
                  <X size={13} />
                  Remove
                </button>
              )}
            </div>
            {market.tracking?.followUpOn && !readOnly && (
              <p className="op-hint">
                Follow up <DueDay date={market.tracking.followUpOn} day={today} />
              </p>
            )}
            {market.id === chosen && (
              <p className="op-hint">
                Selected by the client. Review this quote in Proposal to bind.
              </p>
            )}
            <fieldset disabled={locked || readOnly || market.id === chosen}>
              <div className="op-grid">
                <label className="agency-field">
                  <span>Carrier or market</span>
                  <input
                    required
                    maxLength={500}
                    disabled={tracked}
                    list="op-market-names"
                    autoComplete="off"
                    value={market.carrier}
                    onChange={(e) =>
                      change(market.id, { carrier: e.target.value })
                    }
                  />
                </label>
                {directoryNames.length > 0 && market.carrier.trim() && (
                  <div className="agency-span">
                    <CarrierReach
                      entry={findCarrier(directory, market.carrier)}
                      name={market.carrier}
                    />
                  </div>
                )}
                <label className="agency-field">
                  <span>Market status</span>
                  <select
                    disabled={tracked}
                    value={market.status}
                    onChange={(e) => {
                      const status = e.target.value as Market["status"];
                      change(market.id, {
                        status,
                        submittedOn:
                          status === "planned" ? null : market.submittedOn,
                        premiumCents: ["quoted", "withdrawn"].includes(status)
                          ? market.premiumCents
                          : null,
                      });
                    }}
                  >
                    {(
                      [
                        "planned",
                        "submitted",
                        "quoted",
                        "declined",
                        "withdrawn",
                      ] as const
                    ).map((status) => (
                      <option
                        key={status}
                        disabled={status === "planned" && submitted}
                        value={status}
                      >
                        {human(status)}
                      </option>
                    ))}
                  </select>
                </label>
                {market.status !== "planned" && (
                  <label className="agency-field">
                    <span>Submitted on</span>
                    <input
                      type="date"
                      required
                      max={today}
                      disabled={tracked}
                      value={market.submittedOn || ""}
                      onChange={(e) =>
                        change(market.id, {
                          submittedOn: e.target.value || null,
                        })
                      }
                    />
                  </label>
                )}
                <label className="agency-field">
                  <span>Submission reference</span>
                  <input
                    maxLength={500}
                    value={market.reference}
                    onChange={(e) =>
                      change(market.id, { reference: e.target.value })
                    }
                  />
                </label>
                {(market.status === "quoted" ||
                  (market.status === "withdrawn" &&
                    market.premiumCents !== null)) && (
                  <label className="agency-field">
                    <span>Quoted premium ($)</span>
                    <input
                      disabled={tracked}
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      defaultValue={
                        market.premiumCents === null
                          ? ""
                          : market.premiumCents / 100
                      }
                      onChange={(e) =>
                        change(market.id, {
                          premiumCents: dollarsToCents(e.target.value),
                        })
                      }
                    />
                  </label>
                )}
                <label className="agency-field agency-span">
                  <span>Terms, exclusions or reason declined</span>
                  <textarea
                    rows={2}
                    maxLength={2000}
                    disabled={tracked}
                    value={market.terms}
                    onChange={(e) =>
                      change(market.id, { terms: e.target.value })
                    }
                  />
                </label>
              </div>
            </fieldset>
          </fieldset>
        );
      })}
    </section>
  );
}
