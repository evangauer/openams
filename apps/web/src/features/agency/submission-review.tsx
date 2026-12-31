"use client";

import { isHeicName } from "../photo-types";
import {
  outstandingRequirements,
  applicationTitle,
  carrierIndex,
  currentPrice,
  MATCHING_COVERAGE,
  optionName,
  priceNotes,
  renewalPrice,
  sameCarrier,
  type AmsSubmissionPreview,
  type AmsSubmissionReview,
} from "@openams/contracts";
import { Download, FileText } from "lucide-react";
import { dateLabel, money, type AmsRecord, type Book } from "./model";
import { quotedMarkets, type Opportunity } from "./opportunity-model";
import { DueDay } from "./page-header";
import { requestedOn } from "./sale-model";
import { toggle } from "./submission-application";

export type ApplicationChoice = Extract<
  AmsSubmissionReview["selection"],
  { type: "application" }
>;
export type ComparisonChoice = Extract<
  AmsSubmissionReview["selection"],
  { type: "comparison" }
>;
type Document = AmsRecord<"documents">;

/** What a packet still needs, and by when. */
export function packetBlockers(
  book: Book,
  record: Opportunity,
  marketId: string | null,
): { text: string; dueDate?: string | null }[] {
  const d = record.data;
  return [
    ...(!d.preparation?.effectiveDate
      ? [{ text: "Enter the requested effective date." }]
      : []),
    ...(!d.requestedCoverage && !requestedOn(book, d).coverages.length
      ? [{ text: "Enter the requested coverage." }]
      : []),
    ...(d.missingInfo ? [{ text: d.missingInfo }] : []),
    ...outstandingRequirements(d.preparation, marketId).map((item) => ({
      text: [
        item.label,
        d.markets.find((m) => m.id === item.marketId)?.carrier,
      ]
        .filter(Boolean)
        .join(" · "),
      dueDate: item.dueDate,
    })),
  ];
}

export function PacketSelection({
  record,
  book,
  selection,
  day,
  update,
  edit,
}: {
  record: Opportunity;
  book: Book;
  selection: ApplicationChoice;
  day: string;
  update: (value: ApplicationChoice) => void;
  edit: () => void;
}) {
  const d = record.data;
  const blockers = packetBlockers(book, record, selection.marketId);
  const documents = (book.documents || []) as Document[];
  const editions = new Map(
    ((book.applicationtemplates || []) as AmsRecord<"applicationtemplates">[])
      .filter((t) => t.data.approval && !t.data.revokedAt)
      .map((t) => [t.version, applicationTitle(t.data)]),
  );
  const formNames = new Map<string, string>();
  const forms = documents
    .filter((file) => {
      const output = file.data.submissionOutput;
      const edition = output?.form && editions.get(output.form.templateVersion);
      if (
        !edition ||
        output?.type !== "form" ||
        output.opportunityId !== record.id
      )
        return false;
      formNames.set(file.id, edition);
      return true;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const linked = documents.filter(
    (file) => d.documentIds.includes(file.id) && !file.data.submissionOutput,
  );
  return (
    <>
      <label className="agency-field">
        <span>Destination market</span>
        <select
          value={selection.marketId || ""}
          onChange={(e) =>
            update({
              ...selection,
              marketId: e.target.value || null,
              documentIds: [],
            })
          }
        >
          <option value="">Unaddressed packet · check all requirements</option>
          {d.markets
            .filter((m) => m.status !== "declined" && m.status !== "withdrawn")
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.carrier}
                {m.reference && ` · ${m.reference}`}
              </option>
            ))}
        </select>
      </label>
      {blockers.length > 0 ? (
        <div className="sp-warning">
          <strong>Resolve before review</strong>
          <ul>
            {blockers.map(({ text, dueDate }, i) => (
              <li key={i}>
                {text}
                {dueDate && (
                  <>
                    {" · due "}
                    <DueDay date={dueDate} day={day} />
                  </>
                )}
              </li>
            ))}
          </ul>
          <button type="button" className="op-link" onClick={edit}>
            Edit application
          </button>
        </div>
      ) : (
        <div className="sp-callout">
          The application has no outstanding requirements for this packet.
          Review the contents before filing.
        </div>
      )}
      {forms.length > 0 && (
        <>
          <h3>Include reviewed forms</h3>
          <p className="op-hint">
            Choose one copy per edition. The packet checks that its source
            information is still current.
          </p>
          {forms.map((file) => (
            <label key={file.id} className="sp-check">
              <input
                type="checkbox"
                checked={selection.documentIds.includes(file.id)}
                onChange={() => {
                  const other = selection.documentIds.filter(
                    (id) =>
                      id === file.id ||
                      formNames.get(id) !== formNames.get(file.id),
                  );
                  update({ ...selection, documentIds: toggle(other, file.id) });
                }}
              />
              <span>
                {file.data.name}
                <small>
                  Filed {dateLabel(file.createdAt)} · Revision{" "}
                  {file.data.submissionOutput?.sourceRevision}
                </small>
              </span>
            </label>
          ))}
        </>
      )}
      <h3>Include original files</h3>
      <p className="op-hint">
        Choose each attachment for this packet. Files will be included in full.
        Changing markets clears this selection.
      </p>
      {linked.map((file) => (
        <label key={file.id} className="sp-check">
          <input
            type="checkbox"
            checked={selection.documentIds.includes(file.id)}
            onChange={() =>
              update({
                ...selection,
                documentIds: toggle(selection.documentIds, file.id),
              })
            }
          />
          <span>
            {file.data.name}
            <small>
              {dateLabel(file.createdAt)} · {Math.ceil(file.data.bytes / 1024)}{" "}
              KB{isHeicName(file.data.name) && " · Added as a JPEG copy"}
            </small>
          </span>
        </label>
      ))}
      {!linked.length && (
        <button type="button" className="op-link sp-inline" onClick={edit}>
          Link documents in Application
        </button>
      )}
      <div className="sp-callout">
        <strong>
          {selection.documentIds.length
            ? `ZIP · Application PDF and ${selection.documentIds.length} attached ${selection.documentIds.length === 1 ? "file" : "files"}`
            : "Application PDF only"}
        </strong>
        <p>
          Internal notes, checklist items, current pricing and other markets are
          excluded from the summary.
        </p>
      </div>
    </>
  );
}

