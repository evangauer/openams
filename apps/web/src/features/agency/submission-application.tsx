"use client";

import {
  amsSubmissionAnswers,
  contentsOf,
  isRenewalItem,
  AmsSubmissionPreparationSchema,
  outstandingRequirements,
  sameLine,
  type AmsPolicyItem,
  type AmsSubmissionPreparation,
} from "@openams/contracts";
import { Plus, X } from "lucide-react";
import { useMemo } from "react";
import { sameAccount } from "./account-identity-model";
import {
  accountItems,
  contentsSummary,
  draftItems,
  finishContents,
  startContents,
  type ContentsDraft,
  type Exposure,
} from "./contents-model";
import { dateLabel, type AmsRecord, type Book } from "./model";
import type { Intake, Opportunity } from "./opportunity-model";
import { ContentsEditor } from "./policy-contents";
import { requestedOn } from "./sale-model";

type Requirement = AmsSubmissionPreparation["requirements"][number];
type Draft = Pick<
  Opportunity["data"],
  "requestedCoverage" | "missingInfo" | "documentIds"
> & {
  preparation: AmsSubmissionPreparation;
  /** What to cover, once someone changes it here. */
  contents?: ContentsDraft;
};
export function applicationDraft(record: Opportunity): Draft {
  const { requestedCoverage, missingInfo, documentIds, preparation } =
    record.data;
  return {
    requestedCoverage,
    missingInfo,
    documentIds,
    preparation: preparation || AmsSubmissionPreparationSchema.parse({}),
  };
}
/** What to save, or the first thing to fix. */
export function preparedApplication(
  { contents, ...data }: Draft,
  saved: Exposure[],
): { data: Omit<Draft, "contents">; items?: AmsPolicyItem[] } | { problem: string } {
  if (!contents) return { data };
  const finished = finishContents(contents, saved);
  if ("problem" in finished) return finished;
  const { forms: _none, ...requested } = finished.contents;
  return {
    data: {
      ...data,
      preparation: { ...data.preparation, contents: requested },
    },
    ...(finished.items.length && { items: finished.items }),
  };
}
export function toggle(list: string[], id: string) {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

type Props = {
  record: Opportunity;
  book: Book;
  draft: Draft;
  update: (next: Draft) => void;
  today: string;
};
export function SubmissionApplication({
  record,
  book,
  draft,
  update,
  today,
}: Props) {
  const data = record.data;
  const p = draft.preparation;
  const intake = ((book.formsubmissions || []) as Intake[]).find(
    (f) =>
      f.id === data.formSubmissionId &&
      f.data.status === "filed" &&
      sameAccount(book, data.accountId, f.data.accountId),
  );
  const items = useMemo(
    () => accountItems(book, data.accountId),
    [book, data.accountId],
  );
  const contents = useMemo(
    () => draft.contents || startContents(requestedOn(book, data)),
    [draft.contents, book, data],
  );
  const summary = contentsSummary(contents, draftItems(contents, items));
  // A client moving to another carrier usually wants what they have now.
  const policies = (
    summary ? [] : ((book.policies || []) as AmsRecord<"policies">[])
  ).filter(
    (policy) =>
      !policy.archivedAt &&
      policy.data.coverages.length + policy.data.exposureIds.length > 0 &&
      sameLine(policy.data.line, data.line) &&
      sameAccount(book, policy.data.accountId, data.accountId),
  );
  const cover = (next: ContentsDraft) => update({ ...draft, contents: next });
  const documents = ((book.documents || []) as AmsRecord<"documents">[]).filter(
    (d) =>
      !d.data.submissionOutput &&
      sameAccount(book, d.data.accountId, data.accountId),
  );
  const patch = (changes: Partial<AmsSubmissionPreparation>) =>
    update({ ...draft, preparation: { ...p, ...changes } });
  const change = (id: string, changes: Partial<Requirement>) =>
    patch({
      requirements: p.requirements.map((item) =>
        item.id === id ? { ...item, ...changes } : item,
      ),
    });
  const open = outstandingRequirements(p);
  const editableRequirements = p.requirements.filter(
    (item) => !data.renewal || !isRenewalItem(item.id),
  );
  function add(label = "") {
    patch({
      requirements: [
        ...p.requirements,
        {
          id: crypto.randomUUID(),
          status: "needed",
          marketId: null,
          label,
          note: "",
          dueDate: null,
        },
      ],
    });
  }
  return (
    <div className="sp-application">
      <div className="op-heading">
        <h3>Application details</h3>
        <small>Reused across markets</small>
      </div>
      <div className="op-grid">
        <label className="agency-field">
          <span>Requested effective date</span>
          <input
            type="date"
            min={data.renewal ? data.expirationDate || undefined : undefined}
            value={p.effectiveDate || ""}
            onChange={(e) => patch({ effectiveDate: e.target.value || null })}
          />
        </label>
        <label className="agency-field agency-span">
          <span>Requested coverage and limits, in words</span>
          <textarea
            rows={3}
            maxLength={10000}
            value={draft.requestedCoverage}
            onChange={(e) =>
              update({ ...draft, requestedCoverage: e.target.value })
            }
          />
        </label>
        <label className="agency-field agency-span">
          <span>Business operations</span>
          <textarea
            rows={2}
            maxLength={10000}
            value={p.operations}
            onChange={(e) => patch({ operations: e.target.value })}
          />
        </label>
      </div>
      <details className="sp-disclosure">
        <summary>What to cover · {summary || "nothing listed yet"}</summary>
        <p className="op-hint">
          Fills the forms and the market packet, and the policy once it is sold.
          {data.renewal &&
            !data.preparation?.contents &&
            !draft.contents &&
            " This is what the expiring policy covers. Once you change it here, later changes to that policy no longer reach this application."}
        </p>
        {policies.length > 0 && (
          <div className="pc-existing">
            <span>Start from a policy on this account</span>
            <div className="pc-actions">
              {policies.map((policy) => (
                <button
                  key={policy.id}
                  type="button"
                  className="pc-add"
                  onClick={() => cover(startContents(contentsOf(policy.data)))}
                >
                  {policy.data.number} · {policy.data.carrier}
                </button>
              ))}
            </div>
          </div>
        )}
        <ContentsEditor
          line={data.line}
          draft={contents}
          set={cover}
          saved={items}
          book={book}
          request
        />
      </details>
      {intake && (
        <details className="sp-disclosure">
          <summary>
            Filed intake · {p.answerKeys.length} answers selected
          </summary>
          <p className="op-hint">
            Only check answers that belong in every carrier packet for this
            line. Leave unrelated or sensitive fields unchecked.
          </p>
          {amsSubmissionAnswers(intake.data).map((answer) => (
            <label key={answer.key} className="sp-check">
              <input
                type="checkbox"
                checked={p.answerKeys.includes(answer.key)}
                onChange={() =>
                  patch({ answerKeys: toggle(p.answerKeys, answer.key) })
                }
              />
              <span>
                {answer.label}
                <small>{answer.value}</small>
              </span>
            </label>
          ))}
        </details>
      )}
      <details className="sp-disclosure">
        <summary>
          Supporting documents · {draft.documentIds.length} linked
        </summary>
        <p className="op-hint">
          Link account files here, then choose which originals to include for
          each market. Upload new documents in the account’s Files tab.
        </p>
        {documents.map((file) => (
          <label key={file.id} className="sp-check">
            <input
              type="checkbox"
              checked={draft.documentIds.includes(file.id)}
              onChange={() =>
                update({
                  ...draft,
                  documentIds: toggle(draft.documentIds, file.id),
                })
              }
            />
            <span>
              {file.data.name}
              <small>{dateLabel(file.createdAt)}</small>
            </span>
          </label>
        ))}
      </details>
      <div className="op-heading sp-separator">
        <h3>
          Requirements <small>{open.length} open</small>
        </h3>
        {p.requirements.length < 40 && (
          <button type="button" className="agency-button" onClick={() => add()}>
            <Plus size={14} />
            Add requirement
          </button>
        )}
      </div>
      <p className="op-hint">
        Internal only. A requested item stays open until received or waived.
        Marking it requested does not send a message.
      </p>
      {!p.requirements.length && (
        <div className="sp-suggestions">
          {["Loss history", "Current declarations", "Signed application"].map(
            (label) => (
              <button
                type="button"
                className="agency-button"
                key={label}
                onClick={() => add(label)}
              >
                <Plus size={13} />
                {label}
              </button>
            ),
          )}
        </div>
      )}
      <label className="agency-field sp-missing">
        <span>Missing information for all markets</span>
        <textarea
          value={draft.missingInfo}
          rows={2}
          maxLength={10000}
          onChange={(e) => update({ ...draft, missingInfo: e.target.value })}
        />
      </label>
      {data.renewal && (
        <div className="op-notice">
          <strong>Shared renewal review</strong>
          {p.requirements
            .filter((item) => isRenewalItem(item.id))
            .map((item) => (
              <p key={item.id}>
                {item.label} · {item.status}
              </p>
            ))}
          <p>Manage these items in Renewal marketing.</p>
        </div>
      )}
      {editableRequirements.map((item, index) => (
        <fieldset
          key={item.id}
          className="op-market"
          aria-label={`Requirement ${index + 1}`}
        >
          <div className="op-heading">
            <strong>
              Item {index + 1}{" "}
              {item.dueDate && item.dueDate < today && open.includes(item) && (
                <span className="sp-overdue">Overdue</span>
              )}
            </strong>
            <button
              type="button"
              className="op-link"
              onClick={() =>
                patch({
                  requirements: p.requirements.filter((r) => r.id !== item.id),
                })
              }
            >
              <X size={13} />
              Remove
            </button>
          </div>
          <div className="op-grid">
            <label className="agency-field">
              <span>Required item</span>
              <input
                required
                value={item.label}
                maxLength={500}
                onChange={(e) => change(item.id, { label: e.target.value })}
              />
            </label>
            <label className="agency-field">
              <span>Applies to</span>
              <select
                value={item.marketId || ""}
                onChange={(e) =>
                  change(item.id, { marketId: e.target.value || null })
                }
              >
                <option value="">All markets</option>
                {data.markets.map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.carrier}
                  </option>
                ))}
              </select>
            </label>
            <label className="agency-field">
              <span>Item status</span>
              <select
                value={item.status}
                onChange={(e) =>
                  change(item.id, {
                    status: e.target.value as Requirement["status"],
                  })
                }
              >
                <option value="needed">Needed</option>
                <option value="requested">Requested</option>
                <option value="received">Received</option>
                <option value="waived">Waived</option>
              </select>
            </label>
            <label className="agency-field">
              <span>Due date</span>
              <input
                type="date"
                value={item.dueDate || ""}
                onChange={(e) =>
                  change(item.id, { dueDate: e.target.value || null })
                }
              />
            </label>
            <label className="agency-field agency-span">
              <span>
                {item.status === "waived"
                  ? "Reason for waiver"
                  : "Internal note"}
              </span>
              <input
                required={item.status === "waived"}
                maxLength={500}
                value={item.note}
                onChange={(e) => change(item.id, { note: e.target.value })}
              />
            </label>
          </div>
        </fieldset>
      ))}
    </div>
  );
}
