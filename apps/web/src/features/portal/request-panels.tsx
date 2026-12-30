"use client";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Download,
  FileText,
  Paperclip,
  Send,
  X,
} from "lucide-react";
import {
  api,
  accountName,
  attachFile,
  date,
  download,
  eventText,
  fileSize,
  initials,
  kindLabels,
  sendClientFile,
  statusLabel,
  statusLabels,
  type Holder,
  type NewRequest,
  type PortalPolicy,
  type PortalRequest,
  type PortalSnapshot,
  type PortalUpload,
  type RequestKind,
} from "./api";
import { DOCUMENT_TYPES, isHeicName, useFileTypes } from "../photo-types";
import { certificateRequestText } from "./certificate-request";
import { Drawer, Status } from "./primitives";
import { refusedBecause } from "./upload-status";

const holderAddress = ({ holderAddress: a }: Holder) =>
  [
    a.line1,
    a.line2,
    [a.city, [a.state, a.postalCode].filter(Boolean).join(" ")]
      .filter(Boolean)
      .join(", "),
  ]
    .filter(Boolean)
    .join("\n");
/** A chosen file keeps one upload ID, so trying again never files it twice. */
type PickedFile = { id: string; file: File };
export type AttachmentDraft = { files: PickedFile[]; error: string };
const tooLarge = (files: PickedFile[]) =>
  files.some(({ file }) => file.size > 20 * 1024 * 1024);
/** Sends each file in turn, dropping it from the list once the agency has it. */
async function sendClientFiles(
  files: PickedFile[],
  requestId: string,
  sent: (remaining: PickedFile[]) => void,
  progress: (label: string) => void,
) {
  let remaining = files;
  let checking = false;
  for (const { id, file } of files) {
    const update = (label: string) =>
      progress(
        files.length === 1
          ? label
          : `${files.length - remaining.length + 1}/${files.length} · ${label}`,
      );
    if ((await sendClientFile(id, file, requestId, update)) === "checking")
      checking = true;
    remaining = remaining.filter((entry) => entry.id !== id);
    sent(remaining);
  }
  return checking;
}
function FilePicker({
  files,
  onChange,
  disabled,
  note,
}: {
  files: PickedFile[];
  onChange: (files: PickedFile[]) => void;
  disabled: boolean;
  note: string;
}) {
  const fileTypes = useFileTypes(DOCUMENT_TYPES);
  return (
    <div className="cp-attach">
      {files.map(({ id, file }) => (
        <span className="cp-attach-file" key={id}>
          <FileText size={15} />
          {file.name}
          <button
            type="button"
            className="cp-icon-button"
            aria-label={`Remove ${file.name}`}
            disabled={disabled}
            onClick={() => onChange(files.filter((f) => f.id !== id))}
          >
            <X size={14} />
          </button>
        </span>
      ))}
      {files.length < 5 && (
        <label className="cp-text-button cp-attach-add">
          <Paperclip size={15} />
          {files.length ? "Attach another" : "Attach a file"}
          <input
            type="file"
            accept={fileTypes}
            disabled={disabled}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onChange([...files, { id: crypto.randomUUID(), file }]);
              e.target.value = "";
            }}
          />
        </label>
      )}
      {files.length > 0 && (
        <small>
          {tooLarge(files) ? "Each file can be up to 20 MB." : note}
        </small>
      )}
    </div>
  );
}
/** What each side reads about a client's file that is not in the conversation yet. */
const waitingFile = (upload: PortalUpload, team: boolean) => {
  // An upload still arriving looks the same as one that stopped; give it two minutes.
  const state =
    upload.state === "uploading" &&
    Date.now() - new Date(upload.createdAt).getTime() < 120000
      ? "queued"
      : upload.state;
  const refused = refusedBecause(upload, team ? "team" : "client");
  if (refused) return team ? `Sent by the client. ${refused}` : refused;
  return state === "rejected"
    ? team
      ? "Sent by the client. It did not pass the security check."
      : "This file could not be accepted. Send a different one or contact your team."
    : state === "failed"
      ? team
        ? "Sent by the client. The security check could not be completed."
        : "This file could not be checked. Contact your team."
      : state === "uploading"
        ? team
          ? "The client's upload did not finish."
          : "This upload did not finish. Attach the file again."
        : team
          ? "Sent by the client. It appears here after its security check."
          : "Being checked. Your team sees it as soon as it passes.";
};

