"use client";

import { useState } from "react";
import { Download, FileText } from "lucide-react";
import {
  applicationTitle,
  applicationRows,
  applicationValues,
  applicationSourceLabel,
  amsSubmissionAnswers,
  listedItems,
  unlistedItems,
  withoutItems,
  type ApplicationDraft,
  type AmsSubmissionReviewResult,
} from "@openams/contracts";
import {
  ApplicationFields,
  Original,
  type Template,
} from "./application-fields";
import { accountItems } from "./contents-model";
import { findAccount, type Book, type AmsRecord } from "./model";
import { canonicalAccountId } from "./account-identity-model";
import type { Opportunity, Intake } from "./opportunity-model";
import { requestedOn } from "./sale-model";

export function formEditor(
  book: Book,
  deal: Opportunity,
  agency: string,
  templateId: string,
  changes?: ApplicationDraft["overrides"],
) {
  const templates = (book.applicationtemplates || []) as Template[];
  const available = templates.filter(
    (t) => !t.archivedAt && !t.data.revokedAt && t.data.approval,
  );
  const selected =
    available.find((t) => t.id === templateId) ||
    (!templateId ? available[0] : undefined);
  const drafts = deal.data.applicationDrafts || [];
  const draft = drafts.find((d) => d.templateId === selected?.id);
  const overrides = changes ?? draft?.overrides ?? {};
  const account = findAccount(
    book,
    canonicalAccountId(book, deal.data.accountId),
  );
  const workspace = book.workspace?.find((r) => r.id === "agency") as
    AmsRecord<"workspace"> | undefined;
  const requested = requestedOn(book, deal.data);
  const items = listedItems(
    requested.exposureIds,
    accountItems(book, deal.data.accountId),
  );
  const on = {
    contents: withoutItems(
      requested,
      new Set(
        requested.exposureIds.filter(
          (id) => !items.some((item) => item.id === id),
        ),
      ),
    ),
    items,
  };
  const rows =
    selected && account
      ? applicationRows(
          selected.data,
          applicationValues(
            account.data,
            workspace?.data,
            agency,
            deal.data,
            on,
          ),
          overrides,
        )
      : [];
  const missing = rows.filter((r) => r.missing || r.problem);
  const filled = rows.filter((r) => r.filled).length;
  const intake = (book.formsubmissions as Intake[] | undefined)?.find(
    (i) => i.id === deal.data.formSubmissionId,
  );
  const keys = deal.data.preparation?.answerKeys || [];
  const answers =
    intake && keys.length
      ? amsSubmissionAnswers(intake.data).filter((a) => keys.includes(a.key))
      : [];
  const selection = selected
    ? {
        type: "form" as const,
        templateId: selected.id,
        templateVersion: selected.version,
      }
    : null;
  return {
    templates,
    available,
    selected,
    selection,
    overrides,
    rows,
    missing,
    filled,
    answers,
    unlisted: unlistedItems(
      rows.map((row) => row.map.source),
      on,
    ),
    updated: selected
      ? [
          ...drafts.filter((d) => d.templateId !== selected.id),
          {
            templateId: selected.id,
            templateVersion: selected.version,
            overrides,
          },
        ]
      : drafts,
  };
}

/** Says what a form had no room for, so nobody reads it as the whole list. */
export function Unlisted({
  rows,
}: {
  rows: ReturnType<typeof unlistedItems>;
}) {
  return rows.length ? (
    <div className="sp-warning" role="status">
      <strong>This form can’t list everything</strong>
      {rows.map(({ many, places, listed }) => (
        <p key={many}>
          It has room for {places} of {listed} {many}. List the rest on an
          attached schedule.
        </p>
      ))}
    </div>
  ) : null;
}

