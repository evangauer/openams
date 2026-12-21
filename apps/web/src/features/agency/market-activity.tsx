"use client";

import { useEffect, useState } from "react";
import {
  availableMarketActions,
  amsCalendarDate,
  carrierIndex,
  findCarrier,
  type AmsMarketAction,
  type AmsPage,
} from "@openams/contracts";
import { CarrierReach } from "./carrier-reach";
import type { Carrier } from "./carrier-model";
import "./carriers.css";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAccountCommand } from "./account-command";
import { canonicalAccountId, sameAccount } from "./account-identity-model";
import {
  dateLabel,
  findAccount,
  human,
  money,
  request,
  today,
  type AgencySession,
  type AmsRecord,
} from "./model";
import { currentBinding } from "./binding-model";
import { actionLabels, followUpDraft } from "./market-model";
import {
  dollarsToCents,
  type Market,
  type Opportunity,
} from "./opportunity-model";
import type { OpportunityProps } from "./opportunities";

type Activity = AmsRecord<"marketactivities">;
type Action = AmsMarketAction["type"];

function History({
  record,
  market,
  session,
}: {
  record: Opportunity;
  market: Market;
  session: AgencySession;
}) {
  const [events, setEvents] = useState<Activity[] | null>(null);
  const [error, setError] = useState(false);
  const { accountId } = record.data;
  const latest = market.tracking?.activityId;
  useEffect(() => {
    if (!latest) return;
    const controller = new AbortController();
    async function load() {
      const matching = new Map<string, Activity>();
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ accountId, limit: "100" });
        if (cursor) query.set("cursor", cursor);
        const page: AmsPage<Activity> = await request(
          `records/marketactivities?${query}`,
          { signal: controller.signal },
        );
        for (const entry of page.items) {
          if (
            entry.data.opportunityId === record.id &&
            entry.data.action.marketId === market.id
          )
            matching.set(entry.id, entry);
        }
        cursor = page.nextCursor;
      } while (cursor);
      const rows = Array.from(matching.values()).sort(
        (a, b) => b.data.opportunityRevision - a.data.opportunityRevision,
      );
      if (rows[0]?.id !== latest) throw new Error("Activity changed");
      if (!controller.signal.aborted) setEvents(rows);
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [record.id, market.id, accountId, latest]);
  if (!latest)
    return <p className="op-hint">No activity logged for this market yet.</p>;
  if (error)
    return (
      <p role="alert">
        Couldn’t confirm the latest history. Refresh agency records and reopen
        this market.
      </p>
    );
  if (!events) return <p role="status">Loading activity…</p>;
  return (
    <ol className="op-events">
      {events.map((entry) => {
        const { action, packet } = entry.data;
        const recorded = amsCalendarDate(
          new Date(entry.createdAt),
          session.timeZone || "UTC",
        );
        const actor = session.members.find((m) => m.id === entry.createdBy);
        return (
          <li key={entry.id}>
            <strong>
              {action.type === "schedule"
                ? "Follow-up scheduled"
                : human(action.type)}{" "}
              ·{" "}
              {dateLabel(
                action.type === "schedule" ? recorded : action.occurredOn,
              )}
            </strong>
            {action.type !== "schedule" && (
              <p>
                {human(action.method)} · {action.contact}
              </p>
            )}
            {action.type === "submission" && (
              <p>
                {action.reference && `Reference ${action.reference} · `}
                {packet && action.packetId ? (
                  <a
                    className="op-link"
                    download
                    href={`/api/agency/documents/${action.packetId}/content`}
                  >
                    {packet.name} · revision {packet.sourceRevision}
                  </a>
                ) : (
                  "No OpenAMS packet linked"
                )}
              </p>
            )}
            {action.type === "quoted" && (
              <p>
                {money(action.premiumCents)} {action.terms}
              </p>
            )}
            {action.note && <p>{action.note}</p>}
            {"followUpOn" in action && (
              <p>Review date set for {dateLabel(action.followUpOn)}</p>
            )}
            <small>
              Recorded by {actor?.name || "Former team member"} ·{" "}
              {dateLabel(recorded)} · revision {entry.data.opportunityRevision}
            </small>
          </li>
        );
      })}
    </ol>
  );
}

function Draft({ text }: { text: string }) {
  const [message, setMessage] = useState("");
  return (
    <details className="op-draft">
      <summary>Follow-up draft</summary>
      <p>{text}</p>
      <button
        className="agency-button"
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setMessage("Copied. Review before sending outside OpenAMS.");
          } catch {
            setMessage("Select the draft and copy it manually.");
          }
        }}
      >
        Copy draft
      </button>
      <small role="status">{message}</small>
    </details>
  );
}

