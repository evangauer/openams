"use client";

import { isHeicName } from "../photo-types";
import {
  outstandingRequirements,
  applicationTitle,
  type AmsSubmissionPreview,
  type AmsSubmissionReview,
} from "@openams/contracts";
import { Download, FileText } from "lucide-react";
import { dateLabel, money, type AmsRecord, type Book } from "./model";
import { quotedMarkets, type Opportunity } from "./opportunity-model";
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

export function packetBlockers(
  book: Book,
  record: Opportunity,
  marketId: string | null,
) {
  const d = record.data;
  return [
    ...(!d.preparation?.effectiveDate
      ? ["Enter the requested effective date."]
      : []),
    ...(!d.requestedCoverage && !requestedOn(book, d).coverages.length
      ? ["Enter the requested coverage."]
      : []),
    ...(d.missingInfo ? [d.missingInfo] : []),
    ...outstandingRequirements(d.preparation, marketId).map((item) =>
      [
        item.label,
        d.markets.find((m) => m.id === item.marketId)?.carrier,
        item.dueDate && `due ${dateLabel(item.dueDate)}`,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
  ];
}

export function PacketSelection({
  record,
  book,
  selection,
  update,
  edit,
}: {
  record: Opportunity;
  book: Book;
  selection: ApplicationChoice;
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
            {blockers.map((item, i) => (
              <li key={i}>{item}</li>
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

export function ComparisonSelection({
  record,
  selection,
  update,
}: {
  record: Opportunity;
  selection: ComparisonChoice;
  update: (value: ComparisonChoice) => void;
}) {
  const quotes = quotedMarkets(record.data.markets);
  const current = record.data.currentPremiumCents;
  return (
    <>
      <h3>Choose quotes for the client</h3>
      <p className="op-hint">
        Check limits, deductibles and exclusions. Edit the wording for this
        comparison without changing the original quote. Only selected options
        appear.
      </p>
      {!quotes.length && (
        <div className="sp-warning">
          Record a quote with a premium on the opportunity first.
        </div>
      )}
      {quotes.map((m) => {
        const item = selection.options.find((o) => o.marketId === m.id);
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
                          { marketId: m.id, terms: m.terms },
                        ],
                  })
                }
              />
              <strong>{m.carrier}</strong>
              <span>{money(m.premiumCents)}</span>
            </label>
            {item && (
              <label className="agency-field">
                <span>Client-facing terms</span>
                <textarea
                  required
                  rows={3}
                  maxLength={2000}
                  value={item.terms}
                  onChange={(e) =>
                    update({
                      ...selection,
                      options: selection.options.map((o) =>
                        o === item ? { ...o, terms: e.target.value } : o,
                      ),
                    })
                  }
                />
              </label>
            )}
          </div>
        );
      })}
      {current !== null && (
        <label className="sp-check">
          <input
            type="checkbox"
            checked={selection.includeCurrentPremium}
            onChange={(e) =>
              update({ ...selection, includeCurrentPremium: e.target.checked })
            }
          />
          <span>Compare with current premium of {money(current)}</span>
        </label>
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
        <p>Current premium · {money(view.currentPremiumCents)}</p>
      )}
      {view.options.map((option, i) => {
        const diff =
          view.currentPremiumCents === null
            ? null
            : option.premiumCents - view.currentPremiumCents;
        return (
          <section key={i}>
            <div className="op-heading">
              <strong>{option.carrier}</strong>
              <strong>{money(option.premiumCents)}</strong>
            </div>
            {diff !== null && (
              <small>
                {diff === 0
                  ? "Same as current"
                  : `${money(Math.abs(diff))} ${diff > 0 ? "above" : "below"} current`}
              </small>
            )}
            <p>{option.terms}</p>
          </section>
        );
      })}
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
              {dateLabel(doc.createdAt)} · Revision{" "}
              {doc.data.submissionOutput?.sourceRevision}
            </small>
          </span>
          <Download size={16} />
        </a>
      ))}
    </section>
  );
}
