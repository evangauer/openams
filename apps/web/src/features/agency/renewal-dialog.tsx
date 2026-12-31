"use client";

import { useState } from "react";
import { amsCanWrite, type AmsRenewalMarketing } from "@openams/contracts";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useUnsaved } from "@/components/ui/question";
import { useAccountCommand } from "./account-command";
import { sameAccount } from "./account-identity-model";
import {
  dateLabel,
  money,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import type { SentEmail } from "./email-model";
import { EmailDraft } from "./write-email";
import {
  lossRunRequest,
  marketingData,
  outcomeLabel,
  type Case,
  type Line,
} from "./renewal-model";

const actions = {
  start: "Start marketing",
  review: "Save renewal review",
  draft: "Create replacement draft",
  finish: "Finish renewal",
};
type Props = {
  current: Case;
  line: Line;
  mode: AmsRenewalMarketing["type"];
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
  close: () => void;
};

function Plan({ current, line, session }: Props) {
  const policy = line.policy!.data;
  const members = session.members.filter(
    (m) => m.active && amsCanWrite(m.role, "opportunities"),
  );
  const owner = [
    policy.producerId,
    current.account.data.producerId,
    current.record.data.ownerId,
    session.actor.userId,
  ].find((id) => members.some((m) => m.id === id));
  const day = today(session.timeZone);
  return (
    <>
      <p className="op-hint">
        Create one linked submission with {money(policy.premiumCents)} as the
        expiring premium. The proposed start date is{" "}
        {dateLabel(policy.expirationDate)}. All markets begin as planned.
      </p>
      <div className="op-grid">
        <label className="agency-field">
          <span>Producer</span>
          <select name="producerId" required defaultValue={owner || ""}>
            <option value="">Choose a producer</option>
            {members.map((m) => (
              <option value={m.id} key={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label className="agency-field">
          <span>Review due</span>
          <input
            type="date"
            required
            name="dueDate"
            min={day}
            defaultValue={
              current.due > day && current.due < policy.expirationDate
                ? current.due
                : day
            }
          />
        </label>
        <label className="rm-check agency-span">
          <input
            name="incumbent"
            type="checkbox"
            defaultChecked={!policy.nonrenewal}
          />
          Include {policy.carrier} as the incumbent market
        </label>
        {policy.nonrenewal && (
          <p className="rm-warning agency-span">
            Nonrenewal notice dated {dateLabel(policy.nonrenewal.noticeDate)}.
            Check the notice before including the incumbent.
          </p>
        )}
        <label className="agency-field agency-span">
          <span>Additional markets</span>
          <textarea
            name="markets"
            rows={3}
            placeholder="One carrier or wholesale market per line"
          />
        </label>
      </div>
    </>
  );
}

function Collection({ current, line, session, book, saved }: Props) {
  const d = line.deal!.data;
  const source = d.renewal!;
  const day = today(session.timeZone);
  const req = (id: string) =>
    d.preparation!.requirements.find((r) => r.id === id)!;
  const exposures = req("renewal_exposures"),
    losses = req("renewal_losses");
  const [status, setStatus] = useState({
    exposures: exposures.status,
    losses: losses.status,
  });
  const [sent, setSent] = useState<SentEmail>();
  const files = ((book.documents || []) as AmsRecord<"documents">[]).filter(
    (f) =>
      !f.archivedAt &&
      f.data.category === "claims" &&
      !f.data.submissionOutput &&
      (!f.data.policyId || f.data.policyId === line.id) &&
      sameAccount(book, f.data.accountId, current.account.id),
  );
  const draft = lossRunRequest(current.account, line.policy!);
  return (
    <>
      {line.policy!.version !== source.policyVersion && (
        <p className="rm-warning">
          Expiring term changed from revision {source.policyRevision} to{" "}
          {line.policy!.revision}. Check the new premium of{" "}
          {money(line.policy!.data.premiumCents)}, coverage and any quotes
          before updating the comparison.
        </p>
      )}
      <p className="op-hint">
        The notes and evidence below stay internal. Enter any carrier-facing
        wording separately in submission preparation.
      </p>
      {(["exposures", "losses"] as const).map((name) => {
        const row = name === "exposures" ? exposures : losses;
        const label = name === "exposures" ? "Exposures" : "Loss runs";
        const open = status[name] === "requested" || status[name] === "needed";
        return (
          <div key={name} className="rm-review">
            <h3>{row.label}</h3>
            {name === "losses" && (
              <details className="rm-disclosure">
                <summary>Review loss run request draft</summary>
                <EmailDraft
                  accountId={current.account.id}
                  book={book}
                  session={session}
                  filed={saved}
                  text={draft}
                  start={{
                    policyId: line.id,
                    subject: `Loss run request: policy ${line.policy!.data.number}`,
                  }}
                  sent={(email) => {
                    setSent(email);
                    setStatus((now) => ({ ...now, losses: "requested" }));
                  }}
                />
              </details>
            )}
            <div className="op-grid">
              <label className="agency-field">
                <span>{label} status</span>
                <select
                  name={name}
                  value={status[name]}
                  onChange={(e) =>
                    setStatus({ ...status, [name]: e.target.value })
                  }
                >
                  <option value="needed">Needed</option>
                  <option value="requested">Requested</option>
                  <option value="received">
                    {name === "exposures"
                      ? "Reviewed"
                      : "Received and reviewed"}
                  </option>
                  <option value="waived">Waived with authority</option>
                </select>
              </label>
              {open && (
                <label className="agency-field">
                  <span>{label} due date</span>
                  <input
                    type="date"
                    required
                    name={name + "Due"}
                    defaultValue={row.dueDate || day}
                  />
                </label>
              )}
              {name === "losses" && status.losses === "received" && (
                <label className="agency-field">
                  <span>Claims file on record</span>
                  <select
                    name="lossDocumentId"
                    defaultValue={source.lossDocumentId || ""}
                  >
                    <option value="">Use evidence reference</option>
                    {files.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.data.name} · {dateLabel(f.createdAt)} ·{" "}
                        {f.data.sha256.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="agency-field agency-span">
                <span>{label} notes and evidence</span>
                <textarea
                  key={name === "losses" ? sent?.id : undefined}
                  rows={2}
                  name={name + "Note"}
                  required={status[name] !== "needed"}
                  maxLength={500}
                  defaultValue={
                    name === "losses" && sent
                      ? [`${sent.reference}, to ${sent.to}`, row.note]
                          .filter(Boolean)
                          .join("\n")
                          .slice(0, 500)
                      : row.note
                  }
                  placeholder={
                    status[name] === "waived"
                      ? "Who authorized the waiver and why?"
                      : open
                        ? "What is needed or when and how was it requested?"
                        : name === "exposures"
                          ? "Changes or no change, source and review date"
                          : "Valuation date, source and claim details to verify"
                  }
                />
              </label>
            </div>
          </div>
        );
      })}
      <label className="rm-check">
        <input type="checkbox" required name="reviewed" />I checked these
        statuses and references against the current expiring term.
      </label>
    </>
  );
}

function Replacement({ line }: Props) {
  const b = line.deal!.data.binding!;
  return (
    <>
      <div className="rm-review">
        <h3>
          {b.carrier} · {b.line}
        </h3>
        <p>
          {dateLabel(b.effectiveDate)} – {dateLabel(b.expirationDate)} ·{" "}
          {money(b.premiumCents)} quoted
        </p>
        <p>Confirmation · {b.confirmation?.reference}</p>
        {b.confirmation?.assessment.status === "review" && (
          <p className="rm-warning">{b.confirmation.assessment.details}</p>
        )}
        {b.effectiveDate !== line.policy!.data.expirationDate && (
          <p className="rm-warning">
            Check the gap between expiration and the proposed effective date.
          </p>
        )}
      </div>
      <div className="op-grid">
        <label className="agency-field">
          <span>Replacement policy number</span>
          <input required name="number" maxLength={500} />
        </label>
        <label className="agency-field">
          <span>Billing</span>
          <select name="billing" required defaultValue="">
            <option value="">Choose billing</option>
            <option value="direct">Direct bill</option>
            <option value="agency">Agency bill</option>
          </select>
        </label>
      </div>
      <p className="op-hint">
        The draft uses the chosen quote. Review terms, taxes, fees, exposures,
        limits and commission on the new policy before recording issuance. These
        details do not carry over.
      </p>
      <label className="rm-check">
        <input type="checkbox" required name="reviewed" />I checked the
        confirmation and want to prepare a draft for review.
      </label>
    </>
  );
}

export function RenewalDialog(props: Props) {
  const { mode, current, line, saved, close } = props;
  const [dirty, setDirty] = useState(false);
  const mutation = useAccountCommand((records) => {
    saved(records);
    close();
  });
  const locked = mutation.busy || mutation.uncertain;
  const { leave, question } = useUnsaved("Discard unsaved renewal changes?", dirty, locked);
  function submit(data: FormData) {
    if (locked) return;
    void mutation.run(() => ({
      id: crypto.randomUUID(),
      kind: "renewals",
      recordId: current.record.id,
      expectedVersion: current.record.version,
      action: "renewal.market",
      reason: String(data.get("reason") || ""),
      data: marketingData(mode, data, current, line),
    }));
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) leave(close);
      }}
    >
      <DialogContent
        className="agency-dialog op-editor rm-dialog"
        showClose={!locked}
        guard={false}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            {mode === "review"
              ? "Review exposures and loss runs"
              : actions[mode]}
          </DialogTitle>
          <DialogDescription>
            {current.account.data.name} ·{" "}
            {mode === "finish"
              ? current.record.data.title
              : line.policy?.data.number}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(new FormData(e.currentTarget));
          }}
        >
          <DialogBody>
            <fieldset onChange={() => setDirty(true)} disabled={locked}>
              {mode === "start" ? (
                <Plan {...props} />
              ) : mode === "review" ? (
                <Collection {...props} />
              ) : mode === "draft" ? (
                <Replacement {...props} />
              ) : (
                <>
                  <div className="rm-review">
                    <h3>{outcomeLabel(current.outcome!)}</h3>
                    {current.lines.map((l) => (
                      <p key={l.id}>
                        {l.policy?.data.line} · {l.policy?.data.number} →{" "}
                        {l.replacement
                          ? `${l.replacement.data.number} · ${l.replacement.data.carrier} · ${money(l.replacement.data.premiumCents)}`
                          : `Lost · ${l.deal?.data.outcomeReason}`}
                      </p>
                    ))}
                  </div>
                  <label className="agency-field">
                    <span>Renewal outcome and reason</span>
                    <textarea
                      required
                      name="reason"
                      rows={3}
                      maxLength={500}
                    />
                  </label>
                  <label className="rm-check">
                    <input type="checkbox" required name="reviewed" />I reviewed
                    every outcome and replacement. Close this case and include
                    it in retention reporting.
                  </label>
                </>
              )}
            </fieldset>
          </DialogBody>
          {mutation.error && (
            <p role="alert" className="op-error">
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
                Retry same save
              </button>
            ) : (
              <>
                <small className="op-hint">
                  Saving records your review. It does not send or bind
                  anything.
                </small>
                <button
                  className="agency-button"
                  type="button"
                  disabled={locked}
                  onClick={() => leave(close)}
                >
                  Cancel
                </button>
                <button
                  className="agency-button primary"
                  type="submit"
                  disabled={locked}
                >
                  {mutation.busy ? "Saving…" : actions[mode]}
                </button>
              </>
            )}
          </DialogFooter>
        </form>
        {question}
      </DialogContent>
    </Dialog>
  );
}