function ActivityFields({
  type,
  day,
  market,
  files,
  timeZone,
}: {
  type: Action;
  day: string;
  market: Market;
  files: AmsRecord<"documents">[];
  timeZone: string;
}) {
  const [packetId, setPacketId] = useState("");
  const file = files.find((f) => f.id === packetId);
  const terminal = type === "declined" || type === "withdrawn";
  const schedule = type === "schedule";
  const follow = market.tracking?.followUpOn;
  return (
    <div className="op-grid">
      {!schedule && (
        <>
          <label className="agency-field">
            <span>Activity date</span>
            <input
              type="date"
              name="occurredOn"
              required
              defaultValue={day}
              min={
                market.tracking?.lastContactOn ||
                market.submittedOn ||
                undefined
              }
              max={day}
            />
          </label>
          <label className="agency-field">
            <span>Channel</span>
            <select name="method" required defaultValue="">
              <option value="" disabled>
                Choose channel
              </option>
              <option value="email">Email</option>
              <option value="portal">Portal</option>
              <option value="phone">Phone</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="agency-field agency-span">
            <span>Contact or destination</span>
            <input
              required
              name="contact"
              maxLength={500}
              placeholder="Underwriter, email address or portal"
            />
          </label>
        </>
      )}
      {type === "submission" && (
        <>
          <label className="agency-field agency-span">
            <span>Packet used</span>
            <select
              name="packetId"
              required
              value={files.length ? packetId : "none"}
              onChange={(e) => setPacketId(e.target.value)}
            >
              {files.length > 0 && (
                <option value="" disabled>
                  Choose the copy actually submitted
                </option>
              )}
              <option value="none">No OpenAMS packet</option>
              {files.map((f) => (
                <option key={f.id} value={f.id}>
                  Rev. {f.data.submissionOutput!.sourceRevision} ·{" "}
                  {dateLabel(amsCalendarDate(new Date(f.createdAt), timeZone))}{" "}
                  · {f.data.name} · {f.data.sha256.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          {file && (
            <div className="agency-span">
              <a
                className="op-link"
                href={`/api/agency/documents/${file.id}/content`}
                download
              >
                Check selected packet · {file.data.name}
              </a>
            </div>
          )}
          <label className="agency-field">
            <span>Submission reference</span>
            <input
              name="reference"
              defaultValue={market.reference}
              maxLength={500}
            />
          </label>
        </>
      )}
      {(schedule || type === "submission" || type === "follow_up") && (
        <label className="agency-field">
          <span>Next follow-up</span>
          <input
            name="followUpOn"
            type="date"
            required
            min={day}
            defaultValue={follow && follow > day ? follow : ""}
          />
        </label>
      )}
      {type === "quoted" && (
        <>
          <label className="agency-field">
            <span>Quoted premium ($)</span>
            <input
              required
              type="number"
              step="0.01"
              min="0"
              name="premium"
              defaultValue={
                market.premiumCents === null ? "" : market.premiumCents / 100
              }
            />
          </label>
          <label className="agency-field agency-span">
            <span>Terms and exclusions</span>
            <textarea
              name="terms"
              rows={2}
              defaultValue={market.status === "quoted" ? market.terms : ""}
              maxLength={2000}
            />
          </label>
        </>
      )}
      <label className="agency-field agency-span">
        <span>{terminal ? "Reason" : "Internal note"}</span>
        <textarea
          rows={2}
          required={terminal}
          name="note"
          maxLength={terminal ? 500 : 2000}
        />
      </label>
      {schedule ? (
        <p className="op-hint agency-span">
          This changes the review date only. It leaves the last contact
          unchanged.
        </p>
      ) : (
        <label className="op-confirm agency-span">
          <input key={packetId} type="checkbox" name="confirmed" required />I
          confirm this activity took place outside OpenAMS
          {file ? " using the selected packet" : ""}.
        </label>
      )}
    </div>
  );
}

export function MarketActivity({
  record,
  market,
  book,
  session,
  saved,
  back,
  openDeal,
}: OpportunityProps & {
  record: Opportunity;
  market: Market;
  back: () => void;
  openDeal: () => void;
}) {
  const mutation = useAccountCommand(saved);
  const day = today(session.timeZone);
  const { data: d } = record;
  const account = findAccount(book, canonicalAccountId(book, d.accountId));
  const actions = availableMarketActions(market.status);
  const [type, setType] = useState<Action>(actions[0] || "schedule");
  const [dirty, setDirty] = useState(false);
  const writable =
    actions.length > 0 &&
    currentBinding(d)?.marketId !== market.id &&
    !d.closedAt &&
    account?.archivedAt === null &&
    session.writableKinds.includes("opportunities");
  const locked = mutation.busy || mutation.uncertain;
  const files = ((book.documents || []) as AmsRecord<"documents">[])
    .filter((f) => {
      const output = f.data.submissionOutput;
      return (
        output?.type === "application" &&
        output.opportunityId === record.id &&
        output.marketIds.length === 1 &&
        output.marketIds[0] === market.id &&
        sameAccount(book, f.data.accountId, d.accountId)
      );
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const draft =
    writable && account && followUpDraft(account.data.name, d.line, market);
  function dismiss() {
    if (
      !locked &&
      (!dirty || window.confirm("Discard unsaved market activity?"))
    )
      back();
  }
  function submit(form: FormData) {
    if (locked || !writable) return;
    const { premium, packetId, confirmed, ...input } = Object.fromEntries(form);
    void mutation.run(() => ({
      id: crypto.randomUUID(),
      kind: "opportunities",
      action: "opportunity.market",
      recordId: record.id,
      expectedVersion: record.version,
      reason: "",
      data: {
        ...input,
        marketId: market.id,
        type,
        ...(type !== "schedule" && { confirmed: confirmed === "on" }),
        ...(type === "submission" && {
          packetId: packetId === "none" ? null : packetId,
        }),
        ...(type === "quoted" && {
          premiumCents: dollarsToCents(String(premium)),
        }),
      },
    }));
  }
  const due = market.tracking?.followUpOn;
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) dismiss();
      }}
    >
      <DialogContent
        className="agency-dialog op-editor op-activity"
        showClose={!locked}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{market.carrier}</DialogTitle>
          <DialogDescription>
            {account?.data.name} · {d.line} · {d.targetYear} · {d.title}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit(new FormData(event.currentTarget));
          }}
        >
          <DialogBody>
            <div className="op-notice">
              <div className="op-heading">
                <strong>
                  {human(market.status)}
                  {market.reference && ` · ${market.reference}`}
                  {market.status === "quoted" &&
                    ` · ${money(market.premiumCents!)}`}
                </strong>
                <button
                  type="button"
                  className="op-link"
                  disabled={dirty || locked}
                  onClick={openDeal}
                >
                  Open opportunity
                </button>
              </div>
              {market.submittedOn && (
                <span>
                  Submitted {dateLabel(market.submittedOn)}
                  {due && !d.closedAt && ` · Follow up ${dateLabel(due)}`}
                </span>
              )}
              {d.closedAt && <span>Opportunity closed · {human(d.stage)}</span>}
            </div>
            {(book.carriers?.length ?? 0) > 0 && (
              <CarrierReach
                entry={findCarrier(
                  carrierIndex(book.carriers as Carrier[]),
                  market.carrier,
                )}
                name={market.carrier}
              />
            )}
            {draft && <Draft text={draft} />}
            {writable && (
              <fieldset disabled={locked}>
                <div className="op-grid op-activity-type">
                  <label className="agency-field agency-span">
                    <span>Market activity</span>
                    <select
                      value={type}
                      onChange={(e) => {
                        if (
                          dirty &&
                          !window.confirm(
                            "Discard the details entered for this activity?",
                          )
                        )
                          return;
                        setDirty(false);
                        setType(e.target.value as Action);
                      }}
                    >
                      {actions.map((option) => (
                        <option value={option} key={option}>
                          {option === "quoted" && market.status === "quoted"
                            ? "Record revised quote"
                            : actionLabels[option]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <fieldset onChange={() => setDirty(true)}>
                  <ActivityFields
                    key={type}
                    type={type}
                    day={day}
                    market={market}
                    files={files}
                    timeZone={session.timeZone || "UTC"}
                  />
                </fieldset>
              </fieldset>
            )}
            <h3>Activity history</h3>
            <History record={record} market={market} session={session} />
          </DialogBody>
          {mutation.error && (
            <p className="op-error" role="alert">
              {mutation.error}
            </p>
          )}
          <DialogFooter>
            {mutation.uncertain ? (
              <button
                type="button"
                className="agency-button primary"
                disabled={mutation.busy}
                onClick={() => void mutation.retry()}
              >
                Retry save
              </button>
            ) : (
              <>
                {writable && (
                  <small className="op-hint">Saves a record only.</small>
                )}
                <button
                  type="button"
                  className="agency-button"
                  disabled={locked}
                  onClick={dismiss}
                >
                  {writable ? "Cancel" : "Done"}
                </button>
                {writable && (
                  <button
                    className="agency-button primary"
                    disabled={locked}
                    type="submit"
                  >
                    {mutation.busy
                      ? "Saving…"
                      : type === "schedule"
                        ? "Save date"
                        : "Save activity"}
                  </button>
                )}
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
