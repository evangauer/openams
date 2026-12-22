"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import {
  carrierInstructions,
  type AmsRecord,
  type CarrierAssignment,
  type CarrierResponse,
} from "@openams/contracts";
import type { OpportunityProps } from "./opportunities";
import { dateLabel, findAccount, request } from "./model";
import {
  dueLabel,
  exceptionGroups,
  exceptionPath,
  exceptionRows,
} from "./exception-model";
import { useAccountCommand } from "./account-command";
import { useAgencyDay } from "./exception-day";
import {
  changePath,
  changeRows,
  readyCount,
  type Batch,
} from "./carrier-change-model";
import "./download-reconciliation.css";
import "./download-exceptions.css";

type Props = Omit<OpportunityProps, "saved">;

function ManagerSummary({ book, session, navigate }: Props) {
  const day = useAgencyDay(session.timeZone);
  const groups = useMemo(
    () =>
      exceptionGroups(
        exceptionRows(book, session.members, day),
        day,
        session.actor.userId,
      ),
    [book, session, day],
  );
  const ready = useMemo(
    () =>
      readyCount(changeRows(book, (book.carrierchanges || []) as Batch[]), day),
    [book, day],
  );
  return (
    <>
      {ready > 0 && (
        <div className="agency-alert" role="status">
          {ready === 1
            ? "1 carrier change agrees with its policy and is"
            : `${ready} carrier changes agree with their policies and are`}{" "}
          ready to record.
          <button onClick={() => navigate(changePath())}>
            Review and record
          </button>
        </div>
      )}
      {groups.open.length > 0 && (
        <ExceptionCounts groups={groups} navigate={navigate} />
      )}
    </>
  );
}
function ExceptionCounts({
  groups,
  navigate,
}: Pick<Props, "navigate"> & { groups: ReturnType<typeof exceptionGroups> }) {
  return (
    <section className="agency-panel ex-home" aria-label="Download exceptions">
      <div className="agency-section-heading">
        <h2>
          Download exceptions <span>{groups.open.length}</span>
        </h2>
        <button onClick={() => navigate(exceptionPath)}>
          Open queue <ArrowRight size={15} />
        </button>
      </div>
      <div className="ex-counts">
        <button
          data-urgent={groups.overdue.length > 0}
          onClick={() => navigate(exceptionPath + "/overdue")}
        >
          {groups.overdue.length} overdue
        </button>
        <button onClick={() => navigate(exceptionPath + "/today")}>
          {groups.today.length} due today
        </button>
        <button onClick={() => navigate(exceptionPath + "/escalated")}>
          {groups.escalated.length} for manager review
        </button>
        <button onClick={() => navigate(exceptionPath + "/mine")}>
          {groups.mine.length} assigned to me
        </button>
      </div>
    </section>
  );
}

