"use client";
import { useState } from "react";
import type { ChangeInput } from "@openams/contracts";
import type { OpportunityProps } from "./opportunities";
import { dateLabel, human, money, today } from "./model";
import {
  canCreate,
  changePath,
  recordPlan,
  type Entry,
} from "./carrier-change-model";
import { ChangeCreate } from "./change-create";
import { Original } from "./change-source";
import { ChangeRecord } from "./change-record";
export type Decision = NonNullable<ChangeInput["decision"]>;
export type Run = (decision?: Decision) => void;
const titles = {
  hold: "Save hold",
  dismiss: "Close exception",
  resolve: "Resolve hold",
  reopen: "Reopen exception",
};

function DecisionForm({
  entry,
  day,
  locked,
  run,
}: {
  entry: Entry;
  day: string;
  locked: boolean;
  run: Run;
}) {
  const { index, row } = entry;
  const [choice, choose] = useState<Decision["type"] | "">("");
  const options: Decision["type"][] =
    row.status === "dismissed"
      ? ["reopen"]
      : row.status === "matched"
        ? ["hold"]
        : row.status === "held"
          ? ["hold", "resolve", "dismiss"]
          : ["hold", "dismiss"];
  const blocked =
    choice === "resolve" && (entry.stale || row.issues.length > 0);
  return (
    <form
      className="dr-decision"
      onSubmit={(e) => {
        e.preventDefault();
        if (!choice || blocked || locked) return;
        const fields = new FormData(e.currentTarget);
        run({
          type: choice,
          index,
          note: String(fields.get("note") || ""),
          followUpOn: choice === "hold" ? String(fields.get("date")) : null,
        });
      }}
    >
      <fieldset className="dr-decision" disabled={locked}>
        <div className="dr-actions dr-choice">
          {options.map((type) => (
            <button
              type="button"
              key={type}
              aria-pressed={type === choice}
              onClick={() => choose(type === choice ? "" : type)}
            >
              {type === "hold"
                ? row.status === "held"
                  ? "Update hold"
                  : "Place on hold"
                : titles[type]}
            </button>
          ))}
        </div>
        {blocked ? (
          <p className="dr-alert">
            Recheck the file after an exact event has been recorded. Closing an
            exception records a separate decision and never counts it as
            matched.
          </p>
        ) : (
          choice && (
            <>
              {choice === "dismiss" && (
                <p>
                  Close only if no further action is necessary. The discrepancy
                  and reason remain in history.
                </p>
              )}
              {choice === "hold" && (
                <label className="agency-field">
                  <span>Follow-up date</span>
                  <input
                    name="date"
                    type="date"
                    min={day}
                    defaultValue={
                      entry.due && entry.due >= day ? entry.due : day
                    }
                    required
                  />
                </label>
              )}
              <label className="agency-field">
                <span>
                  {choice === "hold"
                    ? "Hold reason and next action"
                    : choice === "resolve"
                      ? "Resolution"
                      : "Reason"}
                </span>
                <textarea
                  name="note"
                  key={choice}
                  rows={2}
                  required
                  maxLength={500}
                />
              </label>
              <div>
                <button className="agency-button primary" type="submit">
                  {choice === "hold" ? "Save hold" : "Confirm decision"}
                </button>
              </div>
            </>
          )
        )}
      </fieldset>
    </form>
  );
}

