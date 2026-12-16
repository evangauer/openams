"use client";

import { useRef, useState } from "react";
import { CheckCircle2, Download } from "lucide-react";
import {
  outstandingRequirements,
  type AmsCommandResult,
  type AmsSubmissionReviewResult,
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
import { useAccountCommand } from "./account-command";
import { canonicalAccountId } from "./account-identity-model";
import { findAccount, request, today, type AmsRecord } from "./model";
import type { Opportunity } from "./opportunity-model";
import type { OpportunityProps } from "./opportunities";
import {
  SubmissionApplication,
  applicationDraft,
} from "./submission-application";
import {
  PacketSelection,
  ComparisonSelection,
  SubmissionReview,
  packetBlockers,
  type ApplicationChoice,
  type ComparisonChoice,
} from "./submission-review";

const steps = {
  application: "Application",
  packet: "Market packet",
  comparison: "Client comparison",
};
type Step = keyof typeof steps;
type Review = AmsSubmissionReviewResult & {
  commandId: string;
  expectedVersion: string;
  selection: ApplicationChoice | ComparisonChoice;
};
type Props = OpportunityProps & { record: Opportunity; back: () => void };

export function SubmissionPreparation({
  record,
  session,
  book,
  saved,
  back,
}: Props) {
  const [step, setStep] = useState<Step>("application");
  const [draft, setDraft] = useState(() => applicationDraft(record));
  const [dirty, setDirty] = useState(false);
  const [packet, setPacket] = useState<ApplicationChoice>({
    type: "application",
    marketId: null,
    documentIds: [],
  });
  const [comparison, setComparison] = useState<ComparisonChoice>({
    type: "comparison",
    includeCurrentPremium: false,
    options: [],
  });
  const [review, setReview] = useState<Review>();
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
    setNotice("Application saved. Choose a market to review the packet.");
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
  const canReview = isPacket
    ? !packetBlockers(record, packet.marketId).length
    : comparison.options.length > 0 &&
      comparison.options.every((o) => o.terms.trim());
  const changeStep = (next: Step) => {
    setStep(next);
    setReview(undefined);
    setOutput(undefined);
    setApproved(false);
    setError("");
    setNotice("");
  };
  function leave() {
    if (locked) return;
    if (
      (dirty || review || comparison.options.length > 0) &&
      !output &&
      !window.confirm(
        "Leave submission preparation? Unsaved changes and selections will be discarded.",
      )
    )
      return;
    back();
  }
  async function submit() {
    if (locked || inFlight.current || output) return;
    setError("");
    setNotice("");
    if (step === "application") {
      if (!dirty) return;
      await mutation.run(() => ({
        id: crypto.randomUUID(),
        action: "update",
        kind: "opportunities",
        recordId: record.id,
        expectedVersion: record.version,
        data: draft,
        reason: "Updated application and submission requirements.",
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
          selection: isPacket ? packet : comparison,
        };
        const result = await request<AmsSubmissionReviewResult>(
          `${path}/review`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          },
        );
        setReview({ ...result, ...input, commandId: crypto.randomUUID() });
        setApproved(false);
      } else if (approved) {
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
        setComparison({
          type: "comparison",
          includeCurrentPremium: false,
          options: [],
        });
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

  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) leave();
      }}
    >
      <DialogContent
        className="agency-dialog op-editor sp-dialog"
        showClose={!locked}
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
                disabled={locked || (dirty && key !== "application")}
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
                <SubmissionReview
                  view={review.preview}
                  documentIds={
                    review.selection.type === "application"
                      ? review.selection.documentIds
                      : []
                  }
                />
                <label className="sp-check sp-approval">
                  <input
                    type="checkbox"
                    checked={approved}
                    onChange={(e) => setApproved(e.target.checked)}
                    disabled={busy}
                  />
                  <span>
                    I reviewed the{" "}
                    {isPacket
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
                ) : isPacket ? (
                  <PacketSelection
                    record={record}
                    book={book}
                    selection={packet}
                    update={setPacket}
                    edit={() => changeStep("application")}
                  />
                ) : (
                  <ComparisonSelection
                    record={record}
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
                        : isPacket
                          ? `${packet.documentIds.length} files selected`
                          : `${comparison.options.length} selected`}
                  </small>
                )}
                <button
                  type="button"
                  className="agency-button quiet"
                  disabled={busy}
                  onClick={review ? () => changeStep(step) : leave}
                >
                  {review
                    ? "Edit selection"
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
                    Prepare another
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
                          : isPacket
                            ? "Review packet"
                            : "Review comparison"}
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
