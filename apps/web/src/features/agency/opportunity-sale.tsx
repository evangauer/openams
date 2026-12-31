"use client";
import { useState } from "react";
import type { AmsPolicyItem, AmsSale } from "@openams/contracts";
import { Check } from "./binding-choice";
import { accountItems } from "./contents-model";
import { IssuedPolicyFields } from "./issued-policy";
import { findAccount, money, type AgencySession, type Book } from "./model";
import { quotedMarkets, type Opportunity } from "./opportunity-model";
import {
  issuedPolicy,
  onlyQuote,
  renewalPlan,
  saleFields,
  type IssuedFields,
} from "./sale-model";
import "./opportunities.css";
import "./binding.css";

const ELSEWHERE = "elsewhere";

export function useSale(book: Book, record: Opportunity | undefined, day: string) {
  const markets = record?.data.markets || [];
  const first = () =>
    onlyQuote(markets)?.id || (quotedMarkets(markets).length ? "" : ELSEWHERE);
  const [quote, setQuote] = useState(first);
  const [fields, setFields] = useState<IssuedFields | null>(null);
  const choose = (id: string) => {
    setQuote(id);
    setFields(null);
  };
  const start = (id: string) =>
    record
      ? saleFields(
          book,
          record.data,
          markets.find((m) => m.id === id),
          day,
        )
      : null;
  return {
    quote,
    fields: fields || (quote ? start(quote) : null),
    setFields,
    choose,
    /** Forgets what was chosen and typed. */
    reset: () => choose(first()),
    /** What to save, or the first thing to fix. */
    result(
      confirmed: boolean,
    ): { sale: AmsSale; items?: AmsPolicyItem[] } | { problem: string } {
      const current = fields || (quote ? start(quote) : null);
      if (!current) return { problem: "Choose the quote the client took." };
      const issued = issuedPolicy(
        current,
        accountItems(book, record?.data.accountId),
      );
      if ("problem" in issued) return issued;
      if (!confirmed)
        return { problem: "Check the details against the carrier’s policy." };
      return {
        sale: {
          marketId: quote === ELSEWHERE ? null : quote,
          policy: issued.policy,
          confirmed: true,
        },
        items: issued.items,
      };
    },
  };
}

/** The quote the client took and the policy it became, on one screen. */
export function SaleFields({
  sale,
  set,
  record,
  book,
  session,
  day,
}: {
  sale: ReturnType<typeof useSale>;
  set: (fields: IssuedFields) => void;
  record: Opportunity;
  book: Book;
  session: AgencySession;
  day: string;
}) {
  const quotes = quotedMarkets(record.data.markets);
  const account = findAccount(book, record.data.accountId);
  const plan =
    sale.fields && renewalPlan(book, sale.fields.expirationDate, day);
  const becomesClient =
    account && ["prospect", "inactive"].includes(account.data.status);
  return (
    <>
      {quotes.length > 0 && (
        <div className="bind-options" role="radiogroup" aria-label="Quote taken">
          {quotes.map((q) => (
            <label
              key={q.id}
              className="bind-option"
              data-selected={sale.quote === q.id}
            >
              <input
                type="radio"
                name="quote"
                required
                checked={sale.quote === q.id}
                onChange={() => sale.choose(q.id)}
              />
              <span>
                <strong>{q.carrier}</strong>
                <small>{q.terms || "No quote terms recorded"}</small>
              </span>
              <strong>{money(q.premiumCents)}</strong>
            </label>
          ))}
          <label
            className="bind-option"
            data-selected={sale.quote === ELSEWHERE}
          >
            <input
              type="radio"
              name="quote"
              checked={sale.quote === ELSEWHERE}
              onChange={() => sale.choose(ELSEWHERE)}
            />
            <span>A quote that isn’t recorded here</span>
          </label>
        </div>
      )}
      {sale.fields && (
        <>
          <IssuedPolicyFields
            fields={sale.fields}
            set={set}
            book={book}
            session={session}
            accountId={record.data.accountId}
          />
          <div className="sp-callout issued-next">
            <strong>Saving does the rest</strong>
            <p>
              Adds the issued policy, records its expected commission and marks
              this opportunity won.
              {becomesClient && ` ${account.data.name} becomes an active client.`}
              {plan && ` ${plan}`} Nothing is sent to the carrier.
            </p>
          </div>
          <Check>
            I checked these details against the carrier’s policy or binder.
          </Check>
        </>
      )}
    </>
  );
}
