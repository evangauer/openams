import type { MailboxConnection } from "./mailbox-store.js";

type Schedule = NonNullable<MailboxConnection["automation"]>;
const after = (now: Date, minutes: number) =>
  new Date(now.getTime() + minutes * 60_000).toISOString();

export function nextBatch(
  schedule: Schedule,
  now: Date,
  more: boolean,
): Schedule {
  return {
    ...schedule,
    failures: 0,
    rescanning: more && schedule.rescanning,
    dueAt: after(now, more ? 1 : 15),
  };
}

/** Only a manager-approved schedule may restart the same consented folder.
 * A second expiration before catch-up stops rather than looping over old mail. */
export function recovery(
  connection: MailboxConnection,
  code: string,
  now: Date,
  retryAfter: string | null,
) {
  const schedule = connection.automation;
  if (!schedule?.dueAt) return {};
  if (
    code === "mailbox_sync_reset" &&
    connection.cursor &&
    !connection.pending &&
    !schedule.rescanning
  ) {
    return {
      cursor: null,
      hasMore: true,
      automation: { ...schedule, rescanning: true, dueAt: after(now, 1) },
    };
  }
  const failures = schedule.failures + 1;
  const temporary = [
    "mailbox_unavailable",
    "mailbox_authorization_failed",
    "mailbox_throttled",
    "mailbox_sync_failed",
    "mailbox_response_invalid",
  ].includes(code);
  if (temporary && failures < 5) {
    const dueAt = after(now, 2 ** (failures - 1));
    return {
      automation: {
        ...schedule,
        failures,
        dueAt: retryAfter && retryAfter > dueAt ? retryAfter : dueAt,
      },
    };
  }
  const pauseReason = temporary
    ? "Five attempts failed. Check the mailbox and retry manually before resuming."
    : code === "mailbox_reconnect_required"
      ? "Reconnect this mailbox before enabling automatic sync again."
      : code === "mailbox_sync_reset"
        ? "Check the selected folder and restart sync manually."
        : "Resolve the mailbox error before enabling automatic sync again.";
  return { automation: { ...schedule, failures, dueAt: null, pauseReason } };
}