/** What a submission would replace, and what the current carrier charges to renew it. */
function staying(book: Book, record: Opportunity) {
  const { data } = record;
  const policies = (book.policies || []) as AmsRecord<"policies">[];
  const carriers = (book.carriers || []) as AmsRecord<"carriers">[];
  const policy = policies.find((p) => p.id === data.renewal?.policyId);
  const index = carrierIndex(carriers);
  const price = renewalPrice(
    record,
    (book.renewals || []) as AmsRecord<"renewals">[],
    policies,
    carriers,
  );
  const incumbent = (m: Opportunity["data"]["markets"][number]) =>
    policy && sameCarrier(index, m.carrier, policy.data.carrier);
  const quotes = quotedMarkets(data.markets).filter(
    (m) => m.id !== price?.quote?.marketId && !(price?.source.kind === "policies" && incumbent(m)),
  );
  const evidence = price?.document;
  const outdated =
    price?.stale ||
    (evidence &&
      !book.documents?.some(
        (file) => file.id === evidence.id && !file.archivedAt && file.version === evidence.version,
      ));
  return {
    policy,
    price: outdated ? null : price,
    outdated: outdated ? price : null,
    quotes,
    own: price ? [] : quotes.filter(incumbent),
  };
}
/**
 * Staying is part of every renewal comparison unless someone leaves it out. How long a price
 * is for is only taken from its own dates. A carrier can offer 6 months after 12.
 */
export function startingComparison(
  book: Book,
  record: Opportunity,
): ComparisonChoice {
  const { price, own } = staying(book, record);
  return {
    type: "comparison",
    includeCurrentPremium: !!record.data.renewal,
    currentMonths: null,
    stay: price && {
      sourceVersion: price.source.version,
      terms: price.coverage === "matches" ? MATCHING_COVERAGE : "",
      months: null,
    },
    options:
      own.length === 1 && !price
        ? [{ marketId: own[0].id, terms: own[0].terms, months: null }]
        : [],
  };
}
/** Every price says what it buys and for how long, and a changed renewal what changes. */
export function comparisonReady(
  book: Book,
  record: Opportunity,
  { options, stay, includeCurrentPremium, currentMonths }: ComparisonChoice,
) {
  const { policy, price, quotes } = staying(book, record);
  return (
    (options.length > 0 || !!(stay && price?.quote)) &&
    options.every((o) => o.terms.trim() && o.months && quotes.some((m) => m.id === o.marketId)) &&
    (!stay ||
      (!!price &&
        stay.sourceVersion === price.source.version &&
        (!!stay.terms.trim() || (!price.quote && price.coverage !== "changed")) &&
        (price.coverage === "matches" || stay.terms.trim() !== MATCHING_COVERAGE) &&
        !!(price.covers || stay.months))) &&
    (!includeCurrentPremium || !!policy || !!currentMonths)
  );
}

