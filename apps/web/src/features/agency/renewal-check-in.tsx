"use client";
import { useState } from "react";
import type { OpportunityProps } from "./opportunities";
import type { Case } from "./renewal-model";
import { useAccountCommand } from "./account-command";
import { dateLabel } from "./model";

export function RenewalCheckIn({
  current,
  session,
  saved,
}: { current: Case } & Pick<OpportunityProps, "session" | "saved">) {
  const { record, closed } = current;
  const prior = record.data.checkIn;
  const [previous, choosePrevious] = useState<string>(
    prior?.previousSystem ?? "unknown",
  );
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  if (!session.writableKinds.includes("renewals")) return null;
  return (
    <details className="rm-panel rm-disclosure">
      <summary>Team check-in{prior ? " · Saved" : ""}</summary>
      <form
        className="rm-stack"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          void mutation.run(() => ({
            id: crypto.randomUUID(),
            kind: "renewals",
            action: "renewal.checkIn",
            recordId: record.id,
            expectedVersion: record.version,
            reason: "Team check-in",
            data: {
              sideMessage: form.get("sideMessage"),
              spreadsheet: closed ? form.get("spreadsheet") : "unknown",
              previousSystem: previous,
              reason:
                previous === "yes"
                  ? String(form.get("reason") || "").trim()
                  : "",
            },
          }));
        }}
      >
        <p>
          Optional, visible to the agency. Answer for the whole case. Leave
          anything you cannot confirm as unknown.
        </p>
        {prior && (
          <small>
            Last saved by{" "}
            {session.members.find((m) => m.id === prior.by)?.name ||
              "Former teammate"}{" "}
            · {dateLabel(prior.at)}
          </small>
        )}
        <fieldset className="rm-stack" disabled={locked}>
          {(["sideMessage", "previousSystem", "spreadsheet"] as const).map(
            (field) =>
              field === "spreadsheet" && !closed ? null : (
                <label className="agency-field" key={field}>
                  <span>
                    {
                      {
                        sideMessage:
                          "Did a handoff require a separate message?",
                        previousSystem:
                          "Did anyone return to the previous AMS?",
                        spreadsheet:
                          "Did the team use a spreadsheet to close this case?",
                      }[field]
                    }
                  </span>
                  <select
                    name={field}
                    defaultValue={prior?.[field] || "unknown"}
                    onChange={
                      field === "previousSystem"
                        ? (e) => choosePrevious(e.target.value)
                        : undefined
                    }
                  >
                    <option value="unknown">Unknown</option>
                    <option value="yes">Yes</option>
                    <option value="no">No</option>
                  </select>
                </label>
              ),
          )}
          {previous === "yes" && (
            <label className="agency-field">
              <span>What required the previous AMS?</span>
              <textarea
                name="reason"
                required
                maxLength={500}
                rows={3}
                defaultValue={prior?.reason}
              />
            </label>
          )}
          <button className="agency-button" type="submit">
            {mutation.busy ? "Saving…" : "Save check-in"}
          </button>
        </fieldset>
        {mutation.error && <p role="alert">{mutation.error}</p>}
        {mutation.uncertain && (
          <button
            type="button"
            className="agency-button"
            disabled={mutation.busy}
            onClick={() => void mutation.retry()}
          >
            Retry same save
          </button>
        )}
      </form>
    </details>
  );
}
