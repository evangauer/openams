"use client";

import { useEffect, useRef, useState } from "react";
import { Download, FolderPlus, Check } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from "@/components/ui/dialog";
import { workspaceRecord } from "./agency-profile";
import {
  AgencyRequestError,
  request,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import type { Policy } from "./renewal-model";
import {
  letterFields,
  letterFilename,
  letterProblem,
  letterView,
  type BrokerLetter,
  type LetterFields,
} from "./broker-letter-model";
import "./broker-letter.css";

function Paper({ letter }: { letter: BrokerLetter }) {
  return (
    <article className="bor-paper" aria-label="Letter preview">
      <div className="bor-letterhead">
        <span>Broker appointment</span>
        {letter.issued}
      </div>
      <h3>Broker of record letter</h3>
      <dl>
        {letter.rows.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value || "—"}</dd>
          </div>
        ))}
      </dl>
      <p>{letter.request}</p>
      <div className="bor-sign">
        <span>Authorized signature</span>
        <span>Date signed</span>
      </div>
      <div className="bor-name">{letter.signer}</div>
      <small>Printed name and title</small>
    </article>
  );
}

type Copy = { file: File; commandId: string };

export function BrokerLetterDialog({
  account,
  policy,
  session,
  book,
  saved,
  close,
}: {
  account: AmsRecord<"accounts">;
  policy: Policy;
  session: AgencySession;
  book: Book;
  saved: (records: AmsRecord[]) => void;
  close: () => void;
}) {
  const [fields, setFields] = useState(() =>
    letterFields(
      book,
      policy,
      workspaceRecord(book)?.data.name || session.workspaceName,
      today(session.timeZone),
    ),
  );
  const [source] = useState({
    account: account.version,
    policy: policy.version,
  });
  const stale =
    source.account !== account.version || source.policy !== policy.version;
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState<"file" | "download" | null>(null);
  const [filed, setFiled] = useState(false);
  const [retry, setRetry] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const copy = useRef<Copy | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const letter = letterView(policy, fields);
  const canFile = session.writableKinds.includes("documents");

  function changeView(showPreview: boolean) {
    setReview(showPreview);
    if (work.current) {
      work.current.scrollTop = 0;
      work.current.focus({ preventScroll: true });
    }
  }

  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy]);

  function dismiss() {
    if (busy) return;
    if (
      retry &&
      !window.confirm(
        "Filing is unconfirmed. Check account Files before saving another copy. Close anyway?",
      )
    )
      return;
    if (!retry && dirty && !window.confirm("Discard unsaved letter changes?"))
      return;
    close();
  }

  function field(key: keyof LetterFields) {
    return {
      value: fields[key],
      onChange: (
        event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => {
        setFields({ ...fields, [key]: event.target.value });
        setError("");
        setDirty(true);
        setFiled(false);
        copy.current = null;
      },
    };
  }

  async function exportLetter(action: "file" | "download") {
    if (busy || stale || (action === "file" && (!canFile || filed))) return;
    const problem = letterProblem(fields);
    if (problem) {
      setReview(false);
      setError(problem);
      return;
    }
    setBusy(action);
    setError("");
    try {
      if (!copy.current) {
        const { brokerPdf } = await import("./broker-letter-pdf");
        const blob = await brokerPdf(letter);
        copy.current = {
          file: new File([blob], letterFilename(policy, fields.issued), {
            type: blob.type,
          }),
          commandId: crypto.randomUUID(),
        };
      }
      if (!form.current) return;
      const { file, commandId } = copy.current;
      if (action === "download") {
        const link = document.createElement("a");
        const url = URL.createObjectURL(file);
        link.href = url;
        link.download = file.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      } else {
        const query = new URLSearchParams({
          commandId,
          policyId: policy.id,
          category: "correspondence",
          description: "Unsigned broker of record letter",
        });
        const result = await request<{ records: AmsRecord[] }>(
          "accounts/" + account.id + "/documents?" + query,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/octet-stream",
              "x-file-name": encodeURIComponent(file.name),
            },
            body: file,
          },
        );
        if (!result.records.some((r) => r.kind === "documents"))
          throw new Error("Filing could not be confirmed.");
        saved(result.records);
        setFiled(true);
        setRetry(false);
      }
      setDirty(false);
    } catch (failure) {
      // A lost upload response can follow a successful save. Freeze this exact
      // PDF and command ID for the retry, including the PDF's internal date.
      const uncertain =
        action === "file" &&
        copy.current &&
        (!(failure instanceof AgencyRequestError) ||
          failure.status >= 500 ||
          failure.status === 408);
      setRetry(Boolean(uncertain));
      setError(
        uncertain
          ? "Filing is unconfirmed. Retry the same copy or check account Files."
          : failure instanceof Error
            ? failure.message
            : "Could not prepare the letter.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
    >
      <DialogContent
        data-brand="openams"
        className="agency-dialog bor-dialog"
        guard={false}
        onPointerDownOutside={(event) => {
          if (dirty || busy || retry) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>Prepare BOR letter</DialogTitle>
          <DialogDescription>
            {policy.data.line} · {policy.data.number} · {policy.data.carrier}
            {policy.data.status === "draft" ? " · Draft policy" : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          ref={form}
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (window.matchMedia("(max-width: 760px)").matches && !review) {
              const issue = letterProblem(fields);
              setError(issue);
              if (!issue) changeView(true);
              return;
            }
            void exportLetter("download");
          }}
          className={review ? "bor-review" : undefined}
        >
          <div className="bor-work" ref={work} tabIndex={-1}>
            <fieldset disabled={!!busy || retry || stale}>
              <label>
                Named insured
                <input required maxLength={500} {...field("insured")} />
              </label>
              <label>
                New broker of record
                <input required maxLength={500} {...field("agency")} />
              </label>
              <div className="bor-dates">
                <label>
                  Letter date
                  <input type="date" required {...field("issued")} />
                </label>
                <label>
                  Requested effective date
                  <input type="date" required {...field("effective")} />
                </label>
              </div>
              <label>
                Letter text
                <textarea
                  rows={5}
                  maxLength={800}
                  required
                  {...field("request")}
                />
              </label>
              <label>
                Printed name and title <small>(optional)</small>
                <input
                  maxLength={160}
                  placeholder="Leave blank for the signer"
                  {...field("signer")}
                />
              </label>
              <p>
                Check the carrier’s instructions before use. This creates an
                unsigned PDF. Delivery and signatures happen separately.
              </p>
            </fieldset>
            <div className="bor-preview">
              <Paper letter={letter} />
            </div>
          </div>
          <DialogFooter>
            {stale || error ? (
              <p role="alert">
                {stale
                  ? "The account or policy changed. Reopen the letter to check the latest details."
                  : error}
              </p>
            ) : (
              <p role="status">
                {filed
                  ? "Unsigned PDF saved to account Files."
                  : "Letter status stays unchanged."}
              </p>
            )}
            <button
              type="submit"
              className="agency-button primary bor-mobile-review"
              disabled={!!busy || stale}
            >
              Review letter
            </button>
            <button
              type="button"
              className="agency-button bor-mobile-edit"
              disabled={!!busy}
              onClick={() => changeView(false)}
            >
              Edit
            </button>
            {canFile && (
              <button
                type="button"
                className="agency-button bor-export"
                onClick={() => {
                  if (form.current?.reportValidity()) void exportLetter("file");
                }}
                disabled={!!busy || filed || stale}
              >
                {filed ? <Check size={15} /> : <FolderPlus size={15} />}
                {busy === "file"
                  ? "Saving…"
                  : filed
                    ? "Saved"
                    : retry
                      ? "Retry filing"
                      : "Save to Files"}
              </button>
            )}
            <button
              type="submit"
              className="agency-button primary bor-export"
              disabled={!!busy || stale}
            >
              <Download size={15} />{" "}
              {busy === "download" ? "Preparing…" : "Download PDF"}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
