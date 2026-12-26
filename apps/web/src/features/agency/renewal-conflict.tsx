"use client";

import { useEffect, useRef, useState } from "react";
import { AmsRenewalSheetSchema, isRenewalClosed } from "@openams/contracts";
import {
  human,
  money,
  readAll,
  request,
  type AgencySession,
  type AmsRecord,
} from "./model";
import { caseStep, compareEdits } from "./renewal-steps";
import type { Plan } from "./renewal-dashboard-model";

type Sheet = AmsRecord<"renewalsheets">;
type Renewal = AmsRecord<"renewals">;
type Step = ReturnType<typeof caseStep>;
type Snapshot = { sheet?: Sheet; renewal?: Renewal };

function describe(
  key: keyof Plan,
  data: Partial<Plan>,
  session: AgencySession,
) {
  if (key === "ownerId")
    return (
      session.members.find((m) => m.id === data.ownerId)?.name || "Unassigned"
    );
  if (key === "items")
    return (
      data.items
        ?.map((item) =>
          [
            item.title,
            item.from,
            item.received ? "received" : "missing",
            item.documentId && "file linked",
          ]
            .filter(Boolean)
            .join(" · "),
        )
        .join(", ") || "None"
    );
  if (key === "markets")
    return (
      data.markets
        ?.map((m) =>
          [
            m.carrier,
            m.access,
            human(m.status),
            m.premiumCents !== null && money(m.premiumCents),
            m.followUp,
            m.followUpDate,
            m.declineReason,
          ]
            .filter(Boolean)
            .join(" · "),
        )
        .join(", ") || "None"
    );
  if (key === "stepDone") return data.stepDone ? "Complete" : "Open";
  return String(data[key] || "None");
}

export function RenewalConflict({
  session,
  sheet,
  renewal,
  draft,
  edit,
  resume,
}: Snapshot & {
  session: AgencySession;
  draft: Plan;
  edit?: Step;
  resume: (latest: Snapshot, plan: Plan, step?: Step) => void;
}) {
  const [latest, setLatest] = useState<Snapshot>();
  const [error, fail] = useState("");
  const [attempt, retry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    heading.current?.focus();
    async function load() {
      const get = async <T extends Sheet | Renewal>(record: T) =>
        (
          await request<{ record: T }>(`records/${record.kind}/${record.id}`, {
            signal,
          })
        ).record;
      // Two people can open a date before either has saved a sheet.
      const saved = sheet
        ? await get(sheet)
        : (
            (await readAll(
              "renewalsheets",
              { accountId: draft.accountId },
              signal,
            )) as Sheet[]
          ).find(
            (s) =>
              s.data.accountId === draft.accountId &&
              s.data.expirationDate === draft.expirationDate,
          );
      const current = renewal && (await get(renewal));
      if (!signal.aborted) setLatest({ sheet: saved, renewal: current });
    }
    load().catch(() => {
      if (!signal.aborted)
        fail(
          "Could not retrieve the latest changes. Your draft is still here.",
        );
    });
    return () => controller.abort();
  }, [sheet, renewal, draft.accountId, draft.expirationDate, attempt]);
  const start =
    sheet?.data ||
    AmsRenewalSheetSchema.parse({
      accountId: draft.accountId,
      expirationDate: draft.expirationDate,
    });
  const saved = latest?.sheet?.data || start;
  const plan = compareEdits(start, draft, saved);
  const current = latest?.renewal;
  const now = current && caseStep(current);
  const step =
    renewal && now && edit && compareEdits(caseStep(renewal), edit, now);
  const review = current?.data.premiumReview;
  const locked =
    latest?.sheet?.archivedAt ||
    current?.archivedAt ||
    (current &&
      (isRenewalClosed(current.data.stage) ||
        (review && review.status !== "reviewed")));
  const overlap = plan.conflicts.length || step?.conflicts.length;
  return (
    <section className="rd-card rd-conflict" aria-labelledby="rd-conflict">
      <h2 tabIndex={-1} id="rd-conflict" ref={heading}>
        Someone else saved changes
      </h2>
      {error ? (
        <p role="alert">
          {error}{" "}
          <button
            type="button"
            className="rd-link"
            onClick={() => {
              fail("");
              retry((n) => n + 1);
            }}
          >
            Try again
          </button>
        </p>
      ) : !latest ? (
        <p role="status">Checking the latest version…</p>
      ) : (
        <>
          {now && (
            <p>
              Saved case step · {now.nextAction || "No action"} ·{" "}
              {describe("ownerId", now, session)} ·{" "}
              {now.dueDate || "No due date"}
            </p>
          )}
          {edit && (
            <p>
              Your draft ·{" "}
              {edit.stepDone ? "Mark done" : edit.nextAction || "No action"} ·{" "}
              {describe("ownerId", edit, session)} ·{" "}
              {edit.dueDate || "No due date"}
            </p>
          )}
          {plan.changed.map((key) => (
            <p key={key}>
              <b>{human(key)}</b> · Saved · {describe(key, saved, session)}
              {plan.conflicts.includes(key) && (
                <> · Your draft · {describe(key, draft, session)}</>
              )}
            </p>
          ))}
          {locked ? (
            <p role="alert">
              This case or sheet is closed or under review. Your draft is still
              visible. Check the current record before proceeding.
            </p>
          ) : (
            <>
              <p>
                {overlap
                  ? "Choose which edits to keep where the same fields changed. "
                  : ""}
                Other saved changes will be preserved. Review the result before
                saving.
              </p>
              <div className="rd-actions">
                <button
                  type="button"
                  className="agency-button"
                  onClick={() => resume(latest, plan.result, step?.result)}
                >
                  {overlap ? "Keep my edits" : "Continue with my draft"}
                </button>
                {!!overlap && (
                  <button
                    type="button"
                    className="agency-button"
                    onClick={() => {
                      const merged = { ...plan.result };
                      const edited = step && { ...step.result };
                      for (const key of plan.conflicts)
                        Object.assign(merged, { [key]: saved[key] });
                      if (step && now)
                        for (const key of step.conflicts)
                          Object.assign(edited!, { [key]: now[key] });
                      resume(latest, merged, edited);
                    }}
                  >
                    Use saved values
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
