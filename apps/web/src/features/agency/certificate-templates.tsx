"use client";
import { useRef, useState } from "react";
import { FileBadge, FilePlus2, Upload } from "lucide-react";
import {
  AMS_STANDARD_CERTIFICATE,
  certificateSources,
  type AmsCommandResult,
  type AmsRecord,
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
import { useReturnFocus } from "@/components/ui/focus";
import { FormError } from "@/components/ui/form-error";
import { useQuestion } from "@/components/ui/question";
import { useAccountCommand } from "./account-command";
import { ApplicationFields } from "./application-fields";
import {
  suggestMapping,
  templateMapping,
  type Form,
} from "./certificate-model";
import { SourcePicker } from "./form-source-picker";
import { useLeaveSheet, type LeaveSheet } from "./leave-sheet";
import {
  AgencyRequestError,
  request,
  type AgencySession,
  type Book,
} from "./model";
import "./certificate-builder.css";

const MAX_BYTES = 5 * 1024 * 1024;
const added = (records: AmsRecord[]) =>
  records.find((row) => row.kind === "certificatetemplates") as Form;
/** The answer never came back, so only the same request may be sent again. */
const unknown = (failure: unknown) =>
  !(failure instanceof AgencyRequestError) ||
  failure.status >= 500 ||
  failure.status === 408;

/**
 * The two ways to get a certificate form: the agency's own, or the one OpenAMS draws.
 * A certificate can't be made without one, so this also opens the first certificate.
 */
export function FormChoices({
  upload,
  added: chosen,
}: {
  upload: () => void;
  /** The form OpenAMS draws was added, and is ready to use. */
  added: (records: AmsRecord[], form: Form) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<string>(undefined);
  async function add() {
    if (busy) return;
    pending.current ||= crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      const { records } = await request<AmsCommandResult>(
        "certificate-templates/standard",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ commandId: pending.current }),
        },
      );
      chosen(records, added(records));
    } catch (failure) {
      if (!unknown(failure)) pending.current = undefined;
      setError(
        failure instanceof Error
          ? failure.message
          : "The form couldn’t be added. Try again.",
      );
      setBusy(false);
    }
  }
  return (
    <div className="cf-choices">
      <FormError message={error} />
      <section>
        <h3>Your own form</h3>
        <p>
          Upload the blank, fillable PDF your agency is licensed to use, such as your
          ACORD 25. You match its fields once, and every certificate after that fills
          itself in.
        </p>
        <button type="button" className="agency-button primary" onClick={upload}>
          <Upload size={15} aria-hidden="true" /> Upload a form
        </button>
      </section>
      <section>
        <h3>The OpenAMS form</h3>
        <p>
          A plain one-page certificate for up to six policies, ready to use. It isn’t an
          ACORD form. Some states, New York among them, and some certificate holders
          accept only approved or ACORD forms, so check before you rely on it.
        </p>
        <button
          type="button"
          className="agency-button"
          disabled={busy}
          onClick={() => void add()}
        >
          <FilePlus2 size={15} aria-hidden="true" />
          {busy ? "Adding…" : "Use this form"}
        </button>
      </section>
    </div>
  );
}