/** How long a price covers. Prices for different lengths of time aren't compared. */
function MonthsCovered({
  months,
  update,
}: {
  months: number | null;
  update: (months: number | null) => void;
}) {
  return (
    <label className="agency-field sp-months">
      <span>Months covered</span>
      <input
        type="number"
        required
        min={1}
        max={60}
        value={months ?? ""}
        onChange={(e) => update(Number(e.target.value) || null)}
      />
    </label>
  );
}

export function ComparisonSelection({
  record,
  book,
  selection,
  update,
}: {
  record: Opportunity;
  book: Book;
  selection: ComparisonChoice;
  update: (value: ComparisonChoice) => void;
}) {
  const current = record.data.currentPremiumCents;
  const { policy, price, outdated, own, quotes } = staying(book, record);
  const available = selection.options.filter((o) => quotes.some((m) => m.id === o.marketId));
  const changed = available.length !== selection.options.length ||
    (selection.stay && selection.stay.sourceVersion !== price?.source.version);
  const stay = changed ? null : selection.stay;
  // One quote from the current carrier is what it costs to stay. The page can't tell which of two is.
  const chosen = stay ? [] : own.filter((m) => selection.options.some((o) => o.marketId === m.id));
  return (
    <>
      <h3>Choose what the client compares</h3>
      <p className="op-hint">
        Check limits, deductibles and exclusions. Edit the wording for this
        comparison without changing the original quote. Only selected options
        appear.
      </p>
      {outdated && (
        <div className="sp-warning">
          The policy or offer document changed after {outdated.carrier} offered{" "}
          {money(outdated.premiumCents)} to renew it. Record the offer again to
          show the client what it costs to stay.
        </div>
      )}
      {changed && (
        <div className="sp-warning" role="alert">
          The renewal offer changed. {price && "Select the current price again or leave it out."}{" "}
          <button
            type="button"
            className="agency-button quiet"
            onClick={() => update({ ...selection, options: available, stay: null })}
          >
            Leave it out
          </button>
        </div>
      )}
      {price && (
        <div className="sp-quote">
          <label className="sp-check">
            <input
              type="checkbox"
              checked={!!stay}
              onChange={() =>
                update({
                  ...selection,
                  options: available,
                  stay: stay ? null : startingComparison(book, record).stay,
                })
              }
            />
            <strong>Stay with {price.carrier}</strong>
            <span>{money(price.premiumCents)}{price.covers && ` for ${price.covers}`}</span>
          </label>
          {stay && (
            <div className="sp-terms">
              <label className="agency-field">
                <span>
                  {price.coverage === "changed"
                    ? "What changes in the coverage"
                    : price.quote ? "Client-facing terms" : "Client-facing terms (optional)"}
                </span>
                <textarea
                  required={!!price.quote || price.coverage === "changed"}
                  rows={2}
                  maxLength={2000}
                  value={stay.terms}
                  onChange={(e) =>
                    update({
                      ...selection,
                      stay: { ...stay, terms: e.target.value },
                    })
                  }
                />
              </label>
              {!price.covers && (
                <MonthsCovered
                  months={stay.months}
                  update={(months) =>
                    update({ ...selection, stay: { ...stay, months } })
                  }
                />
              )}
            </div>
          )}
        </div>
      )}
      {!quotes.length && !price?.quote && (
        <div className="sp-warning">
          Record a quote with a premium on the opportunity first.
        </div>
      )}
      {chosen.length > 1 && (
        <div className="sp-warning">
          You chose {chosen.length} quotes from the current carrier. Choose one
          of them to show the client what it costs to stay.
        </div>
      )}
      {quotes.map((m) => {
        const item = selection.options.find((o) => o.marketId === m.id);
        const change = (patch: Partial<NonNullable<typeof item>>) =>
          update({
            ...selection,
            options: selection.options.map((o) =>
              o === item ? { ...o, ...patch } : o,
            ),
          });
        return (
          <div className="sp-quote" key={m.id}>
            <label className="sp-check">
              <input
                type="checkbox"
                checked={!!item}
                onChange={() =>
                  update({
                    ...selection,
                    options: item
                      ? selection.options.filter((o) => o !== item)
                      : [
                          ...selection.options,
                          { marketId: m.id, terms: m.terms, months: null },
                        ],
                  })
                }
              />
              <strong>
                {!stay && own.includes(m) && chosen.every((each) => each === m) && "Stay with "}
                {m.carrier}
              </strong>
              <span>{money(m.premiumCents)}</span>
            </label>
            {item && (
              <div className="sp-terms">
                <label className="agency-field">
                  <span>Client-facing terms</span>
                  <textarea
                    required
                    rows={3}
                    maxLength={2000}
                    value={item.terms}
                    onChange={(e) => change({ terms: e.target.value })}
                  />
                </label>
                <MonthsCovered
                  months={item.months}
                  update={(months) => change({ months })}
                />
              </div>
            )}
          </div>
        );
      })}
      {!!current && (
        <>
          <label className="sp-check">
            <input
              type="checkbox"
              checked={selection.includeCurrentPremium}
              onChange={(e) =>
                update({
                  ...selection,
                  includeCurrentPremium: e.target.checked,
                })
              }
            />
            <span>Compare with current premium of {money(current)}</span>
          </label>
          {selection.includeCurrentPremium && !policy && (
            <MonthsCovered
              months={selection.currentMonths}
              update={(currentMonths) =>
                update({ ...selection, currentMonths })
              }
            />
          )}
        </>
      )}
      <p className="op-hint">
        Only the selected quotes and the wording above appear with the client
        and agency details. Remove any internal notes from the terms before
        review.
      </p>
    </>
  );
}