function StaffCheck({
  task,
  policy,
  account,
  open,
  day,
  done,
}: {
  task: CarrierAssignment;
  policy?: AmsRecord<"policies">;
  account: string;
  day: string;
  open: Props["open"];
  done: (text: string) => void;
}) {
  const [type, select] = useState<"help" | "ready">();
  const [note, write] = useState("");
  const mutation = useAccountCommand(() =>
    done(
      type === "help"
        ? "Help requested. A manager can review your note."
        : type === "ready"
          ? "Returned for manager review."
          : "Check started.",
    ),
  );
  const locked = mutation.busy || mutation.uncertain;
  function send(data: CarrierResponse) {
    if (locked) return;
    void mutation.run(() => ({
      id: crypto.randomUUID(),
      kind: "carrierwork",
      action: "carrier.respond",
      recordId: task.id,
      expectedVersion: task.version,
      data,
      reason: "",
    }));
  }
  return (
    <article className="ex-check">
      <div className="dr-between">
        <div>
          <strong>
            {account} · {policy?.data.number || "Check policy link"}
          </strong>
          <p>
            {carrierInstructions[task.task]}
            {task.status === "working" ? " · In progress" : ""}
          </p>
        </div>
        <span data-late={task.dueDate < day} title={dateLabel(task.dueDate)}>
          {dueLabel(task.dueDate, day)}
        </span>
      </div>
      <div className="dr-actions">
        {policy && (
          <button className="agency-button" onClick={() => open(policy)}>
            Open policy
          </button>
        )}
        {task.status === "open" && (
          <button
            className="agency-button"
            disabled={locked}
            onClick={() => send({ type: "start" })}
          >
            Start check
          </button>
        )}
        <button
          className="agency-button"
          disabled={locked}
          aria-pressed={type === "help"}
          onClick={() => select(type === "help" ? undefined : "help")}
        >
          Request help
        </button>
        <button
          className="agency-button"
          disabled={locked}
          aria-pressed={type === "ready"}
          onClick={() => select(type === "ready" ? undefined : "ready")}
        >
          Ready for review
        </button>
      </div>
      {type && (
        <form
          className="dr-decision"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) send({ type, note });
          }}
        >
          <label className="agency-field">
            <span>Note for the reviewing manager</span>
            <textarea
              value={note}
              disabled={locked}
              onChange={(e) => write(e.target.value)}
              rows={2}
              required
              maxLength={500}
            />
          </label>
          <div>
            <button
              className="agency-button primary"
              disabled={locked || !note.trim()}
            >
              {type === "help" ? "Confirm help request" : "Return to manager"}
            </button>
          </div>
          <small>Only a manager can close the original exception.</small>
        </form>
      )}
      {mutation.error && (
        <div role="alert">
          {mutation.error}{" "}
          {mutation.uncertain && (
            <button
              className="dr-link"
              disabled={mutation.busy}
              onClick={() => void mutation.retry()}
            >
              Retry same save
            </button>
          )}
        </div>
      )}
    </article>
  );
}

function StaffChecks({ book, session, open }: Props) {
  const day = useAgencyDay(session.timeZone);
  const [items, show] = useState<CarrierAssignment[]>([]);
  const [error, setError] = useState("");
  const [status, report] = useState("");
  const [generation, refresh] = useState(0);
  const [loading, wait] = useState(false);
  const terms = useMemo(
    () =>
      new Map(
        ((book.policies || []) as AmsRecord<"policies">[]).map((p) => [
          p.id,
          p,
        ]),
      ),
    [book.policies],
  );
  useEffect(() => {
    const controller = new AbortController();
    wait(true);
    request<{ items: CarrierAssignment[] }>("carrier-work", {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) {
          setError("");
          show(result.items.sort((a, b) => a.dueDate.localeCompare(b.dueDate)));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          show([]);
          setError(
            "Unable to check your policy follow-ups. Refresh and try again.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) wait(false);
      });
    return () => controller.abort();
  }, [session, generation]);
  if (!items.length && !status && !error) return null;
  return (
    <section
      className="dr ex-home dr-panel"
      aria-label="My download follow-ups"
    >
      <div className="dr-between">
        <h2>
          My download follow-ups <small>{items.length}</small>
        </h2>
        <button
          className="dr-link"
          disabled={loading}
          onClick={() => {
            report("");
            refresh((n) => n + 1);
          }}
        >
          <RefreshCw size={14} /> Refresh checks
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      {items.map((task) => {
        const account = findAccount(book, task.accountId);
        const primary = account?.data.consolidation
          ? findAccount(book, account.data.consolidation.targetId)
          : account;
        return (
          <StaffCheck
            key={task.id + task.version}
            task={task}
            day={day}
            policy={terms.get(task.policyId)}
            account={primary?.data.name || "Check account link"}
            open={open}
            done={(text) => {
              show((previous) => previous.filter((r) => r.id !== task.id));
              report(text);
              refresh((n) => n + 1);
            }}
          />
        );
      })}
    </section>
  );
}
export function ExceptionHome(props: Props) {
  if (props.session.carrierFilesEnabled) return <ManagerSummary {...props} />;
  if (props.session.carrierAssignmentsEnabled)
    return (
      <StaffChecks
        key={props.session.actor.tenantId + "/" + props.session.actor.userId}
        {...props}
      />
    );
  return null;
}
