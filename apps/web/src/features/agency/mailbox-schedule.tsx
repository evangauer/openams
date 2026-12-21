"use client";
import type { AmsMailbox } from "@openams/contracts";

export function MailboxSchedule({
  mailbox,
  available,
  manager,
  busy,
  owner,
  change,
}: {
  mailbox: AmsMailbox;
  available: boolean;
  manager: boolean;
  busy: boolean;
  owner: string;
  change: (enable: boolean) => void;
}) {
  const schedule = mailbox.automation;
  if (!mailbox.folder || mailbox.state !== "connected") return null;
  const due = schedule?.dueAt;
  const next =
    due && mailbox.nextAttemptAt && mailbox.nextAttemptAt > due
      ? mailbox.nextAttemptAt
      : due;
  const late =
    next && !mailbox.syncing && Date.parse(next) + 300_000 < Date.now();
  const label = mailbox.syncing
    ? "Sync in progress"
    : schedule?.pauseReason
      ? "Automatic sync paused"
      : !due
        ? "Manual sync"
        : !available
          ? "Automatic sync unavailable"
          : late
            ? "Automatic sync overdue"
            : schedule.rescanning
              ? "Rechecking the selected folder"
              : schedule.failures
                ? "Retry scheduled"
                : mailbox.hasMore
                  ? "Catching up"
                  : "Automatic sync every 15 minutes";
  return (
    <div className="mailbox-schedule">
      <strong>{label}</strong>
      {schedule && (
        <p className="mailbox-muted">
          Enabled by {owner}
          {schedule.lastRunAt
            ? " · Last automatic attempt " +
              new Date(schedule.lastRunAt).toLocaleString()
            : ""}
        </p>
      )}
      {mailbox.pendingCount > 0 && (
        <p className="mailbox-muted">
          {mailbox.pendingCount} left in the saved batch
        </p>
      )}
      {next && available && !mailbox.syncing && (
        <p className={late ? "mailbox-issue" : "mailbox-muted"}>
          {late ? "Due " : "Next check due "}
          {new Date(next).toLocaleString()}
          {late
            ? ". Sync manually and ask an administrator to check the scheduler."
            : ""}
        </p>
      )}
      {due && !available && (
        <p className="mailbox-issue">
          Check the deployment settings. The saved schedule can resume when
          service returns.
        </p>
      )}
      {schedule?.pauseReason && (
        <p className="mailbox-issue">{schedule.pauseReason}</p>
      )}
      {manager &&
        (due ? (
          <button
            className="agency-button"
            disabled={busy}
            onClick={() => change(false)}
          >
            Stop automatic sync
          </button>
        ) : (
          available && (
            <details>
              <summary>Set up automatic sync</summary>
              <p className="mailbox-muted">
                Check <strong>{mailbox.folder.name}</strong> every 15 minutes,
                including while signed out. Retry interrupted imports and
                recheck from{" "}
                {new Date(mailbox.folder.since).toISOString().slice(0, 10)} UTC
                if a checkpoint expires. Staff still review and file each
                message.
              </p>
              <button
                className="agency-button"
                disabled={busy || mailbox.syncing}
                onClick={() => change(true)}
              >
                Enable automatic sync
              </button>
            </details>
          )
        ))}
    </div>
  );
}