export function ApplicationEditor({
  editor,
  choose,
  change,
  manage,
  dirty,
}: {
  editor: ReturnType<typeof formEditor>;
  choose: (id: string) => void;
  change: (overrides: ApplicationDraft["overrides"]) => void;
  manage?: () => void;
  dirty: boolean;
}) {
  const {
    available,
    selected,
    rows,
    filled,
    missing,
    overrides,
    answers,
    unlisted,
  } = editor;
  const [filter, setFilter] = useState("all");
  // Keep the current input mounted as it becomes valid while typing.
  const [editing, setEditing] = useState<number>();
  function set(i: number, value?: string | boolean) {
    setEditing(i);
    const next = { ...overrides };
    if (value === undefined) delete next[i];
    else next[i] = value;
    change(next);
  }
  return (
    <>
      <div className="op-heading">
        <h3>Application forms</h3>
        {manage && (
          <button
            className="agency-button"
            type="button"
            disabled={dirty}
            onClick={manage}
          >
            Manage templates
          </button>
        )}
      </div>
      {!available.length ? (
        <div className="sp-callout">
          <strong>No approved editions yet</strong>
          <p>
            An administrator or manager can add an authorized blank PDF and map
            the fields once for the agency. Start with the applicant information
            form, then add the sections for the requested lines.
          </p>
        </div>
      ) : (
        <>
          <label className="agency-field">
            <span>Form and edition</span>
            <select
              disabled={dirty}
              value={selected?.id || ""}
              onChange={(e) => {
                setEditing(undefined);
                setFilter("all");
                choose(e.target.value);
              }}
            >
              {!selected && (
                <option value="">Select an approved edition</option>
              )}
              {available.map((t) => (
                <option key={t.id} value={t.id}>
                  {applicationTitle(t.data)} · {t.data.sha256.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <>
              <div className="af-bar af-progress">
                <Original template={selected} />
                <small>
                  {filled} filled · {missing.length} to review
                </small>
              </div>
              <Unlisted rows={unlisted} />
              <p className="op-hint">
                Edits here apply only to this opportunity and edition. Review
                all required answers and leave signatures blank.
              </p>
              <div className="af-filter">
                {Object.entries({
                  all: "All fields",
                  missing: "Needs review",
                  edited: "Edited",
                }).map(([key, label]) => (
                  <button
                    type="button"
                    aria-pressed={filter === key}
                    key={key}
                    onClick={() => {
                      setEditing(undefined);
                      setFilter(key);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <ApplicationFields
                key={selected.id}
                fields={selected.data.fields}
                labels={(i) => rows[i]?.label || ""}
                show={(i) =>
                  !!rows[i] &&
                  (filter === "missing"
                    ? editing === i || !!(rows[i].missing || rows[i].problem)
                    : filter === "edited"
                      ? rows[i].custom
                      : true)
                }
              >
                {(i) => {
                  const { map, field, label, custom, problem, value, missing } =
                    rows[i];
                  const title = `${label}${map.required ? " *" : ""}`;
                  return (
                    <>
                      <div className="af-bar">
                        <small>
                          Page {field.page} ·{" "}
                          {custom ? "Edited" : applicationSourceLabel(map.source)}
                          {map.label && ` · ${field.key}`}
                        </small>
                        {custom && (
                          <button
                            type="button"
                            className="op-link"
                            onClick={() => set(i)}
                          >
                            {map.source === "manual" ? "Clear" : "Use source"}
                          </button>
                        )}
                      </div>
                      {map.source === "skip" ? (
                        <p className="op-hint">{label} · Left blank</p>
                      ) : field.checkbox && map.required ? (
                        <label className="agency-field">
                          <span>{title}</span>
                          <select
                            value={custom ? String(value) : ""}
                            onChange={(e) =>
                              set(
                                i,
                                e.target.value
                                  ? e.target.value === "true"
                                  : undefined,
                              )
                            }
                          >
                            <option value="">
                              Choose how to mark this box
                            </option>
                            <option value="true">Check the box</option>
                            <option value="false">Leave unchecked</option>
                          </select>
                        </label>
                      ) : field.checkbox ? (
                        <label className="sp-check">
                          <input
                            type="checkbox"
                            checked={value === true}
                            onChange={(e) => set(i, e.target.checked)}
                          />
                          {title}
                        </label>
                      ) : (
                        <label className="agency-field">
                          <span>{title}</span>
                          {field.multiline ? (
                            <textarea
                              rows={3}
                              value={String(value)}
                              maxLength={field.limit || 4000}
                              onChange={(e) => set(i, e.target.value)}
                            />
                          ) : (
                            <input
                              value={String(value)}
                              maxLength={field.limit || 4000}
                              onChange={(e) => set(i, e.target.value)}
                            />
                          )}
                        </label>
                      )}
                      {(problem || missing) && (
                        <small className="af-error">
                          {problem || "Required before review"}
                        </small>
                      )}
                      {answers.length > 0 &&
                        map.source === "manual" &&
                        !field.checkbox && (
                          <label className="agency-field af-answer">
                            <select
                              aria-label={`Copy intake answer into ${label}`}
                              value=""
                              onChange={(e) => {
                                const answer = answers.find(
                                  (a) => a.key === e.target.value,
                                );
                                if (answer) set(i, answer.value);
                              }}
                            >
                              <option value="">
                                Copy a selected intake answer…
                              </option>
                              {answers.map((a) => (
                                <option key={a.key} value={a.key}>
                                  {a.label} · {a.value.slice(0, 55)}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                    </>
                  );
                }}
              </ApplicationFields>
            </>
          )}
        </>
      )}
    </>
  );
}

export function ApplicationPreview({
  review,
  opened,
}: {
  review: AmsSubmissionReviewResult;
  opened: () => void;
}) {
  function download() {
    if (!review.formPdf) return;
    const data = Uint8Array.from(atob(review.formPdf), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(
      new Blob([data], { type: "application/pdf" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "Application-review.pdf";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    opened();
  }
  return (
    <div className="sp-result">
      <FileText size={32} />
      <strong>{review.preview.formTitle}</strong>
      <p>
        {review.preview.applicant} · {review.preview.line}
      </p>
      <p>
        Download the filled PDF and check every printed page, including limits,
        checkboxes and any blanks. Signatures and delivery are separate.
      </p>
      <button
        type="button"
        className="agency-button"
        disabled={!review.formPdf}
        onClick={download}
      >
        <Download size={16} />
        Download review PDF
      </button>
    </div>
  );
}
