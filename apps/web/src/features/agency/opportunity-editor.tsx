"use client";

import { useState } from "react";
import {
  amsCanWrite,
  AMS_OPEN_OPPORTUNITY_STAGES,
  carrierIndex,
} from "@openams/contracts";
import { carrierNameOptions, type Carrier } from "./carrier-model";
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
import { useBackCloses } from "@/components/ui/back";
import { marketingPath, sourceWarning } from "./renewal-model";
import { useAccountCommand } from "./account-command";
import { canonicalAccountId, sameAccount } from "./account-identity-model";
import { dateLabel, findAccount, today, type AmsRecord } from "./model";
import {
  currentCoverage,
  dollarsToCents,
  stageLabels,
  type Intake,
  type Opportunity,
} from "./opportunity-model";
import { PreparedFiles } from "./submission-review";
import { HistoryStatus, useAccountHistory } from "./history";
import { RecordRevisions } from "./record-revisions";
import { bindingDue, bindingTask, currentBinding } from "./binding-model";
import { NextStep } from "./page-header";
import { MarketSubmissions } from "./market-submissions";
import {
  OutcomeFields,
  OutcomeHistory,
  outcomeData,
} from "./opportunity-outcome";
import { LineNames } from "./issued-policy";
import { SaleFields, useSale } from "./opportunity-sale";
import type { OpportunityProps } from "./opportunities";

type Props = OpportunityProps & {
  record?: Opportunity;
  previous?: Opportunity;
  intake?: Intake;
  /** Closes this window, then does what comes next. */
  close: (then?: () => void) => void;
  nextAttempt: (record: Opportunity) => void;
  prepare: () => void;
  showBinding: () => void;
  showActivity: (market: Opportunity["data"]["markets"][number]) => void;
};

