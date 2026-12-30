"use client";
import { amsCanWrite } from "@openams/contracts";
import { useId, useMemo } from "react";
import { sameAccount } from "./account-identity-model";
import { carrierNameOptions } from "./carrier-model";
import { accountItems, contentsSummary, draftItems } from "./contents-model";
import {
  dateLabel,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import { dollarsToCents } from "./opportunity-model";
import { ContentsEditor } from "./policy-contents";
import {
  addMonths,
  changeIssued,
  lineNames,
  listedRate,
  type IssuedFields,
} from "./sale-model";
import "./picker.css";

export function LineNames({ id }: { id: string }) {
  return (
    <datalist id={id}>
      {lineNames.map((name) => (
        <option key={name} value={name} />
      ))}
    </datalist>
  );
}

/** A policy the carrier has issued, filled in as far as the records behind it allow. */
export function IssuedPolicyFields({
  fields,
  set,
  book,
  session,
  accountId,
  renewed = "",
  copied = false,
}: {
  fields: IssuedFields;
  set: (fields: IssuedFields) => void;
  book: Book;
  session: AgencySession;
  accountId: string;
  /** The expiring policy's carrier, when this is a renewal. */
  renewed?: string;
  /** The coverages are the expiring policy's, not what was quoted. */
  copied?: boolean;
}) {
  const id = useId();
  const change = (patch: Partial<IssuedFields>) =>
    set(changeIssued(book, fields, patch, renewed));
  const text = (
    key: Exclude<keyof IssuedFields, "contents">,
    props?: React.InputHTMLAttributes<HTMLInputElement>,
  ) => (
    <input
      maxLength={500}
      value={fields[key]}
      onChange={(e) => change({ [key]: e.target.value })}
      {...props}
    />
  );
  const amount = (key: "premium" | "tax" | "fee", required = false) =>
    text(key, { type: "number", min: 0, step: "0.01", required });
  const items = useMemo(() => accountItems(book, accountId), [book, accountId]);
  const listed = listedRate(book, fields.carrier, renewed);
  const documents = ((book.documents || []) as AmsRecord<"documents">[])
    .filter(
      (d) =>
        !d.archivedAt &&
        !d.data.submissionOutput &&
        sameAccount(book, d.data.accountId, accountId),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const named = documents.find((d) => d.id === fields.sourceDocumentId);
  const producers = session.members.filter(
    (m) =>
      m.id === fields.producerId ||
      (m.active && amsCanWrite(m.role, "opportunities")),
  );
  return (
    <div className="op-grid">
      <label className="agency-field">
        <span>Policy number</span>
        {text("number", { required: true, autoComplete: "off" })}
      </label>
      <label className="agency-field">
        <span>Line of business</span>
        {text("line", { required: true, list: `${id}-lines` })}
        <LineNames id={`${id}-lines`} />
      </label>
      <label className="agency-field">
        <span>Writing carrier</span>
        {text("carrier", {
          required: true,
          list: `${id}-carriers`,
          autoComplete: "off",
        })}
        <datalist id={`${id}-carriers`}>
          {carrierNameOptions(book).map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </label>
      <label className="agency-field">
        <span>Term premium ($)</span>
        {amount("premium", true)}
      </label>
      <label className="agency-field">
        <span>Effective date</span>
        {text("effectiveDate", { type: "date", required: true })}
      </label>
      <div className="agency-field">
        <span id={`${id}-expires`}>Expiration date</span>
        {text("expirationDate", {
          "aria-labelledby": `${id}-expires`,
          type: "date",
          required: true,
        })}
        {fields.effectiveDate && (
          <div className="agency-quick-dates" role="group" aria-label="Term">
            {([6, 12] as const).map((months) => {
              const date = addMonths(fields.effectiveDate, months);
              return (
                <button
                  key={months}
                  type="button"
                  aria-pressed={fields.expirationDate === date}
                  onClick={() => change({ expirationDate: date })}
                >
                  {months === 6 ? "6 months" : "1 year"}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <label className="agency-field">
        <span>Producer</span>
        <select
          value={fields.producerId}
          onChange={(e) => change({ producerId: e.target.value })}
        >
          <option value="">Not assigned</option>
          {producers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <label className="agency-field">
        <span>Commission rate (%)</span>
        {text("rate", { inputMode: "decimal" })}
        <small className="op-hint">
          {listed && listed === fields.rate
            ? "From your carrier directory."
            : "Sets the expected commission."}
        </small>
      </label>
      {documents.length > 0 && (
        <label className="agency-field">
          <span>Issued policy on file</span>
          <select
            value={fields.sourceDocumentId}
            onChange={(e) => {
              const file = documents.find((d) => d.id === e.target.value);
              change({
                sourceDocumentId: e.target.value,
                // The file says where the confirmation is, unless someone wrote it.
                ...((!fields.sourceReference ||
                  fields.sourceReference === named?.data.name) && {
                  sourceReference: file?.data.name || "",
                }),
              });
            }}
          >
            <option value="">Not on this account yet</option>
            {documents.map((d) => (
              <option key={d.id} value={d.id}>
                {d.data.name} · {dateLabel(d.createdAt)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className={`agency-field${documents.length ? "" : " agency-span"}`}>
        <span>Carrier confirmation</span>
        {text("sourceReference", {
          required: true,
          placeholder: "Declarations page, binder or email, and where it is",
        })}
      </label>
      <details className="agency-span issued-more" open={copied || undefined}>
        <summary>
          What it covers{" "}
          <small>
            {contentsSummary(
              fields.contents,
              draftItems(fields.contents, items),
            ) || "Coverages, vehicles, drivers, property, lienholders"}
          </small>
        </summary>
        {copied && (
          <p className="bind-block">
            These limits and deductibles are from the expiring policy. Change
            them to what the carrier issued.
          </p>
        )}
        <ContentsEditor
          line={fields.line}
          draft={fields.contents}
          set={(contents) => change({ contents })}
          saved={items}
          book={book}
          premiumCents={dollarsToCents(fields.premium)}
        />
      </details>
      <details className="agency-span issued-more">
        <summary>
          Billing, taxes, fees and notes{" "}
          <small>
            {fields.billing === "agency" ? "Agency bill" : "Direct bill"}
          </small>
        </summary>
        <div className="op-grid">
          <label className="agency-field">
            <span>Billing</span>
            <select
              value={fields.billing}
              onChange={(e) =>
                change({ billing: e.target.value as IssuedFields["billing"] })
              }
            >
              <option value="direct">Direct bill</option>
              <option value="agency">Agency bill</option>
            </select>
          </label>
          <label className="agency-field">
            <span>MGA / wholesaler</span>
            {text("mga")}
          </label>
          <label className="agency-field">
            <span>Taxes ($)</span>
            {amount("tax")}
          </label>
          <label className="agency-field">
            <span>Fees ($)</span>
            {amount("fee")}
          </label>
          <label className="agency-field agency-span">
            <span>Internal notes</span>
            <textarea
              rows={2}
              maxLength={10_000}
              value={fields.notes}
              onChange={(e) => change({ notes: e.target.value })}
            />
          </label>
        </div>
      </details>
    </div>
  );
}
