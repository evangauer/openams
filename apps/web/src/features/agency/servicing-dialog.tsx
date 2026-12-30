"use client";
import { useState } from "react";
import { FIRST_RENEWAL_STEP } from "@openams/contracts";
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
import type { SentEmail } from "./email-model";
import { daysAfter } from "./sale-model";
import { EmailDraft, type EmailHost } from "./write-email";
import {
  dateLabel,
  today,
  type AgencySession,
  type Book,
  type AmsRecord,
} from "./model";
import {
  canOwn,
  eligibleCopies,
  reviewDate,
  expiringTogether,
  renewalBrief,
  serviceDraft,
  servicingData,
  type Action,
  type ServiceTerm,
  type Work,
} from "./servicing-model";

const actions: Record<Action, string> = {
  delivery: "Plan policy delivery",
  requirement: "Add requirement",
  endorsement: "Log endorsement request",
  renewal: "Start renewal review",
  followUp: "Update follow-up",
  submit: "Record sent request",
  resolve: "Record resolution",
  deliver: "Record delivery",
};
type Props = {
  term: ServiceTerm;
  mode: Action;
  item?: Work;
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
  close: () => void;
};
function Field({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className={`agency-field${wide ? " agency-span" : ""}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}
const primaryContact = (book: Book, account: AmsRecord<"accounts">) =>
  ((book.contacts || []) as AmsRecord<"contacts">[]).find(
    (c) =>
      !c.archivedAt &&
      c.data.primary &&
      sameAccount(book, c.data.accountId, account.id),
  );
function Evidence({
  term,
  item,
  mode,
  day,
  files,
  email,
}: {
  term: ServiceTerm;
  item: Work;
  mode: Action;
  day: string;
  files: AmsRecord<"documents">[];
  email: EmailHost;
}) {
  const b = item.data.postBind;
  const [sent, setSent] = useState<SentEmail>();
  const [copy, setCopy] = useState(
    mode === "deliver" && files.length === 1 ? files[0].id : "",
  );
  const file = files.find((f) => f.id === copy);
  const submit = mode === "submit";
  const resolve = mode === "resolve";
  const [outcome, setOutcome] = useState("");
  const noDelivery = b.kind === "delivery" || !!b.issuance;
  const kind = b.kind === "delivery" ? "policy" : "endorsement";
  const p = term.policy.data;
  const client = primaryContact(email.book, term.account);
  return (
    <>
      {!resolve && (
        <details className="sr-draft" open={!submit || undefined}>
          <summary>
            {submit ? "Request to the carrier" : `Send the ${kind} copy`}
          </summary>
          <EmailDraft
            {...email}
            text={serviceDraft(term, item)}
            start={{
              policyId: term.policy.id,
              documentId: file?.id,
              to: submit
                ? ""
                : client?.data.email || term.account.data.email || "",
              subject: submit
                ? `Change request: policy ${p.number}`
                : `Your ${p.line} ${kind === "policy" ? "policy" : "policy change"}, ${p.number}`,
            }}
            sent={setSent}
          />
        </details>
      )}
      <div className="op-grid">
        {resolve ? (
          <Field label="Outcome" wide>
            <select
              name="outcome"
              required
              value={outcome}
              onChange={(e) => setOutcome(e.target.value)}
            >
              <option value="" disabled>
                Choose the verified outcome
              </option>
              {noDelivery ? (
                <option value="not_required">Delivery not required</option>
              ) : b.kind === "requirement" ? (
                <>
                  <option value="satisfied">Satisfied</option>
                  <option value="waived">Waived with authority</option>
                </>
              ) : (
                <>
                  {b.submitted && (
                    <option value="declined">Carrier declined</option>
                  )}
                  <option value="withdrawn">Request withdrawn</option>
                </>
              )}
            </select>
          </Field>
        ) : (
          <>
            {mode === "deliver" && (
              <>
                <Field wide label="Copy delivered">
                  <select
                    name="copy"
                    required
                    value={copy}
                    onChange={(e) => setCopy(e.target.value)}
                  >
                    <option value="" disabled>
                      Choose the exact {kind} copy
                    </option>
                    {files.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.data.name} · {dateLabel(d.createdAt)} ·{" "}
                        {d.data.sha256.slice(0, 8)}
                      </option>
                    ))}
                    <option value="external">Copy kept somewhere else</option>
                  </select>
                </Field>
                {file && (
                  <a
                    className="sr-link agency-span"
                    href={`/api/agency/documents/${file.id}/content`}
                    download
                  >
                    Review {file.data.name}
                  </a>
                )}
                {copy === "external" && (
                  <Field wide label="External copy reference">
                    <input
                      required
                      maxLength={500}
                      name="copyReference"
                      placeholder="Exact file, edition or document identifier"
                    />
                  </Field>
                )}
              </>
            )}
            <Field label={submit ? "Carrier destination" : "Delivered to"}>
              <input
                key={sent?.id}
                name="recipient"
                required
                maxLength={500}
                defaultValue={sent?.to}
                placeholder={
                  submit ? "Underwriter or desk" : "Recipient and destination"
                }
              />
            </Field>
            <Field label="Method">
              <select
                key={sent?.id}
                name="method"
                required
                defaultValue={sent ? "email" : ""}
              >
                <option value="" disabled>
                  Choose method
                </option>
                <option value="email">Email</option>
                <option value="portal">Portal</option>
                <option value="mail">Mail</option>
                <option value="in_person">In person</option>
                <option value="other">Other</option>
              </select>
            </Field>
          </>
        )}
        <Field
          label={
            resolve ? "Resolution date" : submit ? "Sent date" : "Delivery date"
          }
        >
          <input
            key={sent?.id}
            type="date"
            name="occurredOn"
            required
            defaultValue={sent?.on || day}
            max={day}
            min={b.submitted?.occurredOn || b.request?.receivedOn}
          />
        </Field>
        {submit && (
          <Field label="Follow up on">
            <input
              type="date"
              name="followUpOn"
              min={day}
              required
              defaultValue={daysAfter(day, 7)}
            />
          </Field>
        )}
        <Field
          label={
            resolve
              ? "Evidence reference"
              : submit
                ? "Sent request reference"
                : "Delivery evidence"
          }
          wide={submit}
        >
          <input
            key={sent?.id}
            name="reference"
            required
            maxLength={500}
            defaultValue={sent?.reference}
            placeholder="Receipt, file or correspondence reference"
          />
        </Field>
        {resolve && (
          <Field
            label={
              outcome === "waived"
                ? "Waiver reason and authority"
                : "Resolution and authority"
            }
            wide
          >
            <textarea name="explanation" required rows={3} maxLength={2000} />
          </Field>
        )}
        <label className="sr-check agency-span" key={copy + outcome}>
          <input type="checkbox" name="confirmed" required />
          {resolve
            ? "I verified this outcome and resolved any outstanding instructions externally."
            : submit
              ? "I verified that the request was sent to this destination."
              : `I verified the exact ${kind} copy and the delivery evidence for this recipient.`}
        </label>
      </div>
    </>
  );
}
function Planning({
  term,
  book,
  session,
  mode,
  item,
  day,
}: Pick<Props, "term" | "book" | "session" | "mode" | "item"> & {
  day: string;
}) {
  const members = session.members.filter(canOwn);
  const valid = (id?: string | null) => members.find((m) => m.id === id)?.id;
  const d = term.policy.data;
  const renewal = mode === "renewal";
  const together = renewal ? expiringTogether(book, term, day) : [];
  const requirements = term.requests.filter(
    ({ data: { postBind: b } }) =>
      b.kind === "requirement" && !b.blocksId && !b.closure,
  );
  const owner =
    valid(item?.data.ownerId) ||
    valid(term.ownerId) ||
    valid(session.defaultOwnerId) ||
    valid(session.actor.userId);
  const due = renewal
    ? reviewDate(term.policy, day)
    : item && item.data.dueDate > day
      ? item.data.dueDate
      : day;
  return (
    <>
      {mode === "delivery" && (
        <p className="op-hint">
          Assign responsibility for checking the policy copy and recording
          delivery.{" "}
          {requirements.length
            ? "Select up to 10 items that must be cleared before this delivery."
            : "You can add requirements after saving the plan."}
        </p>
      )}
      {renewal && (
        <p className="op-hint">
          This opens an internal review for the term expiring{" "}
          {dateLabel(d.expirationDate)}. The suggested date is 90 days before
          expiration, or today if the window has started. Review the notes from
          this term and verify loss history against current records.
        </p>
      )}
      <div className="op-grid">
        {mode === "delivery" &&
          requirements.map((r) => (
            <label className="sr-check agency-span" key={r.id}>
              <input name="prerequisites" type="checkbox" value={r.id} />
              {r.data.title} · due {dateLabel(r.data.dueDate)}
            </label>
          ))}
        {together.length > 0 && (
          <fieldset className="agency-span sr-together">
            <legend>Also expiring that day</legend>
            {together.map((p) => (
              <label className="sr-check" key={p.id}>
                <input
                  name="alsoPolicyIds"
                  type="checkbox"
                  value={p.id}
                  defaultChecked
                />
                {p.data.line} · {p.data.number} · {p.data.carrier}
              </label>
            ))}
          </fieldset>
        )}
        {mode === "requirement" && (
          <>
            <Field label="Required item" wide>
              <input
                name="title"
                required
                maxLength={500}
                placeholder="e.g. Signed equipment schedule"
              />
            </Field>
            <Field label="Instructions and evidence needed" wide>
              <textarea name="details" rows={2} maxLength={10000} />
            </Field>
            {term.latestDelivery &&
              !term.latestDelivery.data.postBind.closure && (
                <label className="sr-check agency-span">
                  <input name="blocks" type="checkbox" />
                  Require clearance before this policy delivery
                </label>
              )}
          </>
        )}
        {mode === "endorsement" && (
          <>
            <Field label="Requested by">
              <input
                required
                maxLength={500}
                name="requestedBy"
                defaultValue={
                  primaryContact(book, term.account)?.data.name ||
                  term.account.data.name
                }
              />
            </Field>
            <Field label="Received on">
              <input
                type="date"
                required
                name="receivedOn"
                max={day}
                defaultValue={day}
              />
            </Field>
            <Field label="Requested effective date">
              <input
                type="date"
                name="effectiveDate"
                required
                min={d.effectiveDate}
                max={d.expirationDate}
              />
            </Field>
            <Field label="Client instruction reference">
              <input name="reference" required maxLength={500} />
            </Field>
            <Field wide label="Requested change">
              <textarea
                rows={3}
                required
                maxLength={2000}
                name="change"
                placeholder="Describe the change for the carrier. This wording appears in the request draft."
              />
            </Field>
          </>
        )}
        <Field label="Assigned to">
          <select name="ownerId" required defaultValue={owner || ""}>
            <option disabled value="">
              Choose a team member
            </option>
            {members.map((m) => (
              <option value={m.id} key={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={renewal ? "Review date" : "Due date"}>
          <input
            name="dueDate"
            type="date"
            required
            min={day}
            max={renewal ? d.expirationDate : undefined}
            defaultValue={due}
          />
        </Field>
        {mode === "followUp" && (
          <Field label="Request status" wide>
            <select name="status" defaultValue={item?.data.status}>
              <option value="open">Open</option>
              <option value="in_progress">In progress</option>
              <option value="waiting">Waiting</option>
            </select>
          </Field>
        )}
        {(renewal || mode === "followUp") && (
          <Field label="Next action" wide>
            <input
              required
              name="nextAction"
              maxLength={500}
              defaultValue={
                renewal
                  ? FIRST_RENEWAL_STEP
                  : item?.data.postBind.nextAction
              }
            />
          </Field>
        )}
        {renewal && (
          <Field label="Preparation notes" wide>
            <textarea
              rows={5}
              name="notes"
              defaultValue={renewalBrief(book, term)}
              maxLength={10000}
              placeholder="Changes, information to request and marketing plans"
            />
          </Field>
        )}
      </div>
    </>
  );
}

export function ServicingDialog({
  term,
  item,
  mode,
  book,
  session,
  saved,
  close,
}: Props) {
  const p = term.policy;
  const day = today(session.timeZone);
  const [dirty, change] = useState(false);
  const save = useAccountCommand((records) => {
    saved(records);
    close();
  });
  const locked = save.busy || save.uncertain;
  const files =
    item && mode === "deliver" ? eligibleCopies(book, term, item) : [];
  const { leave, question } = useUnsaved("Discard unsaved service details?", dirty, locked);
  function submit(f: FormData) {
    if (locked) return;
    const data = servicingData(mode, f, term, files);
    void save.run(() => ({
      kind: item ? "services" : "policies",
      action: item ? "service.progress" : "policy.service",
      recordId: (item || p).id,
      expectedVersion: (item || p).version,
      id: crypto.randomUUID(),
      data: item ? { policyVersion: p.version, event: data } : data,
      reason: "",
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
        className="agency-dialog op-editor sr-dialog"
        showClose={!locked}
        guard={false}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{actions[mode]}</DialogTitle>
          <DialogDescription>
            {term.account.data.name} · {p.data.number} · {p.data.carrier}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(new FormData(e.currentTarget));
          }}
        >
          <DialogBody>
            {item && (
              <div className="sr-callout">
                <strong>{item.data.title}</strong>
                <p>{item.data.description || item.data.postBind.nextAction}</p>
              </div>
            )}
            <fieldset disabled={locked} onChange={() => change(true)}>
              {item && mode !== "followUp" ? (
                <Evidence
                  term={term}
                  item={item}
                  mode={mode}
                  day={day}
                  files={files}
                  email={{
                    accountId: term.account.id,
                    book,
                    session,
                    filed: saved,
                  }}
                />
              ) : (
                <Planning
                  book={book}
                  term={term}
                  item={item}
                  mode={mode}
                  session={session}
                  day={day}
                />
              )}
            </fieldset>
          </DialogBody>
          {save.error && (
            <p className="op-error" role="alert">
              {save.error}
            </p>
          )}
          <DialogFooter>
            {save.uncertain ? (
              <button
                disabled={save.busy}
                className="agency-button primary"
                type="button"
                onClick={() => void save.retry()}
              >
                Retry same save
              </button>
            ) : (
              <>
                <small className="op-hint">
                  Saving records this step. It does not send anything or change
                  the policy with the carrier.
                </small>
                <button
                  type="button"
                  disabled={locked}
                  className="agency-button"
                  onClick={() => leave(close)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={locked}
                  className="agency-button primary"
                >
                  {save.busy ? "Saving…" : actions[mode]}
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