export function ChangeDetail({
  entry,
  props,
  run,
  locked,
  historical,
}: {
  entry: Entry;
  props: OpportunityProps;
  run?: Run;
  locked: boolean;
  historical: boolean;
}) {
  const { batch, index, row, term, schedule, stale } = entry;
  const { fact, recorded: event, review } = row;
  const difference =
    event && event.delta !== null && fact.delta !== null
      ? fact.delta - event.delta
      : event?.premium != null && fact.premium != null
        ? fact.premium - event.premium
        : null;
  const name = (id?: string) =>
    props.session.members.find((m) => m.id === id)?.name;
  const manager = name(review?.by);
  const day = today(props.session.timeZone);
  const plan = run && !historical ? recordPlan(entry, day) : null;
  const renewed =
    event?.termId &&
    ((props.book.policies || []) as Entry["term"][]).find(
      (p) => p?.id === event.termId,
    );
  const fresh = fact.kind === "new_business";
  const renewal = fact.kind === "renewal" || fresh;
  const values = [
    ...(row.policyCarrier !== undefined
      ? [["Carrier", fact.carrier, row.policyCarrier || "Not recorded"]]
      : []),
    ...(row.policyLine !== undefined
      ? [["Line", fact.line, row.policyLine || "Not recorded"]]
      : []),
    ...(renewal
      ? [
          ...(fact.priorNumber
            ? [["Expiring number", fact.priorNumber, term?.data.number]]
            : []),
          [fresh ? "Policy number" : "Renewal number", fact.number, event?.number],
        ]
      : [["Reference", fact.reference, event?.reference]]),
    [
      renewal ? "Term starts" : "Effective date",
      dateLabel(fact.effectiveDate),
      event && dateLabel(event.effectiveDate),
    ],
    ...(renewal
      ? [
          [
            "Term ends",
            fact.expirationDate ? dateLabel(fact.expirationDate) : "Not supplied",
            event?.expirationDate && dateLabel(event.expirationDate),
          ],
          [
            "Term premium",
            fact.premium == null ? "Not supplied" : money(fact.premium),
            event?.premium == null ? undefined : money(event.premium),
          ],
          ...(term && !fresh
            ? [["Expiring premium", "—", money(term.data.premiumCents)]]
            : []),
        ]
      : [
          [
            "Premium change",
            fact.delta == null ? "Not supplied" : money(fact.delta),
            event &&
              (event.delta === null ? "Not recorded" : money(event.delta)),
          ],
        ]),
  ];
  return (
    <section
      className="cc-expanded"
      aria-label={"Change review " + fact.reference}
    >
      <div className="dr-between">
        <strong>
          {fact.carrier} · {fact.line}
        </strong>
        {!historical && (
          <div className="dr-actions">
            {term && (
              <button
                className="agency-button"
                onClick={() => props.open(term)}
              >
                {renewal && !fresh ? "Open expiring policy" : "Open policy"}
              </button>
            )}
            {renewed && !fresh && (
              <button
                className="agency-button"
                onClick={() => props.open(renewed)}
              >
                Open renewal term
              </button>
            )}
            {schedule && (
              <button
                className="agency-button"
                onClick={() => props.open(schedule)}
              >
                Open scheduled endorsement
              </button>
            )}
            {!run && (
              <button
                className="dr-link"
                onClick={() =>
                  props.navigate(
                    changePath(batch.data.sha256) + "/" + (index + 1),
                  )
                }
              >
                Review file
              </button>
            )}
          </div>
        )}
      </div>
      <div className="cc-evidence">
        <div className="cc-head">
          <span>Field</span>
          <span>Change file</span>
          <span>OpenAMS record</span>
        </div>
        {values.map(([label, value, known]) => (
          <div key={label}>
            <strong>{label}</strong>
            <span>{value}</span>
            <span>{known ?? "—"}</span>
          </div>
        ))}
      </div>
      {difference !== null && difference !== 0 && (
        <strong className="cc-delta">
          Difference from record · {difference > 0 ? "+" : ""}
          {money(difference)}
        </strong>
      )}
      {event && (
        <p>
          {human(event.status)}
          {event.revision && " · Policy revision " + event.revision}
          {event.reinstatedOn && " on " + dateLabel(event.reinstatedOn)}
        </p>
      )}
      {stale && !historical && (
        <p className="dr-alert">
          Policy records have changed. Recheck the file against the latest
          records.
        </p>
      )}
      {row.issues.length > 0 && (
        <div className="dr-alert">
          {row.issues.map((issue) => (
            <div key={issue}>{issue}</div>
          ))}
        </div>
      )}
      <p>
        <bdi>{batch.data.name}</bdi> · Row {row.line ?? index + 1} · Checked{" "}
        {dateLabel(batch.updatedAt)}
      </p>
      {row.recording && (
        <p>
          Recorded on the policy from this file{" "}
          {row.recording.rule
            ? "by your agency's rule, without a person's review"
            : `by ${name(row.recording.by) || "a former team member"}`}{" "}
          on {dateLabel(row.recording.at)}.
        </p>
      )}
      {fact.source && (
        <div className="dr-actions">
          <small>
            AL3 · {fact.source.sha256.slice(0, 12)} · Message{" "}
            {fact.source.message} · Transaction {fact.source.transaction}
          </small>
          <button
            className="dr-link"
            onClick={() =>
              props.navigate(changePath("al3") + "/" + fact.source!.sha256)
            }
          >
            View AL3 source
          </button>
        </div>
      )}
      {!run && <Original name={batch.data.name} sha256={batch.data.sha256} />}
      {review && (
        <div className="cc-note">
          <small>
            {human(review.type)} · {manager || "Former manager"} ·{" "}
            {dateLabel(review.at)}
            {review.followUpOn && " · Due " + dateLabel(review.followUpOn)}
          </small>
          <p className="dr-text">{review.note}</p>
        </div>
      )}
      {plan && run && (
        <ChangeRecord
          book={props.book}
          key={"record-" + entry.key}
          entry={entry}
          plan={plan}
          saved={props.saved}
          locked={locked}
        />
      )}
      {run && !historical && canCreate(entry) && (
        <ChangeCreate
          members={props.session.members}
          key={"create-" + batch.version}
          entry={entry}
          book={props.book}
          saved={props.saved}
          recheck={() => run()}
          locked={locked}
        />
      )}
      {run && !historical && (
        <DecisionForm
          key={"decide-" + batch.version}
          entry={entry}
          day={day}
          run={run}
          locked={locked}
        />
      )}
    </section>
  );
}
