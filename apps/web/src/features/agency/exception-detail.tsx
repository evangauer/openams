"use client";

import { useState } from "react";
import { ArrowUpRight, History } from "lucide-react";
import { canHandleCarrierWork, carrierInstructions } from "@openams/contracts";
import { dateLabel, human, request } from "./model";
import { useAccountCommand } from "./account-command";
import type { OpportunityProps } from "./opportunities";
import { routes, type ExceptionRow, type WorkRecord } from "./exception-model";

type DetailProps = Pick<OpportunityProps, "session" | "saved" | "navigate"> & {
  row: ExceptionRow;
  day: string;
};

function Assignment({
  work,
  day,
  session,
  saved,
}: Pick<DetailProps, "session" | "day" | "saved"> & { work: WorkRecord }) {
  const { data } = work;
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  const choices = session.members.filter((m) => canHandleCarrierWork(m, data));
  const previous = choices.find((m) => m.id === data.ownerId);
  const [reason, setReason] = useState("");
  const [ownerId, choose] = useState(previous?.id || "");
  return (
    <form
      className="ex-form"
      aria-label="Change assignment"
      onSubmit={(e) => {
        e.preventDefault();
        if (locked || !reason.trim()) return;
        const dueDate = String(new FormData(e.currentTarget).get("due"));
        void mutation.run(() => ({
          id: crypto.randomUUID(),
          action: "carrier.assign",
          kind: "carrierwork",
          recordId: work.id,
          expectedVersion: work.version,
          reason: "",
          data: { ownerId, dueDate, note: reason },
        }));
      }}
    >
      <fieldset disabled={locked}>
        <legend>
          {data.status === "review"
            ? "Assign another check"
            : "Manage assignment"}
        </legend>
        <div className="dr-selects">
          <label className="agency-field">
            <span>Assigned to</span>
            <select
              required
              value={ownerId}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="" disabled>
                Choose an owner
              </option>
              {choices.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.id === session.actor.userId ? " (you)" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="agency-field">
            <span>Due date</span>
            <input
              name="due"
              required
              type="date"
              min={data.dueDate < day ? data.dueDate : day}
              max={data.holdDate || undefined}
              defaultValue={data.dueDate}
            />
          </label>
        </div>
        {data.holdDate && (
          <small>
            The hold is due {dateLabel(data.holdDate)}. Update the source review
            to extend it.
          </small>
        )}
        <label className="agency-field">
          <span>Reason for assignment · Managers only</span>
          <textarea
            rows={2}
            maxLength={500}
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <small>
          Staff receive the policy check and deadline in My day. Saving an
          assignment keeps the exception open.
        </small>
        <div className="dr-actions">
          <button
            className="agency-button primary"
            disabled={!ownerId || !reason.trim()}
          >
            {mutation.busy ? "Saving…" : "Save assignment"}
          </button>
          {choices.some((m) => m.id === session.actor.userId) &&
            ownerId !== session.actor.userId && (
              <button
                type="button"
                className="dr-link"
                onClick={() => choose(session.actor.userId)}
              >
                Assign to me
              </button>
            )}
        </div>
      </fieldset>
      {mutation.error && (
        <div role="alert">
          {mutation.error}{" "}
          {mutation.uncertain && (
            <button
              type="button"
              className="dr-link"
              disabled={mutation.busy}
              onClick={() => void mutation.retry()}
            >
              Retry same save
            </button>
          )}
        </div>
      )}
    </form>
  );
}

function WorkHistory({
  work,
  session,
  past,
  show,
}: {
  work: WorkRecord;
  session: OpportunityProps["session"];
  past?: WorkRecord;
  show: (record?: WorkRecord) => void;
}) {
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const entry = past || work;
  const data = entry.data;
  const name = (id: string | null) =>
    id
      ? session.members.find((m) => m.id === id)?.name || "Former staff member"
      : "Unassigned";
  async function revision(n: number) {
    fail("");
    if (n === work.revision) {
      show(undefined);
      return;
    }
    wait(true);
    try {
      const { record } = await request<{ record: WorkRecord }>(
        `records/carrierwork/${work.id}/revisions/${n}`,
      );
      show(record);
    } catch {
      fail("Unable to load this revision. Try again.");
    } finally {
      wait(false);
    }
  }
  return (
    <div className="ex-history">
      <div className="dr-between">
        <strong>
          <History size={15} /> Assignment history
        </strong>
        {work.revision > 1 && (
          <select
            disabled={busy}
            aria-label="Assignment revision"
            value={entry.revision}
            onChange={(e) => void revision(Number(e.target.value))}
          >
            {Array.from(
              { length: work.revision },
              (_, i) => work.revision - i,
            ).map((n) => (
              <option key={n} value={n}>
                Revision {n}
                {n === work.revision ? " · Current" : ""}
              </option>
            ))}
          </select>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {past && <strong>Earlier assignment · Read only</strong>}
      <div>
        {name(data.ownerId)} · {routes[data.route]}
      </div>
      <small>
        {data.status === "review"
          ? "Manager review"
          : human(data.outcome || data.status)}{" "}
        · Due {dateLabel(data.dueDate)}
        <br />
        Recorded by {name(entry.updatedBy)} on {dateLabel(entry.updatedAt)}
      </small>
      {data.instruction && <p className="dr-text">{data.instruction}</p>}
      {data.response && (
        <div className="ex-reply">
          <strong>
            {data.response.type === "help"
              ? "Help requested"
              : "Ready for review"}{" "}
            · {name(data.response.by)}
          </strong>
          <p className="dr-text">{data.response.note}</p>
        </div>
      )}
    </div>
  );
}

export function ExceptionDetail({
  row,
  session,
  saved,
  navigate,
  day,
}: DetailProps) {
  const [past, show] = useState<WorkRecord>();
  const { work } = row;
  return (
    <section className="ex-detail" aria-label={"Exception for " + row.number}>
      <div className="ex-info">
        <div>
          <strong>
            {work ? carrierInstructions[work.data.task] : "Recheck the source"}
          </strong>
          <p>{row.issue}</p>
          <small>
            {row.carrier} {row.reference && <>· {row.reference}</>}
            {work && <> · Opened {dateLabel(work.data.openedOn)}</>}
          </small>
        </div>
        {!work && (
          <p>
            Recheck the original review to create an assignment for any
            remaining exception.
          </p>
        )}
        {row.needsOwner && work && (
          <p className="dr-alert">
            The current owner is unavailable. Choose an eligible replacement.
          </p>
        )}
        <button
          type="button"
          className="agency-button"
          onClick={() => navigate(row.path)}
        >
          Review source <ArrowUpRight size={15} />
        </button>
        {work && (
          <WorkHistory work={work} session={session} past={past} show={show} />
        )}
      </div>
      {work && !row.closed && (
        <div hidden={!!past}>
          <Assignment work={work} saved={saved} session={session} day={day} />
        </div>
      )}
    </section>
  );
}