export function OpportunityEditor(props: Props) {
  const {
    book,
    record,
    previous,
    intake,
    accountId,
    session,
    saved,
    close,
    nextAttempt,
    navigate,
    open,
  } = props;
  const mutation = useAccountCommand(saved);
  const d = record?.data;
  const directory = carrierIndex(book.carriers as Carrier[] | undefined);
  const directoryNames = carrierNameOptions(book);
  const binding = d && currentBinding(d);
  const renewal = d?.renewal;
  const reviewWarning =
    renewal &&
    sourceWarning(
      d,
      book.policies?.find((p) => p.id === renewal.policyId) as
        AmsRecord<"policies"> | undefined,
    );
  const day = today(session.timeZone);
  const [account, setAccount] = useState(d?.accountId || accountId || "");
  const root = canonicalAccountId(book, account);
  const selected = findAccount(book, root);
  const [lineId, setLineId] = useState(
    intake?.data.lines.length === 1 ? intake.data.lines[0].id : "",
  );
  const prefill = currentCoverage(intake?.data, lineId);
  const [premium, setPremium] = useState(
    d?.currentPremiumCents ?? prefill.currentPremiumCents,
  );
  const [markets, setMarkets] = useState(d?.markets || []);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<"details" | "outcome" | "sale">("details");
  const outcome = mode === "outcome";
  const selling = mode === "sale";
  const [task] = useState(() =>
    (book.tasks as AmsRecord<"tasks">[] | undefined)?.find(
      (t) => t.id === d?.followUpTaskId,
    ),
  );
  const writable =
    session.writableKinds.includes("opportunities") && !selected?.archivedAt;
  const readOnly = !writable || !!d?.closedAt;
  const locked = mutation.busy || mutation.uncertain;
  const producers = session.members.filter(
    (m) => m.active && amsCanWrite(m.role, "opportunities"),
  );
  const assigned = previous?.data.producerId || selected?.data.producerId;
  const producer =
    d?.producerId ||
    (assigned && producers.some((m) => m.id === assigned)
      ? assigned
      : session.actor.userId);
  const history = useAccountHistory(account);
  const sale = useSale(book, record, day);
  const quoted = d?.markets.filter((m) => m.status === "quoted") || [];
  const sellable =
    !!record &&
    !readOnly &&
    !renewal &&
    !binding &&
    session.writableKinds.includes("policies");
  const [problem, setProblem] = useState("");
  const documents = ((book.documents || []) as AmsRecord<"documents">[]).filter(
    (r) =>
      !r.data.submissionOutput && sameAccount(book, r.data.accountId, account),
  );
  const linked =
    d?.documentIds || intake?.data.files.map((f) => f.documentId) || [];
  const sourceId = d?.formSubmissionId || intake?.id;
  const priorId = d?.previousOpportunityId || previous?.id;
  const prior = (book.opportunities as Opportunity[] | undefined)?.find(
    (row) => row.id === priorId,
  );
  const taskEditable =
    task &&
    task.data.status !== "done" &&
    !task.data.followUp.repeatEveryDays &&
    d?.followUp?.mode !== "do_not_contact";
  const year = previous
    ? previous.data.followUp?.mode === "expiration"
      ? Number(previous.data.followUp.nextExpiration.slice(0, 4))
      : previous.data.targetYear + 1
    : Number(prefill.expirationDate?.slice(0, 4) || day.slice(0, 4));

  function submit(form: FormData) {
    if (locked || (!outcome && readOnly)) return;
    setProblem("");
    if (selling && record) {
      const result = sale.result(form.has("confirmed"));
      if ("problem" in result) {
        setProblem(result.problem);
        return;
      }
      void mutation.run(() => ({
        kind: "opportunities",
        action: "opportunity.sell",
        id: crypto.randomUUID(),
        recordId: record.id,
        expectedVersion: record.version,
        data: result.sale,
        ...(result.items && { items: result.items }),
        reason: "",
      }));
      return;
    }
    if (outcome && record) {
      void mutation.run(() => ({
        kind: "opportunities",
        action: task ? "opportunity.reschedule" : "opportunity.close",
        id: crypto.randomUUID(),
        recordId: record.id,
        expectedVersion: record.version,
        data: outcomeData(form, task),
        reason: String(form.get("reason") || ""),
      }));
      return;
    }
    const data = {
      ...Object.fromEntries(form),
      title:
        String(form.get("title")).trim() ||
        `${form.get("line")} ${form.get("targetYear")}`,
      accountId: account,
      currentPremiumCents: premium,
      expirationDate: form.get("expirationDate") || null,
      targetYear: Number(form.get("targetYear")),
      documentIds: form.getAll("documentIds"),
      markets,
      ...(!record && {
        previousOpportunityId: previous?.id || null,
        formSubmissionId: intake?.id || null,
      }),
    };
    void mutation.run(() => ({
      kind: "opportunities",
      action: record ? "update" : "create",
      id: crypto.randomUUID(),
      recordId: record?.id,
      expectedVersion: record?.version,
      data,
      reason: "",
    }));
  }
  const { leave, question } = useUnsaved("Discard unsaved opportunity changes?", dirty, locked);
  /** Closes what is on top: a sale or loss being recorded first, then the window. */
  const dismiss = () =>
    leave(() => {
      if (mode === "details") return close();
      setMode("details");
      sale.reset();
      setDirty(false);
      setProblem("");
      mutation.clearConflict();
    });
  // It is on top of the window, so leaving the page closes them both.
  useBackCloses(dismiss, mode !== "details");

  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) dismiss();
      }}
    >
      <DialogContent
        className="agency-dialog op-editor"
        showClose={!locked}
        guard={false}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            {selling
              ? "Record sale"
              : outcome
                ? task
                  ? "Change follow-up"
                  : "Record outcome"
                : d?.title ||
                (previous ? "Start next attempt" : "New opportunity")}
          </DialogTitle>
          <DialogDescription>
            {d
              ? `${selected?.data.name || "Account"} · ${d.line} · ${d.targetYear} · ${stageLabels[d.stage]}`
              : previous
                ? "Review the new year and confirm current coverage. The earlier attempt stays on file."
                : intake
                  ? "Check the filed answers and select the relevant documents before saving."
                  : "Start a separate opportunity for each line and year."}
          </DialogDescription>
        </DialogHeader>
        <form
          key={mode}
          onSubmit={(event) => {
            event.preventDefault();
            submit(new FormData(event.currentTarget));
          }}
        >
          <DialogBody>
            {selling && record ? (
              <fieldset disabled={locked} onChange={() => setDirty(true)}>
                <SaleFields
                  sale={sale}
                  set={(fields) => {
                    setDirty(true);
                    sale.setFields(fields);
                  }}
                  record={record}
                  book={book}
                  session={session}
                  day={day}
                />
              </fieldset>
            ) : outcome && record ? (
              <fieldset disabled={locked} onChange={() => setDirty(true)}>
                <OutcomeFields
                  {...props}
                  record={record}
                  today={day}
                  task={task}
                />
              </fieldset>
            ) : (
              <>
                {renewal && (
                  <div className="op-notice">
                    <button
                      type="button"
                      className="op-link"
                      disabled={locked || dirty}
                      onClick={() =>
                        navigate(
                          marketingPath(renewal.caseId, renewal.policyId),
                        )
                      }
                    >
                      Back to renewal marketing
                    </button>
                    <p>
                      {reviewWarning ||
                        "Expiring details come from the linked policy. Record retained business through Proposal to bind."}
                    </p>
                  </div>
                )}
                {sellable && (
                  <div className="sp-entry">
                    <div>
                      <strong>Sold?</strong>
                      <p>
                        {dirty
                          ? "Save your changes before recording the sale."
                          : quoted.length === 1
                            ? `Turn the ${quoted[0].carrier} quote into the issued policy.`
                            : "Turn this opportunity into the issued policy."}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={locked || dirty}
                      className={`agency-button${quoted.length ? " primary" : ""}`}
                      onClick={() => setMode("sale")}
                    >
                      Record sale
                    </button>
                  </div>
                )}
                {record && !readOnly && (
                  <div className="sp-entry">
                    <div>
                      <strong>Submission preparation</strong>
                      <p>
                        {dirty
                          ? "Save your changes before preparing documents."
                          : "Track requirements, assemble a packet or compare quotes."}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={locked || dirty}
                      className={`agency-button${sellable && quoted.length ? "" : " primary"}`}
                      onClick={props.prepare}
                    >
                      Prepare submission
                    </button>
                  </div>
                )}
                {record &&
                  (d?.binding ||
                    (!readOnly &&
                      d?.markets.some((m) => m.status === "quoted"))) && (
                    <div className="sp-entry">
                      <div>
                        <strong>
                          {d?.binding ? (
                            <NextStep
                              step={{
                                text: bindingTask(d.binding),
                                date: bindingDue(d.binding),
                              }}
                              day={day}
                            />
                          ) : (
                            "Client decision"
                          )}
                        </strong>
                        <p>
                          {d?.binding
                            ? d.binding.carrier
                            : "Track the choice, bind request and confirmation first."}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="agency-button"
                        disabled={locked || dirty}
                        onClick={props.showBinding}
                      >
                        Proposal to bind
                      </button>
                    </div>
                  )}
                {record && <PreparedFiles book={book} record={record} />}
                {d?.closedAt && record && (
                  <OutcomeHistory
                    {...props}
                    record={record}
                    today={day}
                    task={task}
                  />
                )}
                {sourceId && (
                  <button
                    type="button"
                    disabled={dirty || locked}
                    className="op-link"
                    onClick={() => navigate(`forms/submissions/${sourceId}`)}
                  >
                    View filed intake{intake && ` · ${intake.data.formName}`}
                  </button>
                )}
                {prior && (
                  <button
                    type="button"
                    disabled={dirty || locked}
                    className="op-link"
                    onClick={() => open(prior)}
                  >
                    Previous attempt · {prior.data.targetYear} ·{" "}
                    {prior.data.outcomeReason}
                  </button>
                )}
                {record && selected && !accountId && (
                  <button
                    type="button"
                    disabled={dirty || locked}
                    className="op-link"
                    onClick={() => open(selected)}
                  >
                    Open account
                  </button>
                )}
                <fieldset
                  disabled={locked || readOnly}
                  onChange={() => setDirty(true)}
                >
                  <div className="op-grid">
                    {!record && (
                      <label className="agency-field agency-span">
                        <span>Account</span>
                        <select
                          required
                          disabled={!!accountId}
                          value={root || ""}
                          onChange={(e) => setAccount(e.target.value)}
                        >
                          <option value="">Choose a prospect or client</option>
                          {((book.accounts || []) as AmsRecord<"accounts">[])
                            .filter((r) => !r.data.consolidation)
                            .sort((a, b) =>
                              a.data.name.localeCompare(b.data.name),
                            )
                            .map((r) => (
                              <option value={r.id} key={r.id}>
                                {r.data.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                    {intake && intake.data.lines.length > 1 && (
                      <label className="agency-field agency-span">
                        <span>Line from intake</span>
                        <select
                          required
                          value={lineId}
                          onChange={(e) => {
                            setLineId(e.target.value);
                            setPremium(
                              currentCoverage(intake.data, e.target.value)
                                .currentPremiumCents,
                            );
                          }}
                        >
                          <option value="">Choose a line to prefill</option>
                          {intake.data.lines.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="agency-field">
                      <span>Opportunity name</span>
                      <input
                        required={!!record}
                        maxLength={500}
                        name="title"
                        placeholder={record ? "" : "The line and year, if left blank"}
                        defaultValue={d?.title || previous?.data.title || ""}
                      />
                    </label>
                    <label className="agency-field">
                      <span>Stage</span>
                      <select
                        name="stage"
                        disabled={!!binding}
                        defaultValue={d?.stage || "received"}
                      >
                        {d?.closedAt ? (
                          <option value={d.stage}>
                            {stageLabels[d.stage]}
                          </option>
                        ) : (
                          AMS_OPEN_OPPORTUNITY_STAGES.map((s) => (
                            <option key={s} value={s}>
                              {stageLabels[s]}
                            </option>
                          ))
                        )}
                      </select>
                    </label>
                    <label className="agency-field" key={`line-${lineId}`}>
                      <span>Line of business</span>
                      <input
                        required
                        name="line"
                        readOnly={!!binding || !!renewal}
                        maxLength={500}
                        list="op-line-names"
                        defaultValue={
                          d?.line || previous?.data.line || prefill.line
                        }
                      />
                      <LineNames id="op-line-names" />
                    </label>
                    <label className="agency-field" key={`year-${lineId}`}>
                      <span>Target year</span>
                      <input
                        required
                        name="targetYear"
                        readOnly={!!binding || !!renewal}
                        min={1900}
                        max={9999}
                        type="number"
                        defaultValue={d?.targetYear || year}
                      />
                    </label>
                    <label className="agency-field" key={`producer-${account}`}>
                      <span>Producer</span>
                      <select
                        required
                        name="producerId"
                        defaultValue={producer}
                      >
                        {!producers.some((m) => m.id === producer) && (
                          <option value={producer} disabled>
                            Former producer
                          </option>
                        )}
                        {producers.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="agency-field" key={`source-${account}`}>
                      <span>Source</span>
                      <input
                        maxLength={500}
                        name="source"
                        defaultValue={
                          d?.source ??
                          (intake?.data.formName ||
                            previous?.data.source ||
                            selected?.data.source ||
                            "")
                        }
                      />
                    </label>
                  </div>
                  <h3>Coverage &amp; intake</h3>
                  <div className="op-grid" key={lineId}>
                    <label className="agency-field">
                      <span>Current carrier</span>
                      <input
                        name="currentCarrier"
                        readOnly={!!renewal}
                        maxLength={500}
                        list="op-market-names"
                        autoComplete="off"
                        defaultValue={
                          d?.currentCarrier || prefill.currentCarrier
                        }
                      />
                    </label>
                    <label className="agency-field">
                      <span>Current premium ($)</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        readOnly={!!renewal}
                        defaultValue={premium === null ? "" : premium / 100}
                        onChange={(e) =>
                          setPremium(dollarsToCents(e.target.value))
                        }
                      />
                    </label>
                    <label className="agency-field">
                      <span>Current expiration</span>
                      <input
                        type="date"
                        name="expirationDate"
                        readOnly={!!renewal}
                        defaultValue={
                          d?.expirationDate ||
                          prefill.expirationDate ||
                          (previous?.data.followUp?.mode === "expiration"
                            ? previous.data.followUp.nextExpiration
                            : "")
                        }
                      />
                    </label>
                  </div>
                  <div className="op-grid">
                    <label className="agency-field">
                      <span>Requested coverage</span>
                      <textarea
                        name="requestedCoverage"
                        maxLength={10000}
                        rows={3}
                        defaultValue={
                          d?.requestedCoverage ||
                          previous?.data.requestedCoverage
                        }
                      />
                    </label>
                    <label className="agency-field">
                      <span>Missing information</span>
                      <textarea
                        name="missingInfo"
                        maxLength={10000}
                        rows={3}
                        defaultValue={d?.missingInfo}
                      />
                    </label>
                    <label className="agency-field agency-span">
                      <span>Notes</span>
                      <textarea
                        name="notes"
                        maxLength={10000}
                        rows={2}
                        defaultValue={d?.notes}
                      />
                    </label>
                  </div>
                  {account && (
                    <div className="op-documents">
                      <h4>Account documents</h4>
                      {!history.ready ? (
                        <HistoryStatus history={history} />
                      ) : documents.length ? (
                        documents.map((r) => (
                          <label key={r.id}>
                            <input
                              type="checkbox"
                              name="documentIds"
                              value={r.id}
                              defaultChecked={linked.includes(r.id)}
                            />
                            {r.data.name} · {dateLabel(r.createdAt)}
                          </label>
                        ))
                      ) : (
                        <p className="op-hint">
                          Add supporting files in the account’s Files tab.
                        </p>
                      )}
                    </div>
                  )}
                </fieldset>
                <MarketSubmissions
                  chosen={binding?.marketId}
                  showActivity={props.showActivity}
                  dirty={dirty}
                  locked={locked}
                  markets={markets}
                  original={d?.markets || []}
                  currentPremium={premium}
                  today={day}
                  readOnly={readOnly}
                  directory={directory}
                  directoryNames={directoryNames}
                  update={(value) => {
                    setDirty(true);
                    setMarkets(value);
                  }}
                />
                {record && (
                  <RecordRevisions
                    record={record}
                    book={book}
                    session={session}
                  />
                )}
              </>
            )}
          </DialogBody>
          {(problem || mutation.error) && (
            <p className="op-error" role="alert">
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
                {mode === "details" && record && !readOnly && !dirty && !binding && (
                  <button
                    type="button"
                    className="agency-button"
                    disabled={locked}
                    onClick={() => setMode("outcome")}
                  >
                    {renewal ? "Record loss" : "Record outcome"}
                  </button>
                )}
                {mode === "details" &&
                  writable &&
                  record &&
                  d?.stage === "lost" &&
                  d.followUp?.mode !== "do_not_contact" && (
                    <>
                      {taskEditable && (
                        <button
                          type="button"
                          className="agency-button"
                          onClick={() => setMode("outcome")}
                        >
                          Change follow-up
                        </button>
                      )}
                      <button
                        type="button"
                        className="agency-button primary"
                        onClick={() => nextAttempt(record)}
                      >
                        Start next attempt
                      </button>
                    </>
                  )}
                <button
                  type="button"
                  className="agency-button quiet"
                  disabled={locked}
                  onClick={dismiss}
                >
                  {mode !== "details"
                    ? "Back"
                    : readOnly
                      ? "Done"
                      : "Cancel"}
                </button>
                {(outcome || !readOnly) && (
                  <button
                    type="submit"
                    className="agency-button primary"
                    disabled={locked}
                  >
                    {mutation.busy
                      ? "Saving…"
                      : selling
                        ? "Save sale"
                        : outcome
                          ? task
                          ? "Save follow-up"
                          : "Save outcome"
                        : record
                          ? "Save changes"
                          : "Create opportunity"}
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
