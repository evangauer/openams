"use client";

import { AmsRenewalSheetSchema } from "@openams/contracts";
import { useRef, useState } from "react";
import { FileText, ListChecks } from "lucide-react";
import { WorkflowDialog } from "./account-workflows";
import { useAgencyDay } from "./exception-day";
import {
  brokerFollowUp,
  brokerPolicies,
  canPrepare,
  setLetterStatus,
} from "./broker-letter-model";
import { BrokerLetterDialog } from "./broker-letter";
import { human, type AgencySession, type AmsRecord, type Book } from "./model";
import type { Row, Plan } from "./renewal-dashboard-model";

export function BrokerProgress({
  row,
  plan,
  detail = false,
}: {
  row: Row;
  plan: Plan;
  detail?: boolean;
}) {
  const visible = (status: Plan["brokerStatus"]) =>
    detail
      ? status !== "unknown"
      : ["sent", "signed", "submitted", "effective"].includes(status);
  const policies = brokerPolicies(row, plan.accountId);
  return (
    <>
      {visible(plan.brokerStatus) && (
        <small>Broker letter · {human(plan.brokerStatus)} (sheet)</small>
      )}
      {plan.brokerLetters?.map((letter) => {
        const policy = policies.find((p) => p.id === letter.policyId);
        return (
          policy &&
          visible(letter.status) && (
            <small key={letter.policyId}>
              BOR · {policy.data.number} · {human(letter.status)}
            </small>
          )
        );
      })}
    </>
  );
}

function Status({
  label,
  status,
  update,
}: {
  label: string;
  status: Plan["brokerStatus"];
  update: (status: Plan["brokerStatus"]) => void;
}) {
  return (
    <label>
      {label}
      <select
        value={status}
        onChange={(e) => update(e.target.value as Plan["brokerStatus"])}
      >
        {AmsRenewalSheetSchema.shape.brokerStatus
          .removeDefault()
          .options.map((s) => (
            <option key={s} value={s}>
              {human(s)}
            </option>
          ))}
      </select>
    </label>
  );
}

export function BrokerTools({
  plan,
  patch,
  row,
  book,
  session,
  saved,
  open,
}: {
  plan: Plan;
  patch: (values: Partial<Plan>) => void;
  row: Row;
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[], announce?: boolean) => void;
  open: (record: AmsRecord) => void;
}) {
  const day = useAgencyDay(session.timeZone);
  const policies = brokerPolicies(row, plan.accountId);
  const letterButton = useRef<HTMLButtonElement>(null);
  const workflowButton = useRef<HTMLButtonElement>(null);
  const [selected, select] = useState("");
  const [dialog, show] = useState<"letter" | "workflow" | null>(null);
  const [created, setCreated] = useState<{ id: string; count: number }>();
  const policy =
    policies.length === 1
      ? policies[0]
      : policies.find((p) => p.id === selected);
  const writable = session.writableKinds.includes("renewalsheets");
  const statusFor = (id: string) =>
    plan.brokerLetters?.find((l) => l.policyId === id)?.status || "unknown";
  const legacy = !policies.length || plan.brokerStatus !== "unknown";
  const prepare = !policy || canPrepare(policy, day);
  if (!writable) return <BrokerProgress row={row} plan={plan} detail />;
  const allowTasks =
    session.writableKinds.includes("tasks") &&
    session.writableKinds.includes("accounts");
  const pending = policy && brokerFollowUp(book, policy.id);
  return (
    <div className="rd-broker-tools">
      {row.sheets.length > 1 && policies.length < row.policies.length && (
        <small>Use “Action to edit” to switch plans for other policies.</small>
      )}
      {legacy && (
        <Status
          label="Sheet letter status"
          status={plan.brokerStatus}
          update={(brokerStatus) => patch({ brokerStatus })}
        />
      )}
      {policies.length > 1 ? (
        <label>
          Policy for BOR letter
          <select
            value={policy?.id || ""}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">Choose a policy</option>
            {policies.map((p) => (
              <option key={p.id} value={p.id}>
                {p.data.line} · {p.data.number}
                {p.data.status === "draft" ? " · Draft" : ""}
                {statusFor(p.id) !== "unknown" &&
                  " · " + human(statusFor(p.id))}
              </option>
            ))}
          </select>
        </label>
      ) : (
        policy && (
          <small>
            {policy.data.line} · {policy.data.number}
            {policy.data.status === "draft" ? " · Draft" : ""}
          </small>
        )
      )}
      {policy && (
        <Status
          label="Letter status"
          status={statusFor(policy.id)}
          update={(status) =>
            patch({ brokerLetters: setLetterStatus(plan, policy.id, status) })
          }
        />
      )}
      {!!policies.length && (
        <div className="rd-actions">
          {prepare && (
            <button
              type="button"
              className="agency-button"
              ref={letterButton}
              disabled={!policy}
              onClick={() => show("letter")}
            >
              <FileText size={15} /> Prepare BOR letter
            </button>
          )}
          {allowTasks && (prepare || pending) && (
            <button
              type="button"
              className="rd-link"
              ref={workflowButton}
              disabled={!policy}
              onClick={() => (pending ? open(pending) : show("workflow"))}
            >
              <ListChecks size={15} />{" "}
              {pending ? "Open BOR follow-up" : "Start BOR workflow"}
            </button>
          )}
        </div>
      )}
      {created && created.id === policy?.id && (
        <small role="status">
          {created.count} {created.count === 1 ? "task" : "tasks"} created in
          Next up.
        </small>
      )}
      {policy && dialog === "letter" && (
        <BrokerLetterDialog
          key={policy.id}
          returnFocus={letterButton}
          account={row.account}
          book={book}
          policy={policy}
          session={session}
          saved={saved}
          close={() => show(null)}
        />
      )}
      {policy && dialog === "workflow" && allowTasks && (
        <WorkflowDialog
          returnFocus={workflowButton}
          account={row.account}
          policy={policy}
          session={session}
          close={() => show(null)}
          saved={(records) => {
            saved(records);
            setCreated({
              id: policy.id,
              count: records.filter((r) => r.kind === "tasks").length,
            });
          }}
        />
      )}
    </div>
  );
}
