"use client";

import { marketingPath } from "./renewal-model";
import { servicingPath } from "./servicing-model";
import { useState } from "react";
import { Check as Tick } from "lucide-react";
import {
  carrierIndex,
  downloadCurrent,
  findCarrier,
} from "@openams/contracts";
import type { AmsBindingAction } from "@openams/contracts";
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
import { canonicalAccountId, sameAccount } from "./account-identity-model";
import { accountItems } from "./contents-model";
import { dateLabel, findAccount, money, today, type AmsRecord } from "./model";
import type { OpportunityProps } from "./opportunities";
import type { Opportunity } from "./opportunity-model";
import { Choice, Plan, Check } from "./binding-choice";
import {
  BindingHistory,
  NEW_POLICY,
  RecordEvent,
  Reconcile,
} from "./binding-review";
import {
  boundFields,
  copiesExpiring,
  issuedPolicy,
  renewalPlan,
  renews,
  termMonths,
  type IssuedFields,
} from "./sale-model";
import { bindingCommand, blockers, currentBinding } from "./binding-model";
import type { Carrier } from "./carrier-model";
import "./binding.css";

type Mode = AmsBindingAction["type"] | "history";
const actions: Record<Mode, string> = {
  select: "Record client choice",
  plan: "Save plan",
  request: "Record sent request",
  confirm: "Record confirmation",
  reconcile: "Reconcile and record win",
  stop: "End tracking",
  history: "Done",
};