export function RequestComposer({
  input,
  policies,
  canAttach,
  checked,
  onClose,
  onSaved,
}: {
  input: NewRequest;
  policies: PortalPolicy[];
  /** Whether this portal accepts files from clients. */
  canAttach: boolean;
  /** Whether files are scanned before the team sees them, as a published portal's are. */
  checked: boolean;
  onClose: () => void;
  /** `notice` replaces the usual confirmation when there is more to say. */
  onSaved: (
    request: PortalRequest,
    notice?: string,
    draft?: AttachmentDraft,
  ) => void;
}) {
  const [kind, setKind] = useState(input.kind);
  const [policyId, setPolicyId] = useState(input.policyId ?? "");
  // A snapshot can change while someone types. Never silently send a
  // policy-specific question as a general request if the option disappears.
  const policy = policies.find((p) => p.id === policyId);
  const unavailable = Boolean(policyId) && !policy;
  const [busy, setBusy] = useState(false);
  const [uploadStatus, setUploadStatus] = useState("");
  const [error, setError] = useState("");
  const [commandId, setCommandId] = useState(() => crypto.randomUUID());
  const [files, setFiles] = useState<PickedFile[]>([]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || unavailable) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    const detail = String(form.get("details") || "");
    const lines = [
      kind === "certificate"
        ? certificateRequestText({
            holder: String(form.get("holder")),
            address: String(form.get("address")),
            neededBy: date(String(form.get("neededBy"))),
          })
        : "",
      kind === "change"
        ? `Requested effective date: ${date(String(form.get("effectiveDate")))}`
        : "",
      kind === "claim"
        ? `Date of loss: ${date(String(form.get("lossDate")))}`
        : "",
      detail,
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      const result = await api<PortalRequest>("/api/portal/requests", {
        id: commandId,
        kind,
        title: String(form.get("title")),
        body: lines,
        policyId: policyId || null,
      });
      // Keep the remaining files and their upload IDs if the conversation opens for retry.
      let notice: string | undefined;
      let remaining = files;
      try {
        if (
          await sendClientFiles(
            files,
            result.id,
            (next) => {
              remaining = next;
              setFiles(next);
            },
            setUploadStatus,
          )
        )
          notice =
            "Your request is with your agency. Your files appear in it once they have been checked.";
      } catch (e) {
        onSaved(result, undefined, {
          files: remaining,
          error: `Your request was saved. ${(e as Error).message}`,
        });
        return;
      }
      onSaved(result, notice);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Drawer
      title="How can we help?"
      description="Send a request directly to your agency team."
      busy={busy}
      carried={input.typed}
      onClose={onClose}
    >
      <form
        className="cp-drawer-form"
        onSubmit={(event) => void submit(event)}
        onChange={() => setCommandId(crypto.randomUUID())}
      >
        <fieldset className="cp-drawer-body" disabled={busy}>
          <label>
            What do you need?
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as RequestKind)}
            >
              {Object.entries(kindLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Related policy
            <span className="cp-policy-choice">
              <select
                name="policyId"
                value={policyId}
                onChange={(e) => setPolicyId(e.target.value)}
                aria-invalid={unavailable}
                required={kind === "claim"}
              >
                {unavailable && (
                  <option value={policyId} disabled>Policy no longer available</option>
                )}
                <option value="">
                  {kind === "claim"
                    ? "Choose a policy"
                    : "General account request"}
                </option>
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.line} · {p.number}
                  </option>
                ))}
              </select>
              {policy && (
                <span className="cp-policy-value" aria-hidden="true">
                  {policy.line}&nbsp;· <span className="cp-number">{policy.number}</span>
                </span>
              )}
            </span>
          </label>
          {unavailable && (
            <p className="cp-error" role="alert">
              Your selected policy is no longer available. Choose another option to send this request.
            </p>
          )}
          <label>
            Subject
            <input
              name="title"
              defaultValue={
                input.subject ??
                (input.holder?.holderName &&
                  `Certificate for ${input.holder.holderName}`.slice(0, 160))
              }
              required
              maxLength={160}
              placeholder={
                kind === "certificate"
                  ? "Certificate for a new project"
                  : "A short description of what you need"
              }
            />
          </label>
          {kind === "certificate" && (
            <>
              <label>
                Certificate holder
                <input
                  name="holder"
                  defaultValue={input.holder?.holderName}
                  required
                  maxLength={200}
                  placeholder="Business or person requesting proof"
                />
              </label>
              <label>
                Certificate holder address
                <textarea
                  name="address"
                  defaultValue={input.holder && holderAddress(input.holder)}
                  required
                  maxLength={1000}
                  rows={3}
                  placeholder="Street, city, state, ZIP"
                />
              </label>
              <label>
                Needed by
                <input name="neededBy" type="date" required />
              </label>
            </>
          )}
          {kind === "change" && (
            <label>
              Requested effective date
              <input name="effectiveDate" type="date" required />
            </label>
          )}
          {kind === "claim" && (
            <label>
              Date of loss
              <input
                name="lossDate"
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                required
              />
            </label>
          )}
          <label>
            {kind === "claim"
              ? "What happened?"
              : kind === "certificate"
                ? "Anything else? (optional)"
                : "Details"}
            <textarea
              name="details"
              defaultValue={input.details}
              rows={kind === "certificate" ? 3 : 5}
              required={kind !== "certificate"}
              maxLength={7000}
              placeholder={
                kind === "certificate"
                  ? "For example, additional insured or other wording they asked for."
                  : "Tell your team what you need, including any important details."
              }
            />
          </label>
          {canAttach && (
            <FilePicker
              files={files}
              onChange={setFiles}
              disabled={busy}
              note={
                checked
                  ? "Sent with your request. Each file is checked before your team sees it."
                  : "Sent with your request and kept in Documents."
              }
            />
          )}
          <div className="cp-callout">
            {kind === "claim"
              ? "This notifies your agency, not your carrier. For an emergency, contact emergency services. For urgent claims, contact your carrier directly."
              : kind === "certificate"
                ? "Your team will review this request and share the approved document. This request is not a certificate of insurance."
                : kind === "billing"
                  ? "Your team can help with billing questions. Payments are not collected in this portal."
                  : "Your team will review your request. Coverage changes take effect only when confirmed by your agency or carrier."}
          </div>
          {error && (
            <p className="cp-error" role="alert">
              {error}
            </p>
          )}
        </fieldset>
        <footer>
          <button
            className="cp-button"
            type="button"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            className="cp-button cp-primary"
            disabled={busy || unavailable || tooLarge(files)}
          >
            {busy ? uploadStatus || "Submitting…" : "Send request"}
            <ArrowRight size={17} />
          </button>
        </footer>
      </form>
    </Drawer>
  );
}
export function RequestConversation({
  request,
  data,
  team,
  onClose,
  onSaved,
  refresh,
  refreshError,
  routeRenewal,
  makeCertificate,
  attachmentDraft,
}: {
  request: PortalRequest;
  data: PortalSnapshot;
  team: boolean;
  onClose: () => void;
  /** `notice` replaces the usual confirmation when there is more to say. */
  onSaved: (notice?: string) => Promise<void> | void;
  /** Reloads the conversation in place. */
  refresh?: () => Promise<unknown>;
  refreshError?: string;
  routeRenewal?: () => void;
  /** Starts the certificate a client asked for. */
  makeCertificate?: () => void;
  attachmentDraft?: AttachmentDraft;
}) {
  const [body, setBody] = useState("");
  const [status, setStatus] = useState(request.status);
  const [owner, setOwner] = useState(request.ownerId || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(attachmentDraft?.error || "");
  const [uploadStatus, setUploadStatus] = useState("");
  const [commandId, setCommandId] = useState(() => crypto.randomUUID());
  const [draftVersion, setDraftVersion] = useState(request.version);
  const [editing, setEditing] = useState(false);
  const [internal, setInternal] = useState(false);
  const [files, setFiles] = useState<PickedFile[]>(
    attachmentDraft?.files ?? [],
  );
  const policy = data.policies.find((p) => p.id === request.policyId);
  // A client sends files where the portal accepts them; staff always can.
  const canAttach =
    team || (!data.portal?.readOnly && (!data.portal || data.portal.uploads));
  const cannotSend =
    busy ||
    tooLarge(files) ||
    data.portal?.readOnly ||
    (!team && !body.trim() && !files.length);
  // The client's files for this conversation that are not in it yet, oldest first.
  const waiting = (data.pendingUploads ?? [])
    .filter(
      (upload) =>
        upload.requestId === request.id &&
        !["published", "cancelled", "recovering"].includes(upload.state),
    )
    .reverse();
  // Open on the latest message, and stay there as new ones arrive.
  const latest = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // After the panel has opened and taken focus, which would otherwise undo it.
    const timer = window.setTimeout(
      () => latest.current?.scrollIntoView({ block: "end" }),
      60,
    );
    return () => window.clearTimeout(timer);
  }, [request.messages.length, waiting.length]);
  useEffect(() => {
    if (!editing) {
      setDraftVersion(request.version);
      setStatus(request.status);
      setOwner(request.ownerId || "");
    }
  }, [request.version, request.status, request.ownerId, editing]);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (cannotSend) return;
    setBusy(true);
    setUploadStatus("");
    setError("");
    try {
      if (!team) {
        // The reply first, then each file as its own message after it.
        if (body.trim()) {
          await api(`/api/portal/requests/${request.id}/reply`, {
            id: commandId,
            version: draftVersion,
            body,
          });
          // Sent: trying again after a file fails must not send it twice.
          setBody("");
          setCommandId(crypto.randomUUID());
          setEditing(false);
        }
        const checking = await sendClientFiles(
          files,
          request.id,
          setFiles,
          setUploadStatus,
        );
        await onSaved(
          checking
            ? "Upload received for a security check."
            : files.length
              ? files.length === 1
                ? "File sent to your agency."
                : "Files sent to your agency."
              : "Reply sent to your agency.",
        );
        return;
      }
      const attachments = [];
      for (const { id, file } of files)
        attachments.push(await attachFile(request, id, file));
      await api(
        `/api/agency/portal/requests/${request.id}/${internal ? "notes" : "update"}`,
        {
          id: commandId,
          version: draftVersion,
          body,
          attachments,
          ...(internal ? {} : { status, ownerId: owner || null }),
        },
      );
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
      // Show what did go through before the failure.
      if (!team) void refresh?.().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Drawer
      title={request.title}
      description={`${kindLabels[request.kind]}\u00a0· ${team ? accountName(data, request.accountId) : `Opened ${date(request.createdAt)}`}`}
      busy={busy}
      onClose={onClose}
    >
      <div className="cp-drawer-body">
        {refreshError && (
          <div className="cp-error" role="alert">
            {refreshError}{" "}
            <button type="button" onClick={() => void refresh?.()}>
              Retry refresh
            </button>
          </div>
        )}
        <div className="cp-request-meta">
          <Status status={request.status} team={team} />
          <span>#{request.id.slice(0, 8)}</span>
          {team && !data.portal?.readOnly && (
            <>
              {makeCertificate && (
                <button
                  type="button"
                  className="cp-text-button"
                  disabled={busy || editing || !!files.length || !!body}
                  onClick={makeCertificate}
                >
                  Make the certificate
                </button>
              )}
              {routeRenewal && (
                <button
                  type="button"
                  className="cp-text-button"
                  disabled={busy || editing || !!files.length || !!body}
                  onClick={routeRenewal}
                >
                  Route to renewal
                </button>
              )}
            </>
          )}
        </div>
        {policy && (
          <p className="cp-request-policy">
            About <strong>{policy.line}</strong>&nbsp;· {policy.carrier}&nbsp;·{" "}
            {policy.number}
          </p>
        )}
        <div className="cp-conversation">
          {request.messages.map((m) =>
            m.audience === "event" ? (
              <div className="cp-event" key={m.id}>
                {eventText(m.body, team)}
                <time>{date(m.at)}</time>
              </div>
            ) : (
              <article
                className={`cp-message cp-message-${m.audience}`}
                key={m.id}
              >
                <div className="cp-message-heading">
                  <span className="cp-avatar">{initials(m.author)}</span>
                  <strong>{m.author}</strong>
                  <span>
                    {m.audience === "internal"
                      ? "Internal note · staff only"
                      : m.audience === "team"
                        ? "Agency team"
                        : "Client"}
                  </span>
                </div>
                <p>{m.body}</p>
                {m.attachments?.map((file) => (
                  <Fragment key={file.id}>
                    <button
                      type="button"
                      className="cp-attachment"
                      aria-label={`Download ${file.name}`}
                      onClick={() =>
                        void download(file.id, team, file.name).catch(
                          (e: Error) => setError(e.message),
                        )
                      }
                    >
                      <FileText size={17} />
                      <span>{file.name}</span>
                      <small>{fileSize(file.bytes)}</small>
                      <Download size={16} />
                    </button>
                    {isHeicName(file.name) && (
                      <button
                        type="button"
                        className="cp-text-button cp-jpeg"
                        aria-label={`Download ${file.name} as JPEG`}
                        onClick={() =>
                          void download(file.id, team, file.name, true).catch(
                            (e: Error) => setError(e.message),
                          )
                        }
                      >
                        Download as JPEG
                      </button>
                    )}
                  </Fragment>
                ))}
                <time>
                  {new Date(m.at).toLocaleString("en-US", {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
              </article>
            ),
          )}
          {waiting.map((upload) => (
            <div
              className="cp-file-waiting"
              key={upload.id}
              data-state={upload.state}
            >
              <FileText size={16} />
              <strong>{upload.name}</strong>
              <span>{waitingFile(upload, team)}</span>
            </div>
          ))}
          <div ref={latest} />
        </div>
      </div>
      <form
        className="cp-reply-form"
        onSubmit={(event) => void submit(event)}
        onChange={() => {
          setEditing(true);
          setCommandId(crypto.randomUUID());
        }}
      >
        <div className="cp-reply-fields">
          {draftVersion !== request.version && (
            <div className="cp-callout">
              There is a newer update above.{" "}
              <button
                type="button"
                className="cp-text-button"
                onClick={() => {
                  setEditing(false);
                  setError("");
                  setCommandId(crypto.randomUUID());
                }}
              >
                Use latest version
              </button>
            </div>
          )}
          {team && (
            <label>
              Message visibility
              <select
                value={internal ? "internal" : "client"}
                disabled={busy}
                onChange={(event) => {
                  setInternal(event.target.value === "internal");
                  setBody("");
                }}
              >
                <option value="client">Client update</option>
                <option value="internal">Internal note · staff only</option>
              </select>
            </label>
          )}
          {team && !internal && (
            <div className="cp-form-row">
              <label>
                Assigned to
                <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                  <option value="">Unassigned</option>
                  {data.members.map((m) => (
                    <option value={m.id} key={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Status
                <select
                  aria-label="Request status"
                  value={status}
                  onChange={(e) =>
                    setStatus(e.target.value as PortalRequest["status"])
                  }
                >
                  {Object.keys(statusLabels).map((value) => (
                    <option key={value} value={value}>
                      {statusLabel(value, true)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <label>
            {internal ? "Internal note" : team ? "Client update" : "Your reply"}
            <textarea
              rows={3}
              disabled={busy}
              maxLength={10000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required={
                team
                  ? internal ||
                    files.length > 0 ||
                    ["waiting", "completed"].includes(status)
                  : files.length === 0
              }
              placeholder={
                internal
                  ? "Only your agency team can read this note. It will not email the client."
                  : team
                    ? "This message will be visible to the client."
                    : "Add a reply for your agency team…"
              }
            />
          </label>
          {canAttach && (
            <FilePicker
              files={files}
              onChange={setFiles}
              disabled={busy}
              note={
                !team
                  ? data.portal
                    ? "Each file is checked before your team sees it."
                    : "Sent to your team and kept in Documents."
                  : internal
                    ? "Filed to the account for your team only."
                    : "Filed to the account and shared with the client."
              }
            />
          )}
        </div>
        {error && (
          <div className="cp-error" role="alert">
            {error}
          </div>
        )}
        <footer>
          <button className="cp-button cp-primary" disabled={cannotSend}>
            {busy
              ? team
                ? "Saving…"
                : uploadStatus || "Sending…"
              : internal
                ? "Save internal note"
                : team
                  ? "Save update"
                  : files.length && !body.trim()
                    ? files.length > 1
                      ? "Send files"
                      : "Send file"
                    : "Send reply"}
            <Send size={16} />
          </button>
        </footer>
      </form>
    </Drawer>
  );
}
