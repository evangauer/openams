"use client";
// The client's files: what the agency shared, what the client sent, and sending more.
import { useEffect, useRef, useState } from "react";
import { CircleAlert, Download, FileText, Upload, X } from "lucide-react";
import {
  day,
  download,
  fileSize,
  sendClientFile,
  type PortalDocument,
  type PortalSnapshot,
  type PortalUpload,
} from "./api";
import { DOCUMENT_TYPES, isHeicName, useFileTypes } from "../photo-types";
import { Empty, SearchBox } from "./primitives";
import { refusedBecause } from "./upload-status";

const MOST = 20 * 1024 * 1024;
const categoryName = (category: string) =>
  category === "other"
    ? "Document"
    : category.charAt(0).toUpperCase() + category.slice(1);
const uploadState: Record<PortalUpload["state"], string> = {
  uploading: "The upload stopped. Choose the file again.",
  queued: "Waiting for its security check",
  processing: "Being checked",
  rejected: "This file could not be accepted. Contact your agency.",
  failed: "This file could not be checked. Contact your agency.",
  cancelled: "Upload cancelled",
  recovering: "Being removed",
  published: "Available",
};

/** Files with what they are and a way to download each. */
export function DocumentList({
  documents,
  policies = [],
  compact = false,
}: {
  documents: PortalDocument[];
  /** Named beside a file that is filed to one of them. */
  policies?: PortalSnapshot["policies"];
  /** For a narrow place: the download is an icon. */
  compact?: boolean;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const get = (document: PortalDocument, asJpeg = false) => {
    setBusy(document.id);
    setError("");
    void download(document.id, false, document.name, asJpeg)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(""));
  };
  return (
    <>
      {error && (
        <p role="alert" className="cp-error">
          {error}
        </p>
      )}
      <ul className="cp-list">
        {documents.map((document) => {
          const policy = policies.find((p) => p.id === document.policyId);
          return (
            <li className="cp-file-row" key={document.id}>
              <FileText size={21} />
              <div>
                <strong>{document.name}</strong>
                <span>
                  {[
                    categoryName(document.category),
                    policy?.line,
                    day(document.createdAt),
                    !compact && fileSize(document.bytes),
                  ]
                    .filter(Boolean)
                    .join("\u00a0· ")}
                </span>
                {isHeicName(document.name) && (
                  <button
                    className="cp-text-button cp-jpeg"
                    disabled={Boolean(busy)}
                    aria-label={`Download ${document.name} as JPEG`}
                    onClick={() => get(document, true)}
                  >
                    Download as JPEG
                  </button>
                )}
              </div>
              <button
                className={compact ? "cp-icon-button" : "cp-button"}
                disabled={Boolean(busy)}
                aria-label={`Download ${document.name}`}
                onClick={() => get(document)}
              >
                <Download size={17} />
                {!compact && <span className="cp-wide-label">Download</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function DocumentsPage({
  data,
  changed,
}: {
  data: PortalSnapshot;
  changed: (message: string) => Promise<void>;
}) {
  const fileTypes = useFileTypes(DOCUMENT_TYPES);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [uploadStatus, setUploadStatus] = useState("");
  const uploadId = useRef(crypto.randomUUID());
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const categories = [...new Set(data.documents.map((d) => d.category))];
  const documents = data.documents.filter(
    (d) =>
      (!category || d.category === category) &&
      d.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const canSend =
    !data.portal?.readOnly && (!data.portal || data.portal.uploads);
  async function upload() {
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      const outcome = await sendClientFile(
        uploadId.current,
        file,
        undefined,
        setUploadStatus,
      );
      setFile(null);
      uploadId.current = crypto.randomUUID();
      await changed(
        outcome === "checking"
          ? "File received. It appears here once its security check finishes."
          : "Your file was sent and is available to your agency.",
      );
    } catch (e) {
      const { message } = e as Error;
      // On another page by now, they would take it for sent.
      if (left.current) await changed(`${file.name} wasn't sent. ${message}`);
      else setError(message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="cp-toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Find a document"
        />
        <div className="cp-filters">
          {categories.length > 1 && (
            <select
              aria-label="Filter by document type"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">All types</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {categoryName(c)}
                </option>
              ))}
            </select>
          )}
          {canSend && (
            <label className="cp-button cp-upload-label">
              <Upload size={16} />
              Send a file
              <input
                type="file"
                disabled={busy}
                accept={fileTypes}
                onChange={(e) => {
                  setFile(e.target.files?.[0] || null);
                  uploadId.current = crypto.randomUUID();
                  e.target.value = "";
                }}
              />
            </label>
          )}
        </div>
      </div>
      {file && (
        <div className="cp-upload-ready">
          <FileText size={18} />
          <span>
            {file.name}&nbsp;· {fileSize(file.size)}
          </span>
          <button
            className="cp-button cp-primary"
            disabled={busy || file.size > MOST}
            onClick={() => void upload()}
          >
            {busy
              ? uploadStatus || "Uploading…"
              : file.size > MOST
                ? "Maximum 20 MB"
                : "Send to your agency"}
          </button>
          <button
            className="cp-icon-button"
            aria-label="Cancel upload"
            disabled={busy}
            onClick={() => setFile(null)}
          >
            <X size={18} />
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="cp-error">
          {error}
        </p>
      )}
      {Boolean(data.pendingUploads?.length) && (
        <section
          className="cp-upload-activity"
          aria-label="Files not with your agency yet"
        >
          <h2>Not with your agency yet</h2>
          <ul className="cp-list">
            {data.pendingUploads!.map((row) => (
              <li className="cp-file-row" key={row.id}>
                {["rejected", "failed"].includes(row.state) ? (
                  <CircleAlert size={21} />
                ) : (
                  <FileText size={21} />
                )}
                <div>
                  <strong>{row.name}</strong>
                  <span>
                    {refusedBecause(row, "client") || uploadState[row.state]}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {documents.length ? (
        <DocumentList documents={documents} policies={data.policies} />
      ) : (
        <div className="cp-list">
          {data.documents.length ? (
            <Empty title="No matching documents">
              Try a different search or type.
            </Empty>
          ) : (
            <Empty title="No documents yet">
              Files your agency shares with you, and files you send, appear
              here.
            </Empty>
          )}
        </div>
      )}
      <p className="cp-help-text">
        {canSend
          ? "PDF, images, text, CSV, email, Word and Excel files, up to 20 MB each."
          : "Need to send a file? Ask your agency how to send it securely."}
      </p>
    </>
  );
}
