"use client";
import { useState } from "react";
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
function Draft({ term, item }: { term: ServiceTerm; item: Work }) {
  const [result, setResult] = useState("");
  const text = serviceDraft(term, item);
  return (
    <details className="sr-draft">
      <summary>Review copyable draft</summary>
      <p>{text}</p>
      <button
        className="agency-button"
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setResult(
              "Copied. Check the wording and files before sending externally.",
            );
          } catch {
            setResult("Select the draft above to copy it manually.");
          }
        }}
      >
        Copy draft
      </button>{" "}
      <small role="status">{result}</small>
    </details>
  );
}
function Evidence({
  term,
  item,
  mode,
  day,
  files,
}: {
  term: ServiceTerm;
  item: Work;
  mode: Action;
  day: string;
  files: AmsRecord<"documents">[];
}) {
  const b = item.data.postBind;
  const [copy, setCopy] = useState("");
  const file = files.find((f) => f.id === copy);
  const submit = mode === "submit";
  const resolve = mode === "resolve";
  const [outcome, setOutcome] = useState("");
  const noDelivery = b.kind === "delivery" || !!b.issuance;
  const kind = b.kind === "delivery" ? "policy" : "endorsement";
  return (
    <>
      {!resolve && <Draft term={term} item={item} />}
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
                    <option value="external">Copy kept outside OpenAMS</option>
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
                name="recipient"
                required
                maxLength={500}
                placeholder={
                  submit ? "Underwriter or desk" : "Recipient and destination"
                }
              />
            </Field>
            <Field label="Method">
              <select name="method" required defaultValue="">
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
            type="date"
            name="occurredOn"
            required
            max={day}
            min={b.submitted?.occurredOn || b.request?.receivedOn}
          />
        </Field>
        {submit && (
          <Field label="Follow up on">
            <input type="date" name="followUpOn" min={day} required />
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
            name="reference"
            required
            maxLength={500}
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
              ? "I verified that the request was sent to this destination outside OpenAMS."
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
              <input required maxLength={500} name="requestedBy" />
            </Field>
            <Field label="Received on">
              <input type="date" required name="receivedOn" max={day} />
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
                  ? "Review exposures, claims and outstanding service items"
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
  function dismiss() {
    if (
      !locked &&
      (!dirty || window.confirm("Discard unsaved service details?"))
    )
      close();
  }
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
        if (!open) dismiss();
      }}
    >
      <DialogContent
        className="agency-dialog op-editor sr-dialog"
        showClose={!locked}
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
                  Internal record only. Nothing is sent or changed with the
                  carrier.
                </small>
                <button
                  type="button"
                  disabled={locked}
                  className="agency-button"
                  onClick={dismiss}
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
      </DialogContent>
    </Dialog>
  );
}
