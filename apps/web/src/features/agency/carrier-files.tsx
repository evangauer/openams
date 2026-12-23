"use client";

import { useRef, useState } from "react";
import {
  Inbox,
  Download,
  RefreshCw,
  Upload,
  Check,
  FolderSync,
  FileSearch,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogTrigger,
  DialogHeader,
  DialogBody,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { Al3Preview as Preview } from "@openams/contracts/al3-preview";
import type { CarrierDeliveryPage } from "@openams/contracts";
import { DirectDelivery, loadDeliveries } from "./direct-delivery";
import { ConnectorSetup, type FolderGrant } from "./connector-setup";
import { LocalComparison, Comparison } from "./al3-comparison";
import { arrivalSummary, type Arrival } from "./carrier-change-model";
import { request, type AgencySession, type AmsRecord } from "./model";
import { workspaceHeaders } from "./workspace-tenant";

type Original = {
  sha256: string;
  name: string;
  bytes: number;
  receivedAt: string;
  receivedBy: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  source: "manual" | "connector" | "direct" | "reader";
  feed?: string;
  /** For a document: the policies it was filed to. */
  filed?: { policyId: string }[];
  /** For a change file OpenAMS wrote from a reading: its download. */
  origin?: string;
  reading?: Arrival;
};
type Page = {
  connector: FolderGrant | null;
  /** Direct delivery keys that are refusing files. */
  directPaused?: number;
  files: Original[];
  next: string | null;
};
const path = "carrier-files";
const post = {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: "{}",
};
export function saveCarrierFile(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
async function originalBytes(sha256: string) {
  const response = await fetch(
    "/api/agency/" + path + "/" + sha256 + "/content",
    { headers: workspaceHeaders(), cache: "no-store", redirect: "error" },
  );
  if (!response.ok)
    throw new Error("Could not retrieve this original. Refresh and try again.");
  return response.blob();
}
/** Shows a PDF in a new tab, or saves it where the browser opens none. */
export async function openDocument(file: Pick<Original, "name" | "sha256">) {
  const blob = new Blob([await originalBytes(file.sha256)], {
    type: "application/pdf",
  });
  const url = URL.createObjectURL(blob);
  const tab = window.open(url, "_blank");
  if (tab) tab.opener = null;
  else saveCarrierFile(blob, file.name);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export async function downloadOriginal(
  file: Pick<Original, "name" | "sha256">,
) {
  saveCarrierFile(
    await originalBytes(file.sha256),
    "carrier-" +
      file.sha256.slice(0, 16) +
      (/\.changes\.csv$/i.test(file.name)
        ? ".changes.csv"
        : "." + file.name.split(".").at(-1)),
  );
}
export function CarrierFiles({
  session,
  policies,
  changes,
  received,
  reconcile,
  label = "Carrier files",
}: {
  received?: () => void;
  changes?: (path: string) => void;
  reconcile?: (hash: string) => void;
  label?: string;
  session: AgencySession;
  policies?: AmsRecord[];
}) {
  const [local, setLocal] = useState(false);
  const [pending, setPending] = useState<File[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const [page, setPage] = useState<Page>();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview & { hash: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [direct, setDirect] = useState<CarrierDeliveryPage>();
  const [setup, setSetup] = useState(false);
  const who = (id: string) =>
    session.members.find((m) => m.id === id)?.name ?? "Former team member";
  const date = (value: string) =>
    new Date(value).toLocaleString(undefined, {
      timeZone: session.timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    });
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function compare(file: Original) {
    setPreview(undefined);
    if (preview?.hash === file.sha256) return;
    const result = await request<Preview>(
      path + "/" + file.sha256 + "/preview",
    );
    setPreview({ hash: file.sha256, rows: result.rows });
  }
  async function load(more = false) {
    if (!more) setPreview(undefined);
    const before = more && page?.next;
    const data = await request<Page>(
      path + (before ? "?before=" + encodeURIComponent(before) : ""),
    );
    setPage(
      before && page
        ? { ...data, files: [...page.files, ...data.files] }
        : data,
    );
    return data;
  }
  async function pair() {
    const { key } = await request<{ key: string }>(path + "/key", post);
    saveCarrierFile(
      new Blob([JSON.stringify({ server: location.origin, key })], {
        type: "application/json",
      }),
      "openams-connector.json",
    );
    setMessage(
      "Keep the configuration private and outside the export folder. If the download failed, revoke the key and try again.",
    );
    await load();
  }
  async function revoke() {
    await request(path + "/revoke", post);
    setMessage("Key revoked. Previously received files are still available.");
    await load();
  }
  async function receive(file: File) {
    if (!file.size || file.size > 20 * 1024 * 1024)
      throw new Error("Choose a nonempty file up to 20 MB.");
    if (/\.changes\.csv$/i.test(file.name) && file.size > 200_000)
      throw new Error("Choose a change file up to 200 KB.");
    return request<{ sha256: string }>(path, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name),
      },
      body: file,
    });
  }
  async function upload(files: File[]) {
    let last = "";
    const refused: string[] = [];
    for (const [index, file] of files.entries()) {
      if (files.length > 1) setMessage(`Saving ${index + 1} of ${files.length}…`);
      try {
        last = (await receive(file)).sha256;
      } catch (e) {
        if (files.length === 1) throw e;
        refused.push(`${file.name}: ${e instanceof Error ? e.message : "Try again."}`);
      }
    }
    const count = files.length - refused.length;
    setMessage(
      files.length === 1
        ? "Received · " + last.slice(0, 12) + " · Identical files appear once."
        : `${count} of ${files.length} files received. Identical files appear once.`,
    );
    if (count) received?.();
    await load();
    if (refused.length)
      throw new Error(`Not received. ${refused.join(" ")}`);
  }
  async function review(file: Original) {
    const updated = await request<Original>(
      path + "/" + file.sha256 + "/review",
      post,
    );
    setPage(
      (current) =>
        current && {
          ...current,
          files: current.files.map((row) =>
            row.sha256 === updated.sha256 ? updated : row,
          ),
        },
    );
    received?.();
    setMessage("Marked as reviewed. No policy records changed.");
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (busy) return;
        setOpen(value);
        setDirect(undefined);
        setLocal(false);
        setPending([]);
        setPreview(undefined);
        setSetup(false);
        if (value) {
          setPage(undefined);
          void run(() => load());
        }
      }}
    >
      <DialogTrigger asChild>
        <button className="agency-button">
          <Inbox size={16} />
          {label}
        </button>
      </DialogTrigger>
      <DialogContent className="agency-dialog" guard={false}>
        <DialogHeader>
          <DialogTitle>
            {direct
              ? "Direct delivery"
              : setup
                ? "Folder connector"
                : "Carrier files"}
          </DialogTitle>
          <DialogDescription>
            {direct ? (
              <>Sender access and receipts for {session.workspaceName}.</>
            ) : setup ? (
              <>
                Test delivery to {session.workspaceName}. Keep your existing
                receiver and mailbox routing unchanged.
              </>
            ) : local ? (
              "Compare AL3 on this device. OpenAMS does not upload your files or save this comparison."
            ) : (
              <>
                Review exports for {session.workspaceName}. Compare on this
                device first or upload a copy to keep in the inbox.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="carrier-inbox">
          {direct ? (
            <DirectDelivery
              initial={direct}
              busy={busy}
              error={error}
              message={message}
              run={run}
              notify={setMessage}
              save={saveCarrierFile}
              original={downloadOriginal}
              date={date}
              who={who}
              back={() => {
                setDirect(undefined);
                void run(() => load());
              }}
              reconcile={
                reconcile &&
                ((hash) => {
                  setOpen(false);
                  setDirect(undefined);
                  reconcile(hash);
                })
              }
              changes={
                changes &&
                ((hash) => {
                  setOpen(false);
                  setDirect(undefined);
                  changes("documents/changes/" + hash);
                })
              }
            />
          ) : setup && page ? (
            <ConnectorSetup
              key={page.connector?.pairing ?? "unpaired"}
              grant={page.connector}
              busy={busy}
              who={who}
              date={date}
              error={error}
              message={message}
              pair={() => void run(pair)}
              revoke={() => void run(revoke)}
              refresh={() =>
                void run(async () => {
                  const result = await load();
                  if (!result.connector?.testReceipt)
                    setMessage(
                      "No matching folder receipt yet. Check the command result and workspace.",
                    );
                })
              }
              back={() => {
                setError("");
                setMessage("");
                setSetup(false);
              }}
            />
          ) : local ? (
            <LocalComparison
              save={saveCarrierFile}
              policies={policies}
              back={() => setLocal(false)}
            />
          ) : pending.length ? (
            <section className="carrier-preview" aria-label="Confirm upload">
              <strong>
                {pending.length === 1
                  ? `Save an original in ${session.workspaceName}?`
                  : `Save ${pending.length} originals in ${session.workspaceName}?`}
              </strong>
              {pending.slice(0, 5).map((file, index) => (
                <p key={index}>
                  <bdi>{file.name}</bdi> · {file.size.toLocaleString()} bytes
                </p>
              ))}
              {pending.length > 5 && <p>And {pending.length - 5} more.</p>}
              <p>
                The agency will keep{" "}
                {pending.length === 1
                  ? "this file and its name"
                  : "these files and their names"}
                . There is no automatic expiry or delete button. Only save files
                approved for this agency.
              </p>
              <div className="carrier-row">
                <button
                  className="agency-button"
                  onClick={() => setPending([])}
                >
                  Cancel
                </button>
                <button
                  className="agency-button primary"
                  onClick={() => {
                    setPending([]);
                    void run(() => upload(pending));
                  }}
                >
                  Save to inbox
                </button>
              </div>
            </section>
          ) : (
            <>
              {page && (page.connector?.paused || !!page.directPaused) && (
                <section className="carrier-paused" role="alert">
                  <strong>Some files are being refused.</strong>
                  <p>
                    {page.connector?.paused === "issuer" &&
                      `The folder connector key is paused because ${who(page.connector.issuedBy)}, who issued it, is no longer an active manager. Open Folder connector to pair again. `}
                    {page.connector?.paused === "expired" &&
                      "The folder connector key expired. Open Folder connector to pair again. "}
                    {!!page.directPaused &&
                      `${page.directPaused} direct delivery ${page.directPaused === 1 ? "key is" : "keys are"} paused. Open Direct delivery to replace ${page.directPaused === 1 ? "it" : "them"}.`}
                  </p>
                </section>
              )}
              <div className="carrier-row">
                <button
                  disabled={busy}
                  className="agency-button quiet"
                  onClick={() => void run(() => load())}
                >
                  <RefreshCw size={14} />
                  Refresh
                </button>
                <button
                  disabled={busy}
                  className="agency-button primary"
                  onClick={() => {
                    setPreview(undefined);
                    setSetup(false);
                    setError("");
                    setMessage("");
                    setLocal(true);
                  }}
                >
                  <FileSearch size={14} /> Compare locally
                </button>
                <button
                  disabled={busy}
                  className="agency-button"
                  onClick={() => input.current?.click()}
                >
                  <Upload size={14} />
                  Upload files
                </button>
                <button
                  className="agency-button"
                  disabled={busy || !page}
                  onClick={() => {
                    setError("");
                    setMessage("");
                    setPreview(undefined);
                    setSetup(true);
                  }}
                >
                  <FolderSync size={15} />
                  Folder connector
                </button>
                <button
                  className="agency-button"
                  disabled={busy || !page}
                  onClick={() =>
                    void run(async () => setDirect(await loadDeliveries()))
                  }
                >
                  <Inbox size={15} /> Direct delivery
                </button>
                <input
                  ref={input}
                  type="file"
                  hidden
                  multiple
                  aria-label="Carrier files to upload"
                  onChange={(e) => {
                    const files = [...(e.target.files ?? [])];
                    e.target.value = "";
                    if (files.length) {
                      setPreview(undefined);
                      setSetup(false);
                      setMessage("");
                      setError("");
                      setPending(files);
                    }
                  }}
                />
              </div>
              {error && <p role="alert">{error}</p>}
              <div role="status">{busy ? "Working…" : message}</div>
              {page && (
                <>
                  {!page.files.length && (
                    <div className="carrier-empty">
                      <Inbox size={26} />
                      <strong>No files received yet</strong>
                      <span>
                        Upload an AL3, DAT, XML, PDF or numbered file up to 20
                        MB, a .changes.csv up to 200 KB, or connect a folder.
                      </span>
                    </div>
                  )}
                  {page.files.map((file) => (
                    <div className="carrier-row" key={file.sha256}>
                      <div className="carrier-info">
                        <strong>
                          <bdi>{file.name}</bdi>
                        </strong>
                        <small>
                          {date(file.receivedAt)} ·{" "}
                          {file.source === "direct"
                            ? "Direct · " + file.feed
                            : file.source === "connector"
                              ? "Folder"
                              : file.source === "reader"
                                ? "Read from download " +
                                  (file.origin || "").slice(0, 12)
                                : who(file.receivedBy)}{" "}
                          · {file.bytes.toLocaleString()} bytes ·{" "}
                          <span title={file.sha256}>
                            {file.sha256.slice(0, 12)}
                          </span>
                        </small>
                        {file.reading && (
                          <small>{arrivalSummary(file.reading)}</small>
                        )}
                        {!!file.filed?.length && (
                          <small>
                            Filed on{" "}
                            {file.filed
                              .map(
                                ({ policyId }) =>
                                  (
                                    policies?.find(({ id }) => id === policyId) as
                                      | AmsRecord<"policies">
                                      | undefined
                                  )?.data.number ?? "a policy",
                              )
                              .join(", ")}
                          </small>
                        )}
                        {file.reviewedAt && (
                          <small>
                            Reviewed by {who(file.reviewedBy!)} ·{" "}
                            {date(file.reviewedAt)}
                          </small>
                        )}
                      </div>
                      <button
                        className="agency-button"
                        disabled={busy}
                        onClick={() => void run(() => downloadOriginal(file))}
                      >
                        <Download size={14} />
                        Original
                      </button>
                      {/\.(al3|dat|[0-9]{3})$/i.test(file.name) && (
                        <button
                          className="agency-button"
                          disabled={busy}
                          aria-expanded={preview?.hash === file.sha256}
                          onClick={() => void run(() => compare(file))}
                        >
                          {preview?.hash === file.sha256
                            ? "Hide comparison"
                            : "Compare AL3"}
                        </button>
                      )}
                      {reconcile &&
                        /\.(al3|dat|[0-9]{3})$/i.test(file.name) && (
                          <button
                            className="agency-button"
                            disabled={busy}
                            onClick={() => {
                              setOpen(false);
                              reconcile(file.sha256);
                            }}
                          >
                            Reconcile download
                          </button>
                        )}
                      {changes &&
                        /\.(changes\.csv|al3|dat|[0-9]{3})$/i.test(
                          file.name,
                        ) && (
                          <button
                            className="agency-button"
                            disabled={busy}
                            onClick={() => {
                              setOpen(false);
                              const al3 = !/\.changes\.csv$/i.test(file.name);
                              changes(
                                "documents/changes/" +
                                  (al3 ? "al3/" : "") +
                                  file.sha256,
                              );
                            }}
                          >
                            {/\.changes\.csv$/i.test(file.name)
                              ? "Reconcile changes"
                              : "Read policy changes"}
                          </button>
                        )}
                      {changes && /\.pdf$/i.test(file.name) && (
                        <button
                          className="agency-button"
                          disabled={busy}
                          onClick={() => {
                            setOpen(false);
                            changes("documents/changes/document/" + file.sha256);
                          }}
                        >
                          {file.filed?.length
                            ? "File to another policy"
                            : "File to a policy"}
                        </button>
                      )}
                      {!file.reviewedAt && (
                        <button
                          className="agency-button"
                          disabled={busy}
                          onClick={() => void run(() => review(file))}
                        >
                          <Check size={14} />
                          Mark reviewed
                        </button>
                      )}
                      {preview?.hash === file.sha256 && (
                        <Comparison
                          key={file.sha256}
                          preview={preview}
                          checkTerms={(checks) =>
                            request<Preview>(
                              path + "/" + preview.hash + "/preview",
                              { ...post, body: JSON.stringify({ checks }) },
                            )
                          }
                          busy={busy}
                          run={run}
                        />
                      )}
                    </div>
                  ))}
                  {page.next && (
                    <button
                      className="agency-button"
                      disabled={busy}
                      onClick={() => void run(() => load(true))}
                    >
                      Load older files
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
