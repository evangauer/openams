"use client";

import { useMemo, useRef, useState } from "react";
import { CheckCircle2, Download } from "lucide-react";
import {
  outstandingRequirements,
  type AmsCommandResult,
  type AmsSubmissionReviewResult,
  type AmsSubmissionReview,
  type ApplicationDraft,
} from "@openams/contracts";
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
import { canonicalAccountId } from "./account-identity-model";
import { accountItems } from "./contents-model";
import { findAccount, request, today, type AmsRecord } from "./model";
import type { Opportunity } from "./opportunity-model";
import type { OpportunityProps } from "./opportunities";
import {
  SubmissionApplication,
  applicationDraft,
  preparedApplication,
} from "./submission-application";
import {
  PacketSelection,
  ComparisonSelection,
  SubmissionReview,
  comparisonReady,
  packetBlockers,
  startingComparison,
  type ApplicationChoice,
  type ComparisonChoice,
} from "./submission-review";

import { ApplicationLibrary } from "./application-library";
import {
  ApplicationEditor,
  ApplicationPreview,
  formEditor,
} from "./application-editor";

const steps = {
  application: "Application",
  forms: "ACORD forms",
  packet: "Market packet",
  comparison: "Client comparison",
};
type Step = keyof typeof steps;
type Review = AmsSubmissionReviewResult & {
  commandId: string;
  expectedVersion: string;
  selection: AmsSubmissionReview["selection"];
};
type Props = OpportunityProps & {
  initialComparison?: boolean;
  record: Opportunity;
  /** Shows the opportunity itself. */
  back: () => void;
  close: () => void;
};

