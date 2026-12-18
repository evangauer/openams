"use client";
import { useState } from "react";
import { useAccountCommand } from "./account-command";
import { today, type AmsRecord } from "./model";
import type { OpportunityProps } from "./opportunities";
import type { Opportunity } from "./opportunity-model";

export function ShoppingRequest({
  deal,
  session,
  book,
  saved,
}: OpportunityProps & { deal: Opportunity }) {
  const mutation = useAccountCommand(saved);
  const [selected, select] = useState("");
  const d = deal.data,
    origin = d.renewal!;
  if (
    !session.accessKeysEnabled ||
    !session.writableKinds.includes("tasks") ||
    !d.markets.some((m) => m.status === "planned")
  )
    return null;
  const documents = ((book.documents || []) as AmsRecord<"documents">[]).filter(
    (r) =>
      !r.archivedAt &&
      r.data.accountId === d.accountId &&
      r.data.policyId === origin.policyId &&
      r.data.bytes <= 10485760 &&
      /\.(pdf|png|jpe?g|txt|rtf)$/i.test(r.data.name),
  );
  const file = documents.find((r) => r.id === selected);
  const pending = ((book.tasks || []) as AmsRecord<"tasks">[]).find(
    (t) =>
      !t.archivedAt &&
      t.data.title === "Shop renewal" &&
      t.data.ownerId === session.actor.userId &&
      t.data.policyId === origin.policyId &&
      t.data.renewalId === origin.caseId &&
      (t.data.status === "open" ||
        (t.data.status === "done" &&
          t.data.description.split("\n")[0] ===
            "Renewal quote v1 " + deal.id + " " + deal.version)),
  );
  if (pending)
    return (
      <div className="rm-review">
        <p role="status">
          {pending.data.status === "done"
            ? "Request closed. Check the quote board for your draft and review it before launch."
            : "Shopping request queued. Close the task to cancel an unclaimed request. If it stays open, check your assistant connection and carrier names."}
        </p>
        <button
          className="agency-button"
          onClick={() => window.location.reload()}
        >
          Refresh results
        </button>
      </div>
    );
  return (
    <div className="rm-review">
      <label className="agency-field">
        <span>Send to your connected quoting assistant</span>
        <select value={selected} onChange={(e) => select(e.target.value)}>
          <option value="">Policy details only</option>
          {documents.map((r) => (
            <option key={r.id} value={r.id}>
              {r.data.name}
            </option>
          ))}
        </select>
      </label>
      <p>
        Prepare a draft for planned markets using your account, policy and
        selected document. Requires a connected assistant. Review before launch.
        Approved quotes return here.
      </p>
      <button
        className="agency-button primary"
        disabled={mutation.busy || (!!selected && !file)}
        onClick={() =>
          void mutation.run(() => ({
            id: crypto.randomUUID(),
            kind: "tasks",
            action: "create",
            reason: "",
            data: {
              title: "Shop renewal",
              description:
                "Renewal quote v1 " +
                deal.id +
                " " +
                deal.version +
                (file ? "\nDocument " + file.id + " " + file.version : ""),
              accountId: d.accountId,
              policyId: origin.policyId,
              renewalId: origin.caseId,
              ownerId: session.actor.userId,
              dueDate: today(session.timeZone),
            },
          }))
        }
      >
        {mutation.uncertain ? "Retry request" : "Shop renewal"}
      </button>
      {mutation.error && <p role="alert">{mutation.error}</p>}
    </div>
  );
}