/** The blank forms an agency makes its certificates on. */
export function CertificateTemplates({
  book,
  session,
  saved,
  leaveSheet,
}: {
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[], announce?: boolean) => void;
  leaveSheet: LeaveSheet;
}) {
  const focus = useReturnFocus();
  const canManage = session.writableKinds.includes("certificatetemplates");
  const forms = [...((book.certificatetemplates || []) as Form[])].sort(
    (a, b) =>
      Number(Boolean(a.data.revokedAt)) - Number(Boolean(b.data.revokedAt)) ||
      b.createdAt.localeCompare(a.createdAt),
  );
  const inUse = forms.filter(({ data }) => !data.revokedAt);
  const standard = inUse.some(
    ({ data }) => data.edition === AMS_STANDARD_CERTIFICATE.edition,
  );
  const [open, setOpen] = useState<
    | { dialog: "add" | "upload" }
    | { dialog: "mapping" | "stop"; form: Form; fresh?: boolean }
  >();
  const close = () => setOpen(undefined);
  const upload = () => setOpen({ dialog: "upload" });
  const choices = (
    <FormChoices
      upload={upload}
      added={(records) => {
        saved(records);
        close();
      }}
    />
  );
  return (
    <section className="cf">
      <div className="cf-top">
        <p>
          The blank forms your certificates are made on. A form never changes once it’s
          here: a new edition is added as a form of its own.
        </p>
        {canManage && inUse.length > 0 && (
          <button
            type="button"
            className="agency-button primary"
            onClick={() => (standard ? upload() : setOpen({ dialog: "add" }))}
          >
            <FilePlus2 size={15} aria-hidden="true" /> Add a form
          </button>
        )}
      </div>
      {!inUse.length &&
        (canManage ? (
          choices
        ) : (
          <p className="cb-empty">
            Your agency hasn’t added a certificate form yet. An administrator or manager
            can add one here.
          </p>
        ))}
      {forms.length > 0 && (
        <ul className="cf-list">
          {forms.map((form) => {
            const { data } = form;
            const filled = templateMapping(data).filter(
              (source) => source !== "manual",
            ).length;
            return (
              <li key={form.id} data-off={data.revokedAt ? true : undefined}>
                <FileBadge size={22} aria-hidden="true" />
                <div>
                  <h3>
                    {data.name} <span>{data.edition}</span>
                  </h3>
                  <p>
                    {data.revokedAt
                      ? `No longer used: ${data.revocationReason}`
                      : data.mapping
                        ? `${filled} of ${data.fields.length} fields fill themselves in.`
                        : "Match its fields once, and every certificate on it starts filled in."}
                  </p>
                  <p>{data.authorization}</p>
                </div>
                {!data.revokedAt && (
                  <div className="cf-actions">
                    {canManage && (
                      <button
                        type="button"
                        className={`agency-button${data.mapping ? "" : " primary"}`}
                        onClick={() =>
                          setOpen({
                            dialog: "mapping",
                            form,
                            fresh: !data.mapping,
                          })
                        }
                      >
                        {data.mapping ? "What fills it" : "Match its fields"}
                      </button>
                    )}
                    <a
                      className="agency-button quiet"
                      href={`/api/agency/certificate-templates/${form.id}/content`}
                    >
                      Blank PDF
                    </a>
                    {canManage && (
                      <button
                        type="button"
                        className="agency-button quiet"
                        onClick={() => setOpen({ dialog: "stop", form })}
                      >
                        Stop using
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {open?.dialog === "add" && (
        <Dialog open onOpenChange={(next) => !next && close()}>
          <DialogContent className="agency-dialog op-editor sp-dialog cf-dialog" {...focus}>
            <DialogHeader>
              <DialogTitle>Add a form</DialogTitle>
              <DialogDescription>
                Certificates already made keep the form they were made on.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>{choices}</DialogBody>
          </DialogContent>
        </Dialog>
      )}
      {open?.dialog === "upload" && (
        <UploadForm
          close={close}
          done={(records) => {
            saved(records, false);
            setOpen({ dialog: "mapping", form: added(records), fresh: true });
          }}
        />
      )}
      {open?.dialog === "mapping" && (
        <TemplateMapping
          template={open.form}
          fresh={open.fresh}
          saved={saved}
          close={close}
          leaveSheet={leaveSheet}
        />
      )}
      {open?.dialog === "stop" && (
        <StopUsing form={open.form} saved={saved} close={close} />
      )}
    </section>
  );
}

/** "acord_25-2025-12.pdf" as a name to start from. */
const nameFrom = (file: string) =>
  file
    .replace(/\.pdf$/i, "")
    .replace(/[_\s]+/g, " ")
    .trim()
    .slice(0, 200);
function UploadForm({
  done,
  close,
}: {
  done: (records: AmsRecord[]) => void;
  close: () => void;
}) {
  const focus = useReturnFocus();
  const [file, setFile] = useState<File>();
  const [name, setName] = useState("");
  const [edition, setEdition] = useState("");
  const [authorization, setAuthorization] = useState("");
  const [authorized, setAuthorized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** The upload whose answer never came back. */
  const pending = useRef<{ query: string; file: File }>(undefined);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const locked = busy || unconfirmed;
  async function upload() {
    if (busy || !file || !authorized) return;
    if (file.size > MAX_BYTES) {
      setError("Choose a PDF under 5 MB.");
      return;
    }
    pending.current ||= {
      query: new URLSearchParams({
        commandId: crypto.randomUUID(),
        name,
        edition,
        authorization,
        authorized: "true",
      }).toString(),
      file,
    };
    setBusy(true);
    setError("");
    try {
      const { records } = await request<AmsCommandResult>(
        `certificate-templates?${pending.current.query}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: pending.current.file,
        },
      );
      done(records);
    } catch (failure) {
      const again = unknown(failure);
      if (!again) pending.current = undefined;
      setUnconfirmed(again);
      setError(
        again
          ? "The upload couldn’t be confirmed. Try again: it never adds the form twice."
          : (failure as Error).message,
      );
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !locked && close()}>
      <DialogContent
        className="agency-dialog op-editor sp-dialog cf-dialog cf-upload"
        showClose={!locked}
        {...focus}
      >
        <DialogHeader>
          <DialogTitle>Upload a form</DialogTitle>
          <DialogDescription>
            A blank PDF with fields that can be typed in.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void upload();
          }}
        >
          <DialogBody>
            <FormError message={error} />
            <fieldset disabled={locked}>
              <label className="agency-field">
                <span>Blank fillable PDF (up to 5 MB)</span>
                <input
                  type="file"
                  accept="application/pdf"
                  required
                  onChange={(event) => {
                    const chosen = event.target.files?.[0];
                    setFile(chosen);
                    if (chosen && !name) setName(nameFrom(chosen.name));
                  }}
                />
                <small>
                  Buttons, scripts, links and signature boxes are left out of the copy
                  we keep.
                </small>
              </label>
              <div className="cb-pair">
                <label className="agency-field">
                  <span>Form name</span>
                  <input
                    required
                    maxLength={200}
                    value={name}
                    placeholder="ACORD 25"
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <label className="agency-field">
                  <span>Edition</span>
                  <input
                    required
                    maxLength={200}
                    value={edition}
                    placeholder="2025/12"
                    onChange={(event) => setEdition(event.target.value)}
                  />
                  <small>Usually printed in a corner of the form.</small>
                </label>
              </div>
              <label className="agency-field">
                <span>Your license or permission to use it</span>
                <input
                  required
                  maxLength={200}
                  value={authorization}
                  placeholder="For example, your ACORD license"
                  onChange={(event) => setAuthorization(event.target.value)}
                />
              </label>
              <label className="cb-confirm">
                <input
                  type="checkbox"
                  required
                  checked={authorized}
                  onChange={(event) => setAuthorized(event.target.checked)}
                />
                <span>
                  This form is blank, and our agency has permission to use and reproduce
                  it.
                </span>
              </label>
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <button
              type="button"
              className="agency-button"
              disabled={locked}
              onClick={close}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="agency-button primary"
              disabled={busy || !file || !authorized}
            >
              {busy ? "Checking the PDF…" : unconfirmed ? "Try again" : "Upload form"}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const SHOWN = { all: "All", filled: "Filled in", manual: "Typed by hand" };
/** Says once what fills each field of a form, for every certificate after it. */
function TemplateMapping({
  template,
  fresh,
  saved,
  close,
  leaveSheet,
}: {
  template: Form;
  /** Nobody has checked what fills it yet, so it starts from a guess. */
  fresh?: boolean;
  saved: (records: AmsRecord[]) => void;
  close: () => void;
  leaveSheet: LeaveSheet;
}) {
  const focus = useReturnFocus();
  const { fields, name, edition } = template.data;
  const [mapping, setMapping] = useState(() => suggestMapping(template.data));
  const [shown, setShown] = useState<keyof typeof SHOWN>("all");
  const [dirty, setDirty] = useState(false);
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  const filled = mapping.filter((source) => source !== "manual").length;
  const { ask, question } = useQuestion(
    "Discard the changes to what fills this form?",
    close,
  );
  useLeaveSheet(leaveSheet, dirty, locked, ask);
  function leave() {
    if (dirty && !locked) ask({});
    else if (!locked) close();
  }
  async function save() {
    const done = mutation.uncertain
      ? await mutation.retry()
      : await mutation.run(() => ({
          id: crypto.randomUUID(),
          kind: "certificatetemplates",
          action: "template.map",
          recordId: template.id,
          expectedVersion: template.version,
          data: { mapping },
          reason: "Reviewed what fills each field.",
        }));
    if (done) close();
  }
  const link = (path: string, label: string, props?: object) => (
    <a
      className="sp-original"
      href={`/api/agency/certificate-templates/${template.id}/${path}`}
      {...props}
    >
      {label}
    </a>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && leave()}>
      <DialogContent
        className="agency-dialog op-editor sp-dialog cf-dialog"
        showClose={!locked}
        guard={false}
        onPointerDownOutside={(event) => event.preventDefault()}
        {...focus}
      >
        <DialogHeader>
          <DialogTitle>What fills this form</DialogTitle>
          <DialogDescription>
            {name} · {edition}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogBody>
            {fresh && filled > 0 && (
              <div className="sp-warning" role="status">
                <strong>
                  We matched {filled} of {fields.length} fields by their names in the
                  PDF.
                </strong>
                <p>
                  Those names can be wrong. Open the numbered copy beside this list and
                  check each one before you save.
                </p>
              </div>
            )}
            <div className="af-bar">
              {link("numbered", "Open the numbered copy", {
                target: "_blank",
                rel: "noreferrer",
              })}
              <small>
                {filled} of {fields.length} filled in
              </small>
            </div>
            <p className="op-hint">
              The numbered copy shows where each field prints. Checkboxes and signatures
              are always left to a person, and every certificate is read before it’s
              issued.
            </p>
            <div className="af-filter" role="group" aria-label="Fields to show">
              {Object.entries(SHOWN).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={shown === key}
                  onClick={() => setShown(key as typeof shown)}
                >
                  {label}
                </button>
              ))}
            </div>
            <fieldset disabled={locked}>
              <ApplicationFields
                fields={fields.map(({ pdfKey }) => ({ key: pdfKey }))}
                labels={(i) => `${i + 1} ${fields[i].section} ${fields[i].label}`}
                show={(i) =>
                  shown === "all" ||
                  (mapping[i] === "manual") === (shown === "manual")
                }
              >
                {(i) => {
                  const label =
                    fields[i].section === "Form fields"
                      ? fields[i].label
                      : `${fields[i].section} · ${fields[i].label}`;
                  return (
                    <>
                      <strong>
                        <span className="cf-number">{i + 1}</span>
                        {label}
                      </strong>
                      {fields[i].type === "checkbox" ? (
                        <p className="op-hint">Checkbox, ticked by a person</p>
                      ) : (
                        <SourcePicker
                          field={label}
                          sources={certificateSources}
                          fixed={{ manual: "Typed by hand" }}
                          value={mapping[i]}
                          change={(source) => {
                            setDirty(true);
                            setMapping(mapping.with(i, source));
                          }}
                        />
                      )}
                    </>
                  );
                }}
              </ApplicationFields>
            </fieldset>
          </DialogBody>
          {mutation.error && (
            <p role="alert" className="op-error">
              {mutation.error}
            </p>
          )}
          <DialogFooter>
            <button
              type="button"
              className="agency-button"
              disabled={locked}
              onClick={leave}
            >
              {fresh ? "Do this later" : "Cancel"}
            </button>
            <button
              type="submit"
              className="agency-button primary"
              disabled={mutation.busy}
            >
              {mutation.busy
                ? "Saving…"
                : mutation.uncertain
                  ? "Try the same save again"
                  : fresh
                    ? "I checked these. Save"
                    : "Save"}
            </button>
          </DialogFooter>
        </form>
        {question}
      </DialogContent>
    </Dialog>
  );
}

function StopUsing({
  form,
  saved,
  close,
}: {
  form: Form;
  saved: (records: AmsRecord[]) => void;
  close: () => void;
}) {
  const focus = useReturnFocus();
  const [reason, setReason] = useState("");
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  async function stop() {
    const done = mutation.uncertain
      ? await mutation.retry()
      : await mutation.run(() => ({
          id: crypto.randomUUID(),
          kind: "certificatetemplates",
          action: "template.revoke",
          recordId: form.id,
          expectedVersion: form.version,
          reason,
          data: {},
        }));
    if (done) close();
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !locked && close()}>
      <DialogContent
        className="agency-dialog op-editor sp-dialog cf-dialog"
        showClose={!locked}
        {...focus}
      >
        <DialogHeader>
          <DialogTitle>Stop using this form?</DialogTitle>
          <DialogDescription>
            {form.data.name} · {form.data.edition}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void stop();
          }}
        >
          <DialogBody>
            <FormError message={mutation.error} />
            <p className="cf-lead">
              Nobody can make a new certificate on it, and clients can’t make copies of
              ones already on it. Certificates you issued stay as they are.
            </p>
            <label className="agency-field">
              <span>Reason</span>
              <input
                required
                maxLength={2000}
                value={reason}
                disabled={locked}
                placeholder="For example, a new edition replaced it"
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          </DialogBody>
          <DialogFooter>
            <button
              type="button"
              className="agency-button"
              disabled={locked}
              onClick={close}
            >
              Keep using it
            </button>
            <button
              type="submit"
              className="agency-button primary"
              disabled={mutation.busy || !reason.trim()}
            >
              {mutation.busy
                ? "Saving…"
                : mutation.uncertain
                  ? "Try the same save again"
                  : "Stop using it"}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
