"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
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
  findAccount,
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
  outsideTerm,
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

async function stillCurrent(records: AmsRecord[], signal?: AbortSignal) {
  const current = await Promise.all(
    records.map(async ({ kind, id, version }) => {
      const { record } = await request<{ record: AmsRecord }>(
        `records/${kind}/${id}`,
        { signal },
      );
      return record.version === version;
    }),
  );
  return current.every(Boolean);
}

export function BrokerLetterDialog({
  account,
  policy,
  session,
  book,
  saved,
  close,
  returnFocus,
}: {
  returnFocus: RefObject<HTMLButtonElement | null>;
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
  const insured = findAccount(book, policy.data.accountId);
  const [source] = useState(() => ({
    account,
    policy,
    insured,
    records: [
      account,
      policy,
      ...(insured && insured.id !== account.id ? [insured] : []),
    ],
  }));
  const [check, setCheck] = useState<"checking" | "ready" | "failed" | "stale">(
    "checking",
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    stillCurrent(source.records, signal).then(
      (current) => {
        if (!signal.aborted) setCheck(current ? "ready" : "stale");
      },
      () => {
        if (!signal.aborted) setCheck("failed");
      },
    );
    return () => controller.abort();
  }, [source, attempt]);
  const stale =
    check === "stale" ||
    !source.insured ||
    source.account.version !== account.version ||
    source.policy.version !== policy.version ||
    source.insured.version !== insured?.version;
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState<"file" | "download" | null>(null);
  const [filed, setFiled] = useState(false);
  const [retry, setRetry] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const copy = useRef<Copy | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const letter = letterView(source.policy, fields);
  const outside = outsideTerm(source.policy, fields.effective);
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
    if (
      busy ||
      !source.insured ||
      check !== "ready" ||
      (stale && !retry) ||
      (action === "file" && (!canFile || filed))
    )
      return;
    const problem = letterProblem(fields);
    if (problem) {
      setReview(false);
      setError(problem);
      return;
    }
    setBusy(action);
    setError("");
    let filing = false;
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
      // An uncertain save must replay its original request. The server checks
      // the receipt before comparing versions and will never file a stale copy.
      if (!retry && !(await stillCurrent(source.records))) {
        setCheck("stale");
        return;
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
          policyId: source.policy.id,
          policyVersion: source.policy.version,
          accountVersion: source.account.version,
          insuredVersion: source.insured.version,
          category: "correspondence",
          description: "Unsigned broker of record letter",
        });
        filing = true;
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
      if (
        failure instanceof AgencyRequestError &&
        failure.code === "letter_source_changed"
      ) {
        setCheck("stale");
      }
      const uncertain =
        filing &&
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
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current?.focus();
        }}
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
            {stale && !retry ? (
              <p role="alert">
                The account or policy changed. Refresh the sheet and review the
                letter again.
              </p>
            ) : check === "failed" ? (
              <p role="alert">
                Could not verify the current details.{" "}
                <button
                  type="button"
                  className="rd-link"
                  onClick={() => {
                    setCheck("checking");
                    setAttempt((n) => n + 1);
                  }}
                >
                  Check again
                </button>
              </p>
            ) : error ? (
              <p role="alert">{error}</p>
            ) : check === "checking" ? (
              <p role="status">Checking current details…</p>
            ) : outside && !filed ? (
              <p role="alert">
                The requested date is outside this policy term. Check the date
                before exporting.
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
              disabled={!!busy || stale || check !== "ready"}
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
                disabled={
                  !!busy || filed || (stale && !retry) || check !== "ready"
                }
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
              type="button"
              className="agency-button primary bor-export"
              onClick={() => {
                if (form.current?.reportValidity())
                  void exportLetter("download");
              }}
              disabled={!!busy || stale || retry || check !== "ready"}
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