export function SubmissionReview({
  view,
  documentIds,
}: {
  view: AmsSubmissionPreview;
  documentIds: string[];
}) {
  return (
    <article className="sp-paper">
      <header>
        <small>
          {view.type === "comparison"
            ? "QUOTE COMPARISON"
            : "APPLICATION SUMMARY"}{" "}
          · {view.year}
        </small>
        <h3>{view.applicant}</h3>
        <strong>{view.line}</strong>
        {view.market && <p>Prepared for {view.market}</p>}
        <p>
          {view.agency}
          {view.contact && ` · ${view.contact}`}
        </p>
      </header>
      {view.sections.map((group) => (
        <section key={group.heading}>
          <h4>{group.heading}</h4>
          <dl>
            {group.fields.map((item, i) => (
              <div key={i}>
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {view.currentPremiumCents !== null && (
        <p>Current premium · {currentPrice(view)}</p>
      )}
      {view.options.map((option, i) => (
        <section key={i}>
          <div className="op-heading">
            <strong>{optionName(option)}</strong>
            <strong>{money(option.premiumCents)}</strong>
          </div>
          {priceNotes(view, option).map((note) => (
            <small className="sp-price-note" key={note}>
              {note}
            </small>
          ))}
          {option.terms && <p>{option.terms}</p>}
        </section>
      ))}
      {!!view.attachments.length && (
        <section>
          <h4>Enclosed documents</h4>
          {view.attachments.map((item, index) => (
            <p key={item.name}>
              <a
                className="sp-original"
                href={`/api/agency/documents/${documentIds[index]}/content${item.jpegOf ? "?as=jpeg" : ""}`}
                download
                aria-label={`Download ${item.jpegOf ? "" : "original "}${item.name}`}
              >
                <Download size={14} />
                {item.name}
              </a>{" "}
              ·{" "}
              {item.jpegOf
                ? `JPEG copy of ${item.jpegOf}`
                : `${Math.ceil(item.bytes / 1024)} KB`}
            </p>
          ))}
        </section>
      )}
      <footer>{view.notice}</footer>
    </article>
  );
}

export function PreparedFiles({
  book,
  record,
}: {
  book: Book;
  record: Opportunity;
}) {
  const files = ((book.documents || []) as Document[])
    .filter((file) => file.data.submissionOutput?.opportunityId === record.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!files.length) return null;
  return (
    <section className="sp-history">
      <h3>Prepared files</h3>
      <p className="op-hint">
        Saved copies reflect the version reviewed. Preparation does not record
        delivery.
      </p>
      {files.map((doc) => (
        <a
          key={doc.id}
          download
          href={`/api/agency/documents/${doc.id}/content`}
        >
          <FileText size={16} />
          <span>
            {doc.data.name}
            <small>
              {dateLabel(doc.createdAt)} at{" "}
              {new Date(doc.createdAt).toLocaleTimeString("en-US", {
                hour: "numeric",
                minute: "2-digit",
              })}{" "}
              · Revision{" "}
              {doc.data.submissionOutput?.sourceRevision}
            </small>
          </span>
          <Download size={16} />
        </a>
      ))}
    </section>
  );
}
