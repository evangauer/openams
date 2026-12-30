"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Mail, Paperclip, Send } from "lucide-react";
import {
  AMS_EMAIL_FIELDS,
  AMS_EMAIL_STARTERS,
  type AmsEmailTemplate,
  type AmsMailboxProvider,
  type AmsMailSender,
  type AmsOutgoingMail,
  type AmsOutgoingMessage,
} from "@openams/contracts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  addAddress,
  applyTemplate,
  documentsOf,
  emailProblem,
  emailState,
  MAIL_RETURN_KEY,
  mailProviderName,
  parseAddresses,
  policiesOf,
  startingFields,
  suggestedRecipients,
  templateValues,
  type EmailFields,
  type EmailStart,
  attachedAs,
} from "./email-model";
import { saveCarrierFile } from "./carrier-files";
import { workspaceHeaders } from "./workspace-tenant";
import {
  dateLabel,
  request,
  today,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import "./email-composer.css";

type Saved = (records: AmsRecord[]) => void;
const post = <T,>(path: string, body: unknown = {}) =>
  request<T>(`outgoing-mail${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "The request failed. Try again.";

/** Brings the filed email, its original and the follow-up task into the open workspace. */
async function filedRecords(message: AmsOutgoingMessage) {
  const read = async (kind: string, id: string | null) =>
    id
      ? (await request<{ record: AmsRecord }>(`records/${kind}/${id}`)).record
      : null;
  const [email, task] = await Promise.all([
    read("correspondence", message.correspondenceId),
    read("tasks", message.followUpTaskId),
  ]);
  const original = await read(
    "documents",
    (email as AmsRecord<"correspondence"> | null)?.data.originalDocumentId ?? null,
  );
  return [email, original, task].filter((r): r is AmsRecord => r !== null);
}

/** Everything after a press of Send, including the case where nobody knows yet. */
export function EmailOutcome({
  message,
  changed,
  saved,
}: {
  message: AmsOutgoingMessage;
  changed: (message: AmsOutgoingMessage) => void;
  saved: Saved;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const state = emailState(message);
  async function act(path: string, body: unknown) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await post<AmsOutgoingMessage>(`/${message.id}/${path}`, body);
      changed(next);
      if (next.correspondenceId) saved(await filedRecords(next));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={`email-outcome ${state.tone}`}>
      <div role="status">
        <strong>{state.label}</strong>
        <p>{state.detail}</p>
      </div>
      {message.status === "uncertain" && (
        <div className="email-actions">
          <button
            type="button"
            className="agency-button"
            disabled={busy}
            onClick={() =>
              void act("resolve", { expectedRevision: message.revision, sent: true })
            }
          >
            It is in my Sent folder
          </button>
          <button
            type="button"
            className="agency-button"
            disabled={busy}
            onClick={() =>
              void act("resolve", { expectedRevision: message.revision, sent: false })
            }
          >
            It was not sent
          </button>
        </div>
      )}
      {message.status === "sent" && message.error && (
        <button
          type="button"
          className="agency-button"
          disabled={busy}
          onClick={() => void act("file", {})}
        >
          {busy ? "Filing…" : "File it again"}
        </button>
      )}
      {error && (
        <p role="alert" className="agency-form-error">
          {error}
        </p>
      )}
    </div>
  );
}

function Signature({
  sender,
  changed,
}: {
  sender: AmsMailSender;
  changed: (sender: AmsMailSender) => void;
}) {
  const [text, setText] = useState(sender.signature);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<AmsMailSender>, done: string) {
    setBusy(true);
    try {
      changed(await action());
      setNote(done);
    } catch (e) {
      setNote(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="email-more">
      <summary>Signature and mailbox</summary>
      <label>
        Your signature
        <textarea
          rows={3}
          maxLength={2000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <p className="account-profile-help">New emails start with it.</p>
      <div className="email-actions">
        <button
          type="button"
          className="agency-button"
          disabled={busy || text.trim() === sender.signature}
          onClick={() =>
            void run(
              () =>
                post<AmsMailSender>(`/senders/${sender.id}/signature`, {
                  expectedRevision: sender.revision,
                  signature: text,
                }),
              "Signature saved.",
            )
          }
        >
          Save signature
        </button>
        <button
          type="button"
          className="account-text-button"
          disabled={busy}
          onClick={() =>
            void run(
              () =>
                post<AmsMailSender>(`/senders/${sender.id}/disconnect`, {
                  expectedRevision: sender.revision,
                }),
              "Disconnected.",
            )
          }
        >
          Stop sending from {sender.address}
        </button>
      </div>
      {note && <p role="status">{note}</p>}
    </details>
  );
}

export function EmailComposer({
  start,
  account,
  book,
  session,
  saved,
  close,
}: {
  start: EmailStart;
  account: AmsRecord<"accounts">;
  book: Book;
  session: AgencySession;
  saved: Saved;
  close: () => void;
}) {
  const [mail, setMail] = useState<AmsOutgoingMail | null>(null);
  const [fields, setFields] = useState<EmailFields>(() => startingFields(start, ""));
  const [message, setMessage] = useState<AmsOutgoingMessage | null>(start.draft ?? null);
  const [senderId, setSenderId] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dirty, setDirty] = useState(false);
  const [closing, setClosing] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [replacing, setReplacing] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState("");
  // Stays open when the last file is unticked.
  const [attaching] = useState(fields.documentIds.length > 0);
  const newId = useRef(crypto.randomUUID());
  const touched = useRef(Boolean(start.draft));
  const manager = ["admin", "manager"].includes(session.actor.role);

  const senders = (mail?.senders ?? []).filter(
    (s) => s.state === "connected" && mail?.providers.includes(s.provider),
  );
  const sender = senders.find((s) => s.id === senderId) ?? senders[0];
  const signature = sender?.signature ?? "";
  const documents = useMemo(() => documentsOf(book, account), [book, account]);
  const suggestions = suggestedRecipients(
    book,
    account,
    fields.policyId,
    start.carrier,
  );
  const problem = emailProblem(fields);
  const editing = !message || message.status === "draft";

  useEffect(() => {
    const abort = new AbortController();
    request<AmsOutgoingMail>("outgoing-mail", { signal: abort.signal })
      .then((value) => {
        setMail(value);
        const own = value.senders.find((s) => s.state === "connected")?.signature;
        // Never write over something the person already typed.
        if (own && !touched.current) setFields(startingFields(start, own));
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(errorText(e));
      });
    return () => abort.abort();
  }, [start]);

  const change = (patch: Partial<EmailFields>) => {
    touched.current = true;
    setDirty(true);
    setNotice("");
    setFields((current) => ({ ...current, ...patch }));
  };
  async function run<T>(key: string, action: () => Promise<T>) {
    if (busy) return undefined;
    setBusy(key);
    setError("");
    setNotice("");
    try {
      return await action();
    } catch (e) {
      setError(errorText(e));
      return undefined;
    } finally {
      setBusy("");
    }
  }
  async function save() {
    const to = parseAddresses(fields.to),
      cc = parseAddresses(fields.cc);
    const invalid = [...to.invalid, ...cc.invalid];
    if (invalid.length) throw new Error(`Check this address: ${invalid[0]}`);
    const next = await post<AmsOutgoingMessage>("", {
      id: message?.id ?? newId.current,
      expectedRevision: message?.revision ?? null,
      accountId: message?.accountId ?? account.id,
      policyId: fields.policyId || null,
      replyToId: fields.replyToId,
      to: to.addresses,
      cc: cc.addresses,
      subject: fields.subject,
      body: fields.body,
      documentIds: fields.documentIds,
      followUpDate: fields.followUpDate || null,
    });
    setMessage(next);
    setDirty(false);
    return next;
  }
  const saveIfNeeded = async () => (message && !dirty ? message : save());
  async function connect(provider: AmsMailboxProvider) {
    await run("connect", async () => {
      await saveIfNeeded();
      const { authorizationUrl } = await post<{ authorizationUrl: string }>(
        "/connect",
        { provider },
      );
      const url = new URL(authorizationUrl);
      if (
        url.protocol !== "https:" ||
        !["accounts.google.com", "login.microsoftonline.com"].includes(url.hostname)
      )
        throw new Error("The provider authorization address was invalid.");
      sessionStorage.setItem(MAIL_RETURN_KEY, `#accounts/${account.id}`);
      window.location.assign(url.toString());
    });
  }
  async function send() {
    if (!message || !sender) return;
    await run("send", async () => {
      let next: AmsOutgoingMessage;
      try {
        next = await post<AmsOutgoingMessage>(`/${message.id}/send`, {
          expectedRevision: message.revision,
          senderId: sender.id,
          from: sender.address,
        });
      } catch (failure) {
        // The answer was lost or refused. Show what the server recorded, never a guess.
        const current = await request<AmsOutgoingMail>("outgoing-mail").catch(() => null);
        const found = current?.items.find((m) => m.id === message.id);
        if (!found)
          throw new Error(
            "We could not confirm what happened to this email. Close this and look at the account's Correspondence and your Sent folder before sending again.",
          );
        setMessage(found);
        setReviewing(false);
        if (found.status === "draft") throw failure;
        return;
      }
      setMessage(next);
      setReviewing(false);
      if (next.correspondenceId) saved(await filedRecords(next));
    });
  }
  const templates = [
    ...(mail?.templates ?? []),
    ...AMS_EMAIL_STARTERS.map((s) => ({ ...s, revision: 0 })),
  ];
  function choose(id: string) {
    const template = templates.find((t) => t.id === id);
    if (!template) return;
    const written = fields.body.trim() && fields.body.trim() !== signature.trim();
    if (written && replacing !== id) {
      setReplacing(id);
      return;
    }
    setReplacing(null);
    setTemplateId(id);
    change(
      applyTemplate(
        template,
        templateValues(book, account, session, fields.policyId),
        signature,
      ),
    );
  }
  const agencyTemplate = mail?.templates.find((t) => t.id === templateId);
  const attached = documents.filter((d) => fields.documentIds.includes(d.id));
  const leave = () => {
    if (busy) return;
    // Pressed again while it asks, such as Back twice: that never throws the email away.
    if (dirty && editing) setClosing(!closing);
    else close();
  };
  // Beside the buttons that stay in view, or a save from the top would seem to do nothing.
  const result = error ? (
    <p role="alert" className="email-result failed">{error}</p>
  ) : notice ? (
    <p role="status" className="email-result">{notice}</p>
  ) : null;

  return (
    <Dialog open onOpenChange={(open) => !open && leave()}>
      <DialogContent
        className="agency-dialog account-profile-dialog email-composer"
        data-brand="openams"
        guard={false}
      >
        <DialogHeader>
          <DialogTitle>
            {reviewing ? "Review before sending" : `Email about ${account.data.name}`}
          </DialogTitle>
          <DialogDescription>
            {reviewing
              ? "Check who it goes to and what is attached. It cannot be recalled."
              : !editing
                ? "What OpenAMS knows about this email."
                : "Nothing leaves until you review it and press Send. A sent email is filed on this account for your agency."}
          </DialogDescription>
        </DialogHeader>
        {closing ? (
          <form onSubmit={(e) => e.preventDefault()}>
            <p>You have changes that are not saved.</p>
            {error && <p role="alert" className="agency-form-error">{error}</p>}
            <div className="email-actions">
              <button
                type="button"
                className="agency-button primary"
                disabled={Boolean(busy)}
                onClick={() =>
                  void run("save", async () => {
                    await save();
                    close();
                  })
                }
              >
                Save draft and close
              </button>
              <button type="button" className="agency-button" onClick={close}>
                Close without saving
              </button>
              <button
                type="button"
                className="account-text-button"
                onClick={() => setClosing(false)}
              >
                Keep writing
              </button>
            </div>
          </form>
        ) : !editing && message ? (
          <form onSubmit={(e) => e.preventDefault()}>
            <EmailOutcome message={message} saved={saved} changed={setMessage} />
            <button type="button" className="agency-button" onClick={close}>
              Close
            </button>
          </form>
        ) : reviewing && message && sender ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <dl className="email-review">
              <dt>From</dt>
              <dd>{sender.address}</dd>
              <dt>To</dt>
              <dd>{message.to.join(", ")}</dd>
              {message.cc.length > 0 && (
                <>
                  <dt>Cc</dt>
                  <dd>{message.cc.join(", ")}</dd>
                </>
              )}
              <dt>Subject</dt>
              <dd>{message.subject}</dd>
              <dt>Attached</dt>
              <dd>
                {attached.length
                  ? attached
                      .map(({ data }) => attachedAs(data))
                      .map(({ name, note }) => (note ? `${name} (${note})` : name))
                      .join(", ")
                  : "Nothing"}
              </dd>
              {message.followUpDate && (
                <>
                  <dt>Follow up</dt>
                  <dd>{dateLabel(message.followUpDate)}, assigned to you</dd>
                </>
              )}
            </dl>
            <div className="email-review-body">{message.body}</div>
            <footer className="agency-form-footer">
              {result}
              <button
                type="button"
                className="agency-button"
                disabled={Boolean(busy)}
                onClick={() => setReviewing(false)}
              >
                Back to editing
              </button>
              <button
                className="agency-button primary"
                type="submit"
                disabled={Boolean(busy)}
              >
                <Send size={15} />
                {busy === "send"
                  ? "Sending…"
                  : `Send to ${message.to.length + message.cc.length === 1 ? message.to[0] : `${message.to.length + message.cc.length} people`}`}
              </button>
            </footer>
          </form>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run("review", async () => {
                await saveIfNeeded();
                setReviewing(true);
              });
            }}
          >
            {message?.error && !dirty && (
              <div className="email-outcome attention" role="alert">
                <p>{message.error.message}</p>
              </div>
            )}
            <fieldset className="account-profile-form" disabled={Boolean(busy)}>
              <label>
                Start from
                <select value={templateId} onChange={(e) => choose(e.target.value)}>
                  <option value="" disabled>
                    Blank email
                  </option>
                  {Boolean(mail?.templates.length) && (
                    <optgroup label="Agency templates">
                      {mail!.templates.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="Starters">
                    {AMS_EMAIL_STARTERS.map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </optgroup>
                </select>
              </label>
              {replacing && (
                <div className="email-outcome attention">
                  <p>This replaces the subject and message you have now.</p>
                  <div className="email-actions">
                    <button type="button" className="agency-button" onClick={() => choose(replacing)}>
                      Replace them
                    </button>
                    <button type="button" className="account-text-button" onClick={() => setReplacing(null)}>
                      Keep mine
                    </button>
                  </div>
                </div>
              )}
              <label>
                Policy term
                <select
                  value={fields.policyId}
                  onChange={(e) => change({ policyId: e.target.value })}
                >
                  <option value="">The account in general</option>
                  {policiesOf(book, account).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.data.number} · {p.data.carrier} · {dateLabel(p.data.effectiveDate)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                To
                <input
                  value={fields.to}
                  autoComplete="off"
                  inputMode="email"
                  placeholder="name@example.com, name@example.com"
                  onChange={(e) => change({ to: e.target.value })}
                />
              </label>
              {suggestions.length > 0 && (
                <div className="email-suggestions" aria-label="Addresses on record">
                  {suggestions.slice(0, 8).map((s) => (
                    <button
                      key={s.email}
                      type="button"
                      title={s.email}
                      onClick={() => change({ to: addAddress(fields.to, s.email) })}
                    >
                      Add {s.name}
                    </button>
                  ))}
                </div>
              )}
              <label>
                Cc
                <input
                  value={fields.cc}
                  autoComplete="off"
                  inputMode="email"
                  onChange={(e) => change({ cc: e.target.value })}
                />
              </label>
              <label>
                Subject
                <input
                  value={fields.subject}
                  maxLength={500}
                  onChange={(e) => change({ subject: e.target.value })}
                />
              </label>
              <label>
                Message
                <textarea
                  rows={11}
                  maxLength={18000}
                  value={fields.body}
                  onChange={(e) => change({ body: e.target.value })}
                />
              </label>
              <details className="email-more" open={attaching || undefined}>
                <summary>
                  <Paperclip size={14} /> Attachments from this account
                  {fields.documentIds.length ? ` (${fields.documentIds.length})` : ""}
                </summary>
                {documents.length ? (
                  <div className="email-documents">
                    {documents.map((d) => (
                      <label key={d.id} className="agency-email-consent">
                        <input
                          type="checkbox"
                          checked={fields.documentIds.includes(d.id)}
                          disabled={
                            !fields.documentIds.includes(d.id) &&
                            fields.documentIds.length >= 20
                          }
                          onChange={(e) =>
                            change({
                              documentIds: e.target.checked
                                ? [...fields.documentIds, d.id]
                                : fields.documentIds.filter((id) => id !== d.id),
                            })
                          }
                        />
                        <span>
                          {d.data.name}
                          <small>
                            {(d.data.bytes / 1024 / 1024).toFixed(1)} MB · added{" "}
                            {dateLabel(d.createdAt)}
                            {attachedAs(d.data).note && " · goes out as a JPEG copy"}
                          </small>
                        </span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="account-profile-help">
                    Upload a document to the account first, then attach it here.
                  </p>
                )}
              </details>
              {session.writableKinds.includes("tasks") && (
                <label>
                  Follow up on (optional)
                  <input
                    type="date"
                    min={today(session.timeZone)}
                    value={fields.followUpDate}
                    onChange={(e) => change({ followUpDate: e.target.value })}
                  />
                  <span className="account-profile-help">
                    Creates a task for you once the email is sent.
                  </span>
                </label>
              )}
              {manager && mail && (
                <details className="email-more">
                  <summary>Agency templates</summary>
                  <p className="account-profile-help">
                    Keep this subject and message for everyone to use. These fill in
                    from the record:{" "}
                    {Object.keys(AMS_EMAIL_FIELDS).map((k) => `{{${k}}}`).join(" ")}.
                    Anything else in double braces must be filled in before sending.
                  </p>
                  <label>
                    Template name
                    <input
                      value={templateName}
                      maxLength={120}
                      onChange={(e) => setTemplateName(e.target.value)}
                    />
                  </label>
                  <div className="email-actions">
                    <button
                      type="button"
                      className="agency-button"
                      disabled={!templateName.trim() || !fields.body.trim()}
                      onClick={() =>
                        void run("template", async () => {
                          const template = await post<AmsEmailTemplate>("/templates", {
                            id: crypto.randomUUID(),
                            expectedRevision: null,
                            name: templateName,
                            subject: fields.subject,
                            body: fields.body,
                          });
                          setMail({ ...mail, templates: [...mail.templates, template] });
                          setTemplateName("");
                          setNotice("Template saved for the agency.");
                        })
                      }
                    >
                      Save as template
                    </button>
                    {agencyTemplate && (
                      <button
                        type="button"
                        className="account-text-button"
                        onClick={() =>
                          void run("template", async () => {
                            await post(`/templates/${agencyTemplate.id}/remove`, {
                              expectedRevision: agencyTemplate.revision,
                            });
                            setMail({
                              ...mail,
                              templates: mail.templates.filter((t) => t.id !== agencyTemplate.id),
                            });
                            setTemplateId("");
                            setNotice("Template removed.");
                          })
                        }
                      >
                        Remove “{agencyTemplate.name}”
                      </button>
                    )}
                  </div>
                </details>
              )}
              {senders.length > 1 && (
                <label>
                  Send from
                  <select value={sender?.id} onChange={(e) => setSenderId(e.target.value)}>
                    {senders.map((s) => (
                      <option key={s.id} value={s.id}>{s.address}</option>
                    ))}
                  </select>
                </label>
              )}
            </fieldset>
            {mail && sender && (
              <Signature
                key={`${sender.id}:${sender.revision}`}
                sender={sender}
                changed={(next) =>
                  setMail({
                    ...mail,
                    senders: mail.senders.map((s) => (s.id === next.id ? next : s)),
                  })
                }
              />
            )}
            {mail && !sender && (
              <div className="email-outcome quiet">
                {mail.providers.length ? (
                  <>
                    <p>
                      Connect your own mailbox to send from here. This permission can
                      send email as you. It cannot read your mail. Your draft is saved
                      first.
                    </p>
                    <div className="email-actions">
                      {mail.providers.map((provider) => (
                        <button
                          key={provider}
                          type="button"
                          className="agency-button"
                          disabled={Boolean(busy)}
                          onClick={() => void connect(provider)}
                        >
                          <Mail size={15} /> Connect {mailProviderName(provider)}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p>
                    Sending from OpenAMS is not set up here. Download the draft and
                    send it from your mail program, then file the sent email on this
                    account.
                  </p>
                )}
              </div>
            )}
            <div className="email-actions">
              <button
                type="button"
                className="agency-button"
                disabled={Boolean(busy)}
                onClick={() =>
                  void run("download", async () => {
                    const draft = await saveIfNeeded();
                    const response = await fetch(
                      `/api/agency/outgoing-mail/${draft.id}/draft`,
                      { headers: workspaceHeaders(), cache: "no-store" },
                    );
                    if (!response.ok) {
                      const { message } = await response.json().catch(() => ({}));
                      throw new Error(message || "The draft could not be downloaded.");
                    }
                    saveCarrierFile(await response.blob(), "email-draft.eml");
                    setNotice("Draft downloaded. OpenAMS has not sent it.");
                  })
                }
              >
                <Download size={15} /> Download draft
              </button>
              {message && (
                <button
                  type="button"
                  className="account-text-button"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void run("discard", async () => {
                      await post(`/${message.id}/discard`, {
                        expectedRevision: message.revision,
                      });
                      close();
                    })
                  }
                >
                  Discard draft
                </button>
              )}
            </div>
            <footer className="agency-form-footer">
              {result ||
                (sender && problem && <p className="email-result">{problem}</p>)}
              <button
                type="button"
                className={`agency-button${sender ? "" : " primary"}`}
                disabled={Boolean(busy) || (!dirty && Boolean(message))}
                onClick={() =>
                  void run("save", async () => {
                    await save();
                    setNotice("Draft saved. Only you can see it.");
                  })
                }
              >
                {message && !dirty ? "Draft saved" : "Save draft"}
              </button>
              {sender && (
                <button
                  className="agency-button primary"
                  type="submit"
                  disabled={Boolean(busy) || Boolean(problem)}
                >
                  Review and send
                </button>
              )}
            </footer>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The author's unfinished email. Shown on every tab, so nothing unconfirmed is missed. */
export function UnfinishedEmail({
  account,
  version,
  open,
  saved,
}: {
  account: AmsRecord<"accounts">;
  /** Changes when the composer closes, to read the list again. */
  version: number;
  open: (draft: AmsOutgoingMessage) => void;
  saved: Saved;
}) {
  const [items, setItems] = useState<AmsOutgoingMessage[]>([]);
  const [error, setError] = useState("");
  const [again, setAgain] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<AmsOutgoingMail>("outgoing-mail", { signal: abort.signal })
      .then((value) => {
        setItems(value.items);
        setError("");
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(errorText(e));
      });
    return () => abort.abort();
  }, [account.id, version, again]);
  const sending = items.some((m) => m.status === "sending");
  useEffect(() => {
    if (!sending) return;
    const timer = window.setTimeout(() => setAgain((n) => n + 1), 15_000);
    return () => window.clearTimeout(timer);
  }, [sending, again]);
  const here = items.filter((m) => m.accountId === account.id);
  const elsewhere = items.filter(
    (m) => m.accountId !== account.id && m.status !== "draft",
  );
  if (error)
    return (
      <p className="account-detail-note" role="alert">
        Your unfinished email could not be loaded: {error}
      </p>
    );
  if (!here.length && !elsewhere.length) return null;
  return (
    <section className="account-section email-unfinished" aria-label="Your unfinished email">
      <div className="account-section-heading">
        <h2>
          Your unfinished email <span className="account-count">{here.length}</span>
        </h2>
      </div>
      <ul>
        {here.map((message) => (
          <li key={message.id}>
            {message.status === "draft" ? (
              <>
                <button className="account-text-button" onClick={() => open(message)}>
                  <Mail size={15} />
                  <strong>{message.subject || "(No subject)"}</strong>
                </button>
                <p>
                  Draft{message.to.length ? ` to ${message.to.join(", ")}` : ""}.{" "}
                  {emailState(message).detail}
                </p>
              </>
            ) : (
              <>
                <strong>{message.subject}</strong>
                <EmailOutcome
                  message={message}
                  saved={saved}
                  changed={() => setAgain((n) => n + 1)}
                />
              </>
            )}
          </li>
        ))}
        {elsewhere.map((message) => (
          <li key={message.id}>
            <a href={`#accounts/${message.accountId}`}>
              {emailState(message).label}: {message.subject}
            </a>
            <p>On another account.</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
