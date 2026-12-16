"use client";

import { useRef, useState } from "react";
import {
  Inbox,
  Download,
  RefreshCw,
  Upload,
  Check,
  FolderSync,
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
import { request, type AgencySession } from "./model";
import { workspaceHeaders } from "./workspace-tenant";

type Original = {
  sha256: string;
  name: string;
  bytes: number;
  receivedAt: string;
  receivedBy: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  source: "manual" | "connector";
};
type Preview = {
  rows: {
    message: number;
    transaction: number;
    number: string | null;
    issue: string | null;
    candidate: {
      carrier: string;
      effectiveDate: string;
      expirationDate: string;
      status: string;
    } | null;
  }[];
};
type Page = {
  connector: { expiresAt: string; issuedBy: string } | null;
  files: Original[];
  next: string | null;
};
const path = "carrier-files";
const post = {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: "{}",
};
function save(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
export function CarrierFiles({ session }: { session: AgencySession }) {
  const input = useRef<HTMLInputElement>(null);
  const [page, setPage] = useState<Page>();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview & { hash: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);
  const who = (id: string) =>
    session.members.find((m) => m.id === id)?.name ?? "Former team member";
  const date = (value: string) =>
    new Date(value).toLocaleString(undefined, {
      timeZone: session.timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    });
  async function run(action: () => Promise<void>) {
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
  }
  async function pair() {
    const { key } = await request<{ key: string }>(path + "/key", post);
    save(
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
    setConfirm(false);
    setMessage("Key revoked. Previously received files are still available.");
    await load();
  }
  async function upload(file: File) {
    if (!file.size || file.size > 20 * 1024 * 1024)
      throw new Error("Choose a nonempty file up to 20 MB.");
    const result = await request<{ sha256: string }>(path, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name),
      },
      body: file,
    });
    setMessage(
      "Received · " +
        result.sha256.slice(0, 12) +
        " · Identical files appear once.",
    );
    await load();
  }
  async function download(file: Original) {
    const response = await fetch(
      "/api/agency/" + path + "/" + file.sha256 + "/content",
      { headers: workspaceHeaders(), cache: "no-store", redirect: "error" },
    );
    if (!response.ok)
      throw new Error(
        "Could not retrieve this original. Refresh and try again.",
      );
    save(
      await response.blob(),
      "carrier-" + file.sha256.slice(0, 16) + "." + file.name.split(".").at(-1),
    );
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
    setMessage("Marked as reviewed. No policy records changed.");
  }
  const grant = page?.connector;
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (busy) return;
        setOpen(value);
        setPreview(undefined);
        setConfirm(false);
        if (value) {
          setPage(undefined);
          void run(() => load());
        }
      }}
    >
      <DialogTrigger asChild>
        <button className="agency-button">
          <Inbox size={16} />
          Carrier files
        </button>
      </DialogTrigger>
      <DialogContent className="agency-dialog">
        <DialogHeader>
          <DialogTitle>Carrier files</DialogTitle>
          <DialogDescription>
            Review exported files for {session.workspaceName}. OpenAMS stores
            originals without changing policies. Only open files you trust.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="carrier-inbox">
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
              onClick={() => input.current?.click()}
            >
              <Upload size={14} />
              Upload export
            </button>
            <input
              ref={input}
              type="file"
              hidden
              aria-label="Carrier export"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void run(() => upload(file));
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
                    Upload an AL3, DAT, XML, PDF or numbered file up to 20 MB,
                    or connect a folder below.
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
                      {file.source === "connector"
                        ? "Folder"
                        : who(file.receivedBy)}{" "}
                      · {file.bytes.toLocaleString()} bytes ·{" "}
                      <span title={file.sha256}>
                        {file.sha256.slice(0, 12)}
                      </span>
                    </small>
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
                    onClick={() => void run(() => download(file))}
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
                    <section
                      className="carrier-preview"
                      aria-label="AL3 comparison"
                    >
                      <strong>
                        {preview.rows.length}{" "}
                        {preview.rows.length === 1
                          ? "transaction"
                          : "transactions"}
                        {" · "}
                        {
                          preview.rows.filter((row) => row.candidate).length
                        }{" "}
                        with a possible match
                      </strong>
                      <p>
                        Preview by policy number only. Verify the carrier and
                        term against the original. No policy changes will be
                        applied.
                      </p>
                      <ol>
                        {preview.rows.map((row) => (
                          <li key={row.message + "-" + row.transaction}>
                            <small>
                              Message {row.message} · Transaction{" "}
                              {row.transaction}
                            </small>
                            <strong>{row.number ?? "Manual review"}</strong>
                            {row.candidate ? (
                              <div>
                                {row.candidate.carrier} · {row.candidate.status}
                                <small>
                                  {row.candidate.effectiveDate} to{" "}
                                  {row.candidate.expirationDate}
                                </small>
                              </div>
                            ) : (
                              <div>{row.issue}</div>
                            )}
                          </li>
                        ))}
                      </ol>
                    </section>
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
              <details>
                <summary>
                  <FolderSync size={15} /> Folder connector
                </summary>
                <p>
                  Run scripts/carrier-connector.mjs with Node 24 on the computer
                  holding your completed exports. Continuous pickup requires a
                  matching .ready checksum for each file. The configuration
                  contains a private upload key for this agency.
                </p>
                {grant ? (
                  <>
                    <p>
                      Issued by {who(grant.issuedBy)} ·{" "}
                      {Date.parse(grant.expiresAt) <= Date.now()
                        ? "Expired"
                        : "Expires"}{" "}
                      {date(grant.expiresAt)}
                    </p>
                    {confirm ? (
                      <div className="carrier-row">
                        <span>Stop uploads with this key?</span>
                        <button
                          className="agency-button"
                          disabled={busy}
                          onClick={() => setConfirm(false)}
                        >
                          Cancel
                        </button>
                        <button
                          className="agency-button primary"
                          disabled={busy}
                          onClick={() => void run(revoke)}
                        >
                          Confirm revocation
                        </button>
                      </div>
                    ) : (
                      <button
                        className="agency-button"
                        disabled={busy}
                        onClick={() => setConfirm(true)}
                      >
                        Revoke key
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    className="agency-button"
                    disabled={busy}
                    onClick={() => void run(pair)}
                  >
                    <Download size={14} />
                    Create and download 90-day key
                  </button>
                )}
              </details>
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
