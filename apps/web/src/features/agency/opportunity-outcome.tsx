"use client";

import { servicingPath } from "./servicing-model";
import { useState } from "react";
import {
  AMS_LOSS_REASONS,
  AmsOpportunityFollowUpSchema,
  amsCanWrite,
  opportunityDueDate,
  type AmsOpportunityFollowUp,
} from "@openams/contracts";
import { dateLabel, type AmsRecord } from "./model";
import { DueDate } from "./page-header";
import type { Opportunity } from "./opportunity-model";
import type { OpportunityProps } from "./opportunities";
import { sameAccount } from "./account-identity-model";

type Task = AmsRecord<"tasks">;
type Props = OpportunityProps & {
  record: Opportunity;
  today: string;
  task?: Task;
};

export function OutcomeFields({ record, book, session, today, task }: Props) {
  const [stage, setStage] = useState(task ? "lost" : "");
  const plan = record.data.followUp;
  const [mode, setMode] = useState<AmsOpportunityFollowUp["mode"] | "">(
    plan?.mode || "",
  );
  const [date, setDate] = useState(
    plan?.mode === "expiration" ? plan.nextExpiration : "",
  );
  const [lead, setLead] = useState(
    plan?.mode === "expiration" ? plan.leadDays : 90,
  );
  const proposed = AmsOpportunityFollowUpSchema.safeParse({
    mode,
    nextExpiration: date,
    leadDays: lead,
  });
  const due =
    proposed.success && date > today
      ? opportunityDueDate(proposed.data, today)
      : null;
  const issued = ((book.policies || []) as AmsRecord<"policies">[]).filter(
    (p) =>
      p.data.status === "active" &&
      sameAccount(book, p.data.accountId, record.data.accountId),
  );
  return (
    <div className="op-grid">
      {task ? (
        <label className="agency-field agency-span">
          <span>Follow-up owner</span>
          <select
            name="ownerId"
            required
            defaultValue={task.data.ownerId || ""}
          >
            <option value="">Choose an owner</option>
            {session.members
              .filter((m) => m.active && amsCanWrite(m.role, "tasks"))
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
        </label>
      ) : (
        <label className="agency-field agency-span">
          <span>Outcome</span>
          <select
            name="stage"
            required
            value={stage}
            onChange={(e) => setStage(e.target.value)}
          >
            <option value="">Choose outcome</option>
            {!record.data.binding && !record.data.renewal && (
              <option value="won">Won</option>
            )}
            <option value="lost">Lost</option>
          </select>
        </label>
      )}
      {stage === "won" && (
        <>
          <label className="agency-field agency-span">
            <span>Issued policy term</span>
            <select required name="policyId" defaultValue="">
              <option value="">Choose the corresponding issued term</option>
              {issued.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.data.number} · {p.data.carrier} · {p.data.line} ·{" "}
                  {dateLabel(p.data.effectiveDate)}
                </option>
              ))}
            </select>
          </label>
          <p className="agency-span op-hint">
            {issued.length
              ? "Link the matching term. Recording this win does not change the policy."
              : "No issued policy is on this account yet. Go back and choose Record sale to add it."}
          </p>
        </>
      )}
      {stage === "lost" && (
        <>
          {!task && (
            <label className="agency-field agency-span">
              <span>Main reason for the loss</span>
              <select required name="lossReason" defaultValue="">
                <option value="">Choose the closest reason</option>
                {Object.entries(AMS_LOSS_REASONS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="agency-field agency-span">
            <span>Follow-up</span>
            <select
              required
              name="mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              <option value="">Choose how to follow up</option>
              <option value="expiration">Before a confirmed expiration</option>
              <option value="manual">Manual review date</option>
              <option value="do_not_contact">Do not contact</option>
            </select>
          </label>
          {mode === "expiration" && (
            <>
              <label className="agency-field">
                <span>Confirmed next expiration</span>
                <input
                  type="date"
                  required
                  name="nextExpiration"
                  min={today}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
              <label className="agency-field">
                <span>Days before expiration</span>
                <input
                  type="number"
                  required
                  min={1}
                  max={365}
                  name="leadDays"
                  defaultValue={lead}
                  onChange={(e) => setLead(Number(e.target.value))}
                />
              </label>
              <p className="agency-span op-hint">
                {due
                  ? `Review due ${dateLabel(due)}${due === today ? " (today)" : ""}.`
                  : "Use a confirmed future expiration. If unknown, choose manual review."}
              </p>
            </>
          )}
          {mode === "manual" && (
            <label className="agency-field agency-span">
              <span>Review date</span>
              <input
                type="date"
                required
                name="dueDate"
                min={today}
                defaultValue={task?.data.dueDate || ""}
              />
            </label>
          )}
          {mode && (
            <p className="agency-span op-notice">
              {mode === "do_not_contact"
                ? task
                  ? "Close this follow-up task and cancel its reminders."
                  : "No follow-up task will be created for this opportunity."
                : task
                  ? "Update the existing task and its reminder."
                  : "The producer gets one task with a reminder on the due date."}{" "}
              No message will be sent.
            </p>
          )}
        </>
      )}
      <label className="agency-field agency-span">
        <span>
          {task
            ? "Reason for change"
            : stage === "lost"
              ? "What happened"
              : "Outcome reason"}
        </span>
        <textarea rows={3} maxLength={2000} name="reason" required />
      </label>
    </div>
  );
}

export function outcomeData(form: FormData, task?: Task) {
  if (!task && form.get("stage") === "won")
    return { stage: "won", policyId: form.get("policyId") };
  const mode = form.get("mode");
  const followUp =
    mode === "expiration"
      ? {
          mode,
          nextExpiration: form.get("nextExpiration"),
          leadDays: Number(form.get("leadDays")),
        }
      : mode === "manual"
        ? { mode, dueDate: form.get("dueDate") }
        : { mode };
  return task
    ? { taskVersion: task.version, ownerId: form.get("ownerId"), followUp }
    : { stage: "lost", followUp, lossReason: form.get("lossReason") || null };
}

export function OutcomeHistory({
  record,
  book,
  task,
  open,
  session,
  today,
  navigate,
  close,
}: Props & { close: (then?: () => void) => void }) {
  const d = record.data;
  const policy = (book.policies as AmsRecord<"policies">[] | undefined)?.find(
    (p) => p.id === d.policyId,
  );
  const plan = d.followUp;
  return (
    <section className="op-notice">
      <strong>
        {d.stage === "won" ? "Won" : "Lost"}
        {d.stage === "lost" && d.lossReason
          ? ` · ${AMS_LOSS_REASONS[d.lossReason]}`
          : ""}{" "}
        · {dateLabel(d.closedAt)}
      </strong>
      <p>{d.outcomeReason}</p>
      {policy && (
        <button
          type="button"
          className="op-link"
          onClick={() => close(() => open(policy))}
        >
          Open policy {policy.data.number} · {policy.data.carrier}
        </button>
      )}
      {policy && (
        <button
          type="button"
          className="op-link"
          onClick={() => navigate(servicingPath(policy.id))}
        >
          Post-bind servicing
        </button>
      )}
      {plan?.mode === "do_not_contact" ? (
        <strong>Do not contact for this opportunity</strong>
      ) : (
        plan && (
          <>
            {plan.mode === "expiration" && (
              <p>
                Confirmed expiration {dateLabel(plan.nextExpiration)} ·{" "}
                {plan.leadDays} days’ notice
              </p>
            )}
            {task ? (
              <button
                type="button"
                className="op-link"
                onClick={() => close(() => open(task))}
              >
                {task.data.status === "done" ? "Completed" : "Review"} ·{" "}
                <DueDate
                  date={task.data.dueDate}
                  day={today}
                  done={task.data.status === "done"}
                />{" "}
                ·{" "}
                {session.members.find((m) => m.id === task.data.ownerId)
                  ?.name || "Check owner"}{" "}
                · Open task
              </button>
            ) : (
              <p>Follow-up task unavailable. Review archived tasks.</p>
            )}
          </>
        )
      )}
    </section>
  );
}