export function BindingDialog({
  record,
  book,
  session,
  saved,
  filed,
  back,
  close,
  navigate,
}: OpportunityProps & {
  record: Opportunity;
  /** Shows the opportunity itself. */
  back: () => void;
  close: () => void;
  /** Takes records that are not this opportunity, such as a filed email. */
  filed: OpportunityProps["saved"];
}) {
  const d = record.data;
  const b = d.binding;
  const account = findAccount(book, canonicalAccountId(book, d.accountId));
  const expiring = book.policies?.find((p) => p.id === d.renewal?.policyId) as
    AmsRecord<"policies"> | undefined;
  const editable =
    !d.closedAt &&
    account?.archivedAt === null &&
    session.writableKinds.includes("opportunities");
  const active = !!b && !b.stopped && !b.reconciliation;
  const applicant = account?.data.legalName || account?.data.name || "";
  const waiting = b ? blockers(record, b, applicant) : [];
  const contact =
    ((book.contacts || []) as AmsRecord<"contacts">[]).find(
      (c) =>
        !c.archivedAt &&
        c.data.primary &&
        sameAccount(book, c.data.accountId, d.accountId),
    )?.data.name ||
    (account?.data.type === "person" ? account.data.name : "");
  const destination =
    b?.recipient ||
    (b &&
      findCarrier(carrierIndex((book.carriers || []) as Carrier[]), b.carrier)
        ?.data.submissionEmail) ||
    "";
  if (b?.download) {
    const reviewed = book.policies?.find(
      (p) => p.id === b.download?.policyId,
    ) as AmsRecord<"policies"> | undefined;
    if (
      b.applicant !== applicant ||
      b.download.status !== "cleared" ||
      !downloadCurrent(b.download, reviewed)
    )
      waiting.push(
        "A manager must clear the current carrier download for this policy first.",
      );
  }
  const initial: Mode =
    !editable || b?.stopped
      ? "history"
      : !b
        ? "select"
        : b.confirmation
          ? "reconcile"
          : b.request
            ? "confirm"
            : !b.recipient || waiting.length
              ? "plan"
              : "request";
  const [mode, setMode] = useState<Mode>(initial);
  const [conditions, setConditions] = useState(b?.conditions || []);
  const [dirty, setDirty] = useState(false);
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  const day = today(session.timeZone);
  const files = ((book.documents || []) as AmsRecord<"documents">[])
    .filter(
      (f) =>
        !f.archivedAt &&
        f.data.submissionOutput?.opportunityId === record.id &&
        sameAccount(book, d.accountId, f.data.accountId),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const policies = ((book.policies || []) as AmsRecord<"policies">[]).filter(
    (p) =>
      !p.archivedAt &&
      p.data.status === "active" &&
      (!b?.download || p.id === b.download.policyId) &&
      (!d.renewal || p.data.previousPolicyId === d.renewal.policyId) &&
      sameAccount(book, d.accountId, p.data.accountId),
  );
  // A renewal in a carrier download is reconciled with the term that download names.
  const enterable =
    !!b && !b.download && session.writableKinds.includes("policies");
  const [picked, pick] = useState(enterable && !policies.length ? NEW_POLICY : "");
  const [fields, setFields] = useState<IssuedFields | null>(null);
  const [problem, setProblem] = useState("");
  const issuedFields = fields || (b ? boundFields(book, d, b) : null);
  const adding = mode === "reconcile" && picked === NEW_POLICY && issuedFields;
  const step =
    mode === "select" || !active ? 0 : b?.confirmation ? 3 : b?.request ? 2 : 1;
  const { leave, question } = useUnsaved("Discard unsaved changes to this review?", dirty, locked);
  const go = (next: Mode) =>
    leave(() => {
      setDirty(false);
      setConditions(b?.conditions || []);
      setProblem("");
      mutation.clearConflict();
      setMode(next);
    });
  const blocked =
    waiting.length > 0 && (mode === "request" || mode === "reconcile");
  function submit(form: FormData) {
    if (locked || !editable || mode === "history" || blocked) return;
    const issued = adding
      ? issuedPolicy(adding, accountItems(book, d.accountId))
      : undefined;
    setProblem(issued && "problem" in issued ? issued.problem : "");
    if (issued && "problem" in issued) return;
    void mutation.run(() => ({
      kind: "opportunities",
      action: "opportunity.binding",
      id: crypto.randomUUID(),
      recordId: record.id,
      expectedVersion: record.version,
      data: bindingCommand(mode, form, conditions, policies, issued?.policy),
      ...(issued?.items && { items: issued.items }),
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
        className="agency-dialog op-editor bind-dialog"
        showClose={!locked}
        guard={false}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Proposal to bind</DialogTitle>
          <DialogDescription>
            {applicant} · {d.line} · {d.title}
          </DialogDescription>
        </DialogHeader>
        {d.renewal && (
          <button
            className="op-link"
            type="button"
            disabled={dirty || locked}
            onClick={() =>
              navigate(marketingPath(d.renewal?.caseId, d.renewal?.policyId))
            }
          >
            {b?.confirmation && !b.reconciliation
              ? "Review replacement in renewal marketing"
              : "Back to renewal marketing"}
          </button>
        )}
        <ol className="bind-steps">
          {["Client choice", "Bind request", "Confirmation", "Issued term"].map(
            (label, i) => {
              const done = !!b?.reconciliation || i < step;
              return (
                <li
                  key={label}
                  data-done={done}
                  aria-current={i === step && !done ? "step" : undefined}
                >
                  <span>{done ? <Tick size={13} /> : i + 1}</span>
                  {label}
                </li>
              );
            },
          )}
        </ol>
        <form
          key={mode}
          onSubmit={(e) => {
            e.preventDefault();
            submit(new FormData(e.currentTarget));
          }}
        >
          <DialogBody>
            {b && mode !== "select" && (
              <div className="op-notice">
                <div className="op-heading">
                  <strong>
                    {b.carrier} · {money(b.premiumCents)}
                  </strong>
                  <span>
                    {dateLabel(b.effectiveDate)} – {dateLabel(b.expirationDate)}
                  </span>
                </div>
                <p>
                  {b.stopped
                    ? "Tracking ended"
                    : b.reconciliation
                      ? `Won · ${b.reconciliation.number} reconciled`
                      : b.confirmation
                        ? `Carrier confirmation recorded · ${b.confirmation.reference}`
                        : b.request
                          ? "Request recorded · Awaiting written confirmation"
                          : "Client choice recorded · No request recorded"}
                </p>
                {b.confirmation &&
                  !b.stopped &&
                  session.carrierFilesEnabled &&
                  (!b.reconciliation || b.download) && (
                    <button
                      type="button"
                      className="op-link"
                      disabled={dirty || locked}
                      onClick={() =>
                        navigate("documents/reconcile/" + record.id)
                      }
                    >
                      {b.download
                        ? "Open download review"
                        : "Reconcile carrier download"}
                    </button>
                  )}
                {b.reconciliation && (
                  <button
                    type="button"
                    className="agency-button primary"
                    onClick={() =>
                      navigate(servicingPath(b.reconciliation?.policyId))
                    }
                  >
                    Post-bind servicing
                  </button>
                )}
              </div>
            )}
            {mode !== "select" && mode !== "stop" && editable && active && (
              <>
                <div className="bind-tools">
                  {mode !== "plan" && (
                    <button
                      className="op-link"
                      type="button"
                      disabled={locked}
                      onClick={() => go("plan")}
                    >
                      {b?.request
                        ? "Manage conditions"
                        : "Edit plan and conditions"}
                    </button>
                  )}
                  {mode === "plan" && initial !== "plan" && (
                    <button
                      type="button"
                      disabled={locked}
                      className="op-link"
                      onClick={() => go(initial)}
                    >
                      Back to review
                    </button>
                  )}
                  {b?.confirmation && (
                    <button
                      className="op-link"
                      type="button"
                      disabled={locked || dirty}
                      onClick={() => navigate("policies")}
                    >
                      Open Policy terms
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={locked || !!b?.download}
                    title={
                      b?.download
                        ? "Withdraw the download review before ending tracking."
                        : undefined
                    }
                    className="op-link"
                    onClick={() => go("stop")}
                  >
                    End tracking
                  </button>
                </div>
                {waiting.length > 0 && mode !== "confirm" && (
                  <div className="bind-block">
                    <strong>
                      Resolve before{" "}
                      {b?.request ? "recording a win" : "requesting a bind"}
                    </strong>
                    <ul>
                      {waiting.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                    <p>
                      Update conditions here. Resolve missing information and
                      submission requirements on the opportunity.
                    </p>
                  </div>
                )}
              </>
            )}
            {mode === "history" &&
              editable &&
              b?.stopped &&
              d.markets.some((m) => m.status === "quoted") && (
                <button
                  type="button"
                  className="agency-button primary"
                  onClick={() => go("select")}
                >
                  Record new choice
                </button>
              )}
            <fieldset disabled={locked} onChange={() => setDirty(true)}>
              {mode === "select" && (
                <Choice
                  record={record}
                  files={files}
                  day={day}
                  timeZone={session.timeZone || "UTC"}
                  contact={contact}
                  months={termMonths(
                    expiring?.data.effectiveDate ?? "",
                    expiring?.data.expirationDate ?? "",
                  )}
                />
              )}
              {mode === "plan" && b && (
                <Plan
                  binding={b}
                  destination={destination}
                  conditions={conditions}
                  update={(rows) => {
                    setDirty(true);
                    setConditions(rows);
                  }}
                />
              )}
              {(mode === "request" || mode === "confirm") && !blocked && b && (
                <RecordEvent
                  binding={b}
                  day={day}
                  email={{ accountId: d.accountId, book, session, filed }}
                />
              )}
              {mode === "reconcile" && b && (
                <Reconcile
                  book={book}
                  binding={b}
                  policies={policies}
                  id={picked}
                  pick={pick}
                  issued={
                    enterable && issuedFields
                      ? {
                          fields: issuedFields,
                          set: (next) => {
                            setDirty(true);
                            setFields(next);
                          },
                          book,
                          session,
                          accountId: d.accountId,
                          renewed: renews(d),
                          copied: copiesExpiring(book, d),
                        }
                      : undefined
                  }
                />
              )}
              {mode === "stop" && b && (
                <>
                  <h3>End tracking for this choice</h3>
                  <p className="op-hint">
                    The history is retained. This does not withdraw a request or
                    cancel coverage. Resolve any outstanding instructions
                    directly with the carrier first.
                  </p>
                  <div className="op-grid">
                    <label className="agency-field agency-span">
                      <span>Reason for ending tracking</span>
                      <textarea
                        name="reason"
                        rows={2}
                        required
                        maxLength={2000}
                      />
                    </label>
                    {b.request && (
                      <label className="agency-field agency-span">
                        <span>Carrier resolution reference</span>
                        <input name="reference" required maxLength={500} />
                      </label>
                    )}
                    <div className="agency-span">
                      <Check>
                        I verified the client’s direction and resolved any
                        outstanding carrier request.
                      </Check>
                    </div>
                  </div>
                </>
              )}
            </fieldset>
            {b && mode !== "select" && (
              <BindingHistory
                binding={b}
                tracked={!!currentBinding(d)}
                session={session}
                day={day}
                expanded={mode === "history"}
              />
            )}
          </DialogBody>
          {(problem || mutation.error) && (
            <p role="alert" className="op-error">
              {problem || mutation.error}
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
                  {adding
                    ? `Adds the policy, its expected commission and the win. ${renewalPlan(book, adding.expirationDate, day)}`
                    : "Saving records this step. It does not send or bind anything."}
                </small>
                <button
                  className="agency-button"
                  type="button"
                  disabled={locked}
                  aria-label={
                    mode === "stop" ? "Cancel" : "Back to opportunity"
                  }
                  onClick={() => (mode === "stop" ? go(initial) : leave(back))}
                >
                  {mode === "stop" ? (
                    "Cancel"
                  ) : (
                    <>
                      <span className="bind-back-short" aria-hidden="true">
                        Back
                      </span>
                      <span className="bind-back-long">
                        Back to opportunity
                      </span>
                    </>
                  )}
                </button>
                {mode !== "history" && (
                  <button
                    type="submit"
                    className="agency-button primary"
                    disabled={
                      locked ||
                      blocked ||
                      (mode === "reconcile" && !policies.length && !enterable) ||
                      (mode === "plan" &&
                        !dirty &&
                        destination === b?.recipient)
                    }
                  >
                    {mutation.busy ? "Saving…" : actions[mode]}
                  </button>
                )}
              </>
            )}
          </DialogFooter>
        </form>
        {question}
      </DialogContent>
    </Dialog>
  );
}