export function SubmissionPreparation({
  record,
  initialComparison,
  session,
  book,
  saved,
  back,
  close,
}: Props) {
  const [step, setStep] = useState<Step>(
    initialComparison ? "comparison" : "application",
  );
  const [draft, setDraft] = useState(() => applicationDraft(record));
  const [dirty, setDirty] = useState(false);
  const [packet, setPacket] = useState<ApplicationChoice>({
    type: "application",
    marketId: null,
    documentIds: [],
  });
  const starting = useMemo(
    () => startingComparison(book, record),
    [book, record],
  );
  const [changed, setComparison] = useState<ComparisonChoice>();
  const comparison = changed ?? starting;
  const [managing, setManaging] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [changes, setChanges] = useState<ApplicationDraft["overrides"]>();
  const [downloaded, setDownloaded] = useState(false);
  const isForm = step === "forms";
  const editor = formEditor(
    book,
    record,
    session.workspaceName,
    templateId,
    changes,
  );
  const [reviewed, setReview] = useState<Review>();
  // A refreshed book can invalidate even a preview that arrived after the change.
  const review =
    reviewed?.selection.type === "comparison" &&
    reviewed.selection.stay &&
    reviewed.selection.stay.sourceVersion !== starting.stay?.sourceVersion
      ? undefined
      : reviewed;
  const [approved, setApproved] = useState(false);
  const [output, setOutput] = useState<AmsRecord<"documents">>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [notice, setNotice] = useState("");
  const mutation = useAccountCommand((records) => {
    const updated = records.find(
      (item) => item.kind === "opportunities",
    ) as Opportunity;
    setDraft(applicationDraft(updated));
    setDirty(false);
    setPacket({ type: "application", marketId: null, documentIds: [] });
    setChanges(undefined);
    setNotice(
      isForm
        ? "Form draft saved. Review the PDF when the answers are complete."
        : "Application saved. Choose a market to review the packet.",
    );
    saved(records);
  });
  const busy = pending || mutation.busy;
  const locked = busy || mutation.uncertain;
  const open = outstandingRequirements(draft.preparation);
  const account = findAccount(
    book,
    canonicalAccountId(book, record.data.accountId),
  );
  const path = `opportunities/${record.id}`;
  const isPacket = step === "packet";
  const canReview = isForm
    ? !!editor.selection && !editor.missing.length && editor.filled > 0
    : isPacket
      ? !packetBlockers(book, record, packet.marketId).length
      : comparisonReady(book, record, comparison);
  const changeStep = (next: Step) => {
    setStep(next);
    setDownloaded(false);
    setReview(undefined);
    setOutput(undefined);
    setApproved(false);
    setError("");
    setNotice("");
  };
  const { leave, question } = useUnsaved(
    "Leave submission preparation? Unsaved changes and selections will be discarded.",
    Boolean(dirty || review || changed) && !output,
    locked,
    { keep: "Keep editing", discard: "Leave" },
  );
  async function submit() {
    if (locked || inFlight.current || output) return;
    setError("");
    setNotice("");
    if (step === "application" || (isForm && dirty)) {
      if (!dirty) return;
      const prepared = isForm
        ? { data: { applicationDrafts: editor.updated } }
        : preparedApplication(
            draft,
            accountItems(book, record.data.accountId),
          );
      if ("problem" in prepared) {
        setError(prepared.problem);
        return;
      }
      await mutation.run(() => ({
        ...prepared,
        id: crypto.randomUUID(),
        action: "update",
        kind: "opportunities",
        recordId: record.id,
        expectedVersion: record.version,
        reason: isForm
          ? "Saved application form answers."
          : "Updated application and submission requirements.",
      }));
      return;
    }
    if (!canReview || dirty) return;
    inFlight.current = true;
    setPending(true);
    try {
      if (!review) {
        const input = {
          expectedVersion: record.version,
          selection: isForm
            ? editor.selection!
            : isPacket
              ? packet
              : comparison,
        };
        const result = await request<AmsSubmissionReviewResult>(
          `${path}/review`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          },
        );
        setDownloaded(false);
        setReview({ ...result, ...input, commandId: crypto.randomUUID() });
        setApproved(false);
      } else if (approved && (!isForm || downloaded)) {
        const { selection, expectedVersion, reviewHash, commandId } = review;
        // Retrying this screen reuses the entire reviewed command, even after a lost response.
        const result = await request<AmsCommandResult>(`${path}/prepare`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            selection,
            expectedVersion,
            reviewHash,
            commandId,
            reviewed: true,
          }),
        });
        saved(result.records);
        setOutput(result.records[0] as AmsRecord<"documents">);
        setPacket({ type: "application", marketId: null, documentIds: [] });
        setComparison(undefined);
        setReview(undefined);
        setApproved(false);
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not prepare this document.",
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  if (managing)
    return (
      <ApplicationLibrary
        templates={editor.templates}
        saved={(records) => {
          setPacket({ type: "application", marketId: null, documentIds: [] });
          saved(records);
        }}
        close={(id) => {
          setTemplateId(id || templateId);
          setChanges(undefined);
          setManaging(false);
          setNotice(
            id ? "Edition approved. Review the suggested answers." : "",
          );
        }}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) leave(close);
      }}
    >
      <DialogContent
        className="agency-dialog op-editor sp-dialog"
        showClose={!locked}
        guard={false}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            {output
              ? "Document prepared"
              : review
                ? "Review before filing"
                : "Prepare submission"}
          </DialogTitle>
          <DialogDescription>
            {account?.data.name} · {record.data.line} · {record.data.targetYear}{" "}
            · Revision {record.revision}
          </DialogDescription>
        </DialogHeader>
        {!review && !output && (
          <nav aria-label="Preparation steps" className="sp-nav">
            {(Object.keys(steps) as Step[]).map((key) => (
              <button
                type="button"
                disabled={locked || (dirty && key !== step)}
                aria-current={step === key ? "step" : undefined}
                key={key}
                onClick={() => changeStep(key)}
              >
                {steps[key]}
              </button>
            ))}
          </nav>
        )}
        <form
          key={output ? "filed" : review ? "review" : step}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogBody>
            {output ? (
              <div className="sp-result" role="status">
                <CheckCircle2 size={32} />
                <strong>{output.data.name}</strong>
                <p>
                  Saved in the account’s Files tab. Nothing was sent. The
                  opportunity and market stages are unchanged.
                </p>
                <a
                  className="agency-button primary"
                  download
                  href={`/api/agency/documents/${output.id}/content`}
                >
                  <Download size={16} />
                  Download{" "}
                  {output.data.mediaType === "application/zip" ? "ZIP" : "PDF"}
                </a>
              </div>
            ) : review ? (
              <>
                {isForm ? (
                  <ApplicationPreview
                    review={review}
                    opened={() => setDownloaded(true)}
                  />
                ) : (
                  <SubmissionReview
                    view={review.preview}
                    documentIds={
                      review.selection.type === "application"
                        ? review.selection.documentIds
                        : []
                    }
                  />
                )}
                <label className="sp-check sp-approval">
                  <input
                    type="checkbox"
                    checked={approved}
                    onChange={(e) => setApproved(e.target.checked)}
                    disabled={busy || (isForm && !downloaded)}
                  />
                  <span>
                    I reviewed the{" "}
                    {isForm
                      ? "filled PDF against the original form"
                      : isPacket
                        ? "application and any selected originals for this market"
                        : "prices and wording for the client"}
                    .
                  </span>
                </label>
              </>
            ) : (
              <fieldset disabled={locked}>
                {step === "application" ? (
                  <SubmissionApplication
                    record={record}
                    book={book}
                    draft={draft}
                    today={today(session.timeZone)}
                    update={(next) => {
                      setDirty(true);
                      setNotice("");
                      setDraft(next);
                    }}
                  />
                ) : isForm ? (
                  <ApplicationEditor
                    editor={editor}
                    dirty={dirty}
                    manage={
                      session.writableKinds.includes("applicationtemplates")
                        ? () => setManaging(true)
                        : undefined
                    }
                    choose={(id) => {
                      setTemplateId(id);
                      setChanges(undefined);
                      setNotice("");
                      setError("");
                    }}
                    change={(next) => {
                      setTemplateId(editor.selected!.id);
                      setChanges(next);
                      setDirty(true);
                      setNotice("");
                      setError("");
                    }}
                  />
                ) : isPacket ? (
                  <PacketSelection
                    record={record}
                    book={book}
                    selection={packet}
                    day={today(session.timeZone)}
                    update={setPacket}
                    edit={() => changeStep("application")}
                  />
                ) : (
                  <ComparisonSelection
                    record={record}
                    book={book}
                    selection={comparison}
                    update={setComparison}
                  />
                )}
              </fieldset>
            )}
          </DialogBody>
          {(error || mutation.error) && (
            <p role="alert" className="op-error">
              {error || mutation.error}
            </p>
          )}
          {notice && (
            <p role="status" className="sp-status">
              {notice}
            </p>
          )}
          <DialogFooter>
            {mutation.uncertain ? (
              <button
                type="button"
                className="agency-button"
                onClick={() => void mutation.retry()}
                disabled={busy}
              >
                Retry same save
              </button>
            ) : (
              <>
                {!output && (
                  <small>
                    {review
                      ? "Saves a copy only. Nothing will be sent."
                      : step === "application"
                        ? dirty
                          ? "Save to continue"
                          : `${open.length} open requirements`
                        : isForm
                          ? dirty
                            ? "Save changes to continue"
                            : editor.selection
                              ? `${editor.missing.length} to review`
                              : "Choose an edition"
                          : isPacket
                            ? `${packet.documentIds.length} files selected`
                            : comparison.options.length && !canReview
                              ? "Say what each price covers"
                              : `${comparison.options.length + (comparison.stay ? 1 : 0)} selected`}
                  </small>
                )}
                <button
                  type="button"
                  className="agency-button quiet"
                  disabled={busy}
                  onClick={() =>
                    review ? changeStep(step) : leave(output ? close : back)
                  }
                >
                  {review
                    ? isForm
                      ? "Edit answers"
                      : "Edit selection"
                    : output
                      ? "Done"
                      : "Back to opportunity"}
                </button>
                {output ? (
                  <button
                    type="button"
                    className="agency-button"
                    onClick={() => changeStep("packet")}
                  >
                    {isForm ? "Build market packet" : "Prepare another"}
                  </button>
                ) : step === "application" && !dirty ? (
                  <button
                    className="agency-button primary"
                    type="button"
                    onClick={() => changeStep("packet")}
                  >
                    Choose market
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={
                      busy ||
                      (review
                        ? !approved
                        : isForm && dirty
                          ? editor.rows.some((r) => r.custom && !!r.problem)
                          : step !== "application" && !canReview)
                    }
                    className="agency-button primary"
                  >
                    {busy
                      ? "Working…"
                      : review
                        ? "Save to account"
                        : step === "application"
                          ? "Save preparation"
                          : isForm
                            ? dirty
                              ? "Save form draft"
                              : "Review PDF"
                            : isPacket
                              ? "Review packet"
                              : "Review comparison"}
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
