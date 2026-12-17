"use client";

import { useRef, useState, type FormEvent } from "react";
import {
  applicationTitle,
  applicationSources,
  type AmsCommandResult,
  type ApplicationMapping,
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
import { request, AgencyRequestError, type AmsRecord } from "./model";
import {
  ApplicationFields,
  Original,
  type Template,
} from "./application-fields";

type Props = {
  templates: Template[];
  saved: (records: AmsRecord[]) => void;
  close: (id?: string) => void;
};
function defaults(t: Template): ApplicationMapping[] {
  return t.data.fields.map((f) => ({
    source: f.protected ? "skip" : "manual",
    required: !!f.required && !f.protected,
  }));
}
export function ApplicationLibrary({ templates, saved, close }: Props) {
  const [mode, setMode] = useState<"list" | "upload" | "map" | "revoke">(
    templates.length ? "list" : "upload",
  );
  const [template, setTemplate] = useState<Template>();
  const [mapping, setMapping] = useState<ApplicationMapping[]>([]);
  const [dirty, setDirty] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const upload = useRef<{ query: string; file: File } | null>(null);
  const sending = useRef(false);
  const mutation = useAccountCommand((records) => {
    saved(records);
    const current = records[0] as Template;
    close(current.data.revokedAt ? undefined : current.id);
  });
  const busy = uploading || mutation.busy;
  const locked = busy || mutation.uncertain || retry;
  function open(t: Template, action: "map" | "revoke") {
    setTemplate(t);
    setMapping(defaults(t));
    setMode(action);
    setDirty(false);
    setError("");
  }
  function leave() {
    if (
      locked ||
      (dirty && !window.confirm("Discard unsaved template changes?"))
    )
      return;
    if (mode === "list" || !templates.length) close();
    else {
      setMode("list");
      setError("");
      setDirty(false);
    }
  }
  function update(index: number, changes: Partial<ApplicationMapping>) {
    setDirty(true);
    setMapping((prev) =>
      prev.map((current, i) =>
        i === index ? { ...current, ...changes } : current,
      ),
    );
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || busy) return;
    if (mutation.uncertain) {
      await mutation.retry();
      return;
    }
    const form = new FormData(event.currentTarget);
    if (mode === "upload") {
      if (!upload.current) {
        const file = form.get("file");
        if (
          !(file instanceof File) ||
          !file.size ||
          file.size > 5 * 1024 * 1024
        ) {
          setError("Select a blank PDF up to 5 MB.");
          return;
        }
        const query = new URLSearchParams({
          number: String(form.get("number")),
          edition: String(form.get("edition")),
          commandId: crypto.randomUUID(),
          authorized: String(form.get("authorized")),
        }).toString();
        upload.current = { query, file };
      }
      setError("");
      setUploading(true);
      sending.current = true;
      try {
        const result = await request<AmsCommandResult>(
          `application-templates?${upload.current.query}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: upload.current.file,
          },
        );
        upload.current = null;
        setRetry(false);
        saved(result.records);
        open(result.records[0] as Template, "map");
      } catch (e) {
        const uncertain =
          !(e instanceof AgencyRequestError) ||
          e.status >= 500 ||
          e.status === 408;
        if (!uncertain) upload.current = null;
        setRetry(uncertain);
        setError(
          e instanceof Error ? e.message : "Could not confirm the upload.",
        );
      } finally {
        sending.current = false;
        setUploading(false);
      }
      return;
    }
    if (!template || mode === "list") return;
    await mutation.run(() => ({
      id: crypto.randomUUID(),
      recordId: template.id,
      kind: "applicationtemplates",
      expectedVersion: template.version,
      action: mode === "map" ? "template.approve" : "template.revoke",
      data:
        mode === "map"
          ? {
              mapping,
              authorization: String(form.get("authorization")),
              confirmed: form.has("confirmed"),
            }
          : {},
      reason:
        mode === "map"
          ? "Reviewed the edition and field mapping."
          : String(form.get("reason")),
    }));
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
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            {
              {
                list: "Application templates",
                upload: "Add a blank form",
                map: "Map application fields",
                revoke: "Revoke this edition",
              }[mode]
            }
          </DialogTitle>
          <DialogDescription>
            {(mode === "map" || mode === "revoke") && template
              ? applicationTitle(template.data)
              : "Manage the agency’s authorized application PDFs."}
          </DialogDescription>
        </DialogHeader>
        <form key={mode} onSubmit={submit}>
          <DialogBody>
            <fieldset disabled={locked}>
              {mode === "list" && (
                <>
                  <p className="op-hint">
                    An approved edition keeps its original mapping. To replace
                    it, upload and review a new copy.
                  </p>
                  {templates.map((t) => (
                    <div key={t.id} className="af-row">
                      <div className="af-bar">
                        <strong>{applicationTitle(t.data)}</strong>
                        <small>
                          {t.data.revokedAt
                            ? "Revoked"
                            : t.data.approval
                              ? "Approved"
                              : "Needs mapping"}
                        </small>
                      </div>
                      <p className="op-hint">
                        {t.data.fields.length} fields · Fingerprint{" "}
                        {t.data.sha256.slice(0, 12)}
                      </p>
                      {!t.data.revokedAt && (
                        <div className="af-bar">
                          <Original template={t} />
                          {!t.data.approval && (
                            <button
                              type="button"
                              className="agency-button"
                              onClick={() => open(t, "map")}
                            >
                              Map fields
                            </button>
                          )}
                          <button
                            type="button"
                            className="agency-button quiet"
                            onClick={() => open(t, "revoke")}
                          >
                            Revoke
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </>
              )}
              {mode === "upload" && (
                <div onChange={() => setDirty(true)}>
                  <p className="op-hint">
                    Use a licensed blank PDF with text fields and checkboxes.
                    Scans, scripts, prefilled documents and digital signature
                    controls are unsupported. Up to 5 MB, 10 pages and 700
                    fields.
                  </p>
                  <div className="op-grid">
                    <label className="agency-field">
                      <span>Form number</span>
                      <input
                        name="number"
                        list="af-numbers"
                        required
                        placeholder="125"
                        maxLength={12}
                      />
                    </label>
                    <datalist id="af-numbers">
                      <option value="125">Applicant information</option>
                      <option value="126">General liability</option>
                      <option value="140">Property</option>
                      <option value="TEST">Practice form</option>
                    </datalist>
                    <label className="agency-field">
                      <span>Printed edition</span>
                      <input
                        required
                        name="edition"
                        placeholder="YYYY/MM"
                        maxLength={48}
                      />
                    </label>
                    <label className="agency-field agency-span">
                      <span>Blank PDF</span>
                      <input
                        type="file"
                        name="file"
                        required
                        accept="application/pdf,.pdf"
                      />
                    </label>
                  </div>
                  <label className="sp-check">
                    <input
                      name="authorized"
                      type="checkbox"
                      value="true"
                      required
                    />
                    I’m authorized to upload and use this blank form for this
                    agency.
                  </label>
                  <p className="op-hint">
                    For an original fictional practice form, enter TEST as the
                    form number. OpenAMS includes no licensed forms.
                  </p>
                </div>
              )}
              {mode === "map" && template && (
                <>
                  <div className="af-bar">
                    <Original template={template} />
                    <small>
                      {template.data.fields.length} fields ·{" "}
                      {
                        mapping.filter(
                          (m) => !["manual", "skip"].includes(m.source),
                        ).length
                      }{" "}
                      mapped
                    </small>
                  </div>
                  <p className="op-hint">
                    Check each field against the printed PDF. Map facts to reuse
                    across accounts. Leave signature and attestation fields
                    blank. Checkboxes always require manual review.
                  </p>
                  <ApplicationFields
                    fields={template.data.fields}
                    labels={(i) => mapping[i].label || ""}
                  >
                    {(i) => {
                      const f = template.data.fields[i],
                        m = mapping[i];
                      return (
                        <>
                          <strong>
                            Page {f.page} · {f.key}
                          </strong>
                          {f.protected ? (
                            <p className="op-hint">
                              Signature or read-only field · stays blank
                            </p>
                          ) : (
                            <>
                              <div className="af-pair">
                                <label className="agency-field">
                                  <span>Fill from</span>
                                  <select
                                    aria-label={`Source for ${f.key}`}
                                    value={m.source}
                                    onChange={(e) =>
                                      update(i, {
                                        source: e.target
                                          .value as ApplicationMapping["source"],
                                        ...(e.target.value === "skip" && {
                                          required: false,
                                        }),
                                      })
                                    }
                                  >
                                    {Object.entries(applicationSources)
                                      .filter(
                                        ([k]) =>
                                          (!f.checkbox ||
                                            k === "manual" ||
                                            k === "skip") &&
                                          (!f.required || k !== "skip"),
                                      )
                                      .map(([k, v]) => (
                                        <option key={k} value={k}>
                                          {v}
                                        </option>
                                      ))}
                                  </select>
                                </label>
                                <label className="agency-field">
                                  <span>Label for producers</span>
                                  <input
                                    aria-label={`Label for ${f.key}`}
                                    maxLength={100}
                                    placeholder={f.key}
                                    value={m.label || ""}
                                    onChange={(e) =>
                                      update(i, { label: e.target.value })
                                    }
                                  />
                                </label>
                              </div>
                              <label className="sp-check">
                                <input
                                  type="checkbox"
                                  checked={m.required}
                                  disabled={f.required || m.source === "skip"}
                                  onChange={(e) =>
                                    update(i, { required: e.target.checked })
                                  }
                                />
                                Required before review
                              </label>
                            </>
                          )}
                        </>
                      );
                    }}
                  </ApplicationFields>
                  <div className="sp-callout">
                    <label className="agency-field">
                      <span>Authorization reference</span>
                      <input
                        name="authorization"
                        required
                        maxLength={200}
                        placeholder="Agency license record or approval reference"
                        onChange={() => setDirty(true)}
                      />
                    </label>
                    <label className="sp-check">
                      <input name="confirmed" type="checkbox" required />I
                      checked this edition and its mappings against the blank
                      PDF and confirm our authority to use it.
                    </label>
                  </div>
                </>
              )}
              {mode === "revoke" && (
                <>
                  <p className="op-hint">
                    This stops new preparation and packet use. Filed copies
                    remain available.
                  </p>
                  <label className="agency-field">
                    <span>Reason for revocation</span>
                    <input
                      required
                      maxLength={500}
                      name="reason"
                      onChange={() => setDirty(true)}
                    />
                  </label>
                </>
              )}
            </fieldset>
          </DialogBody>
          {(error || mutation.error) && (
            <p className="op-error" role="alert">
              {error || mutation.error}
            </p>
          )}
          <DialogFooter>
            {!mutation.uncertain && !retry && (
              <button
                type="button"
                disabled={locked}
                className="agency-button quiet"
                onClick={leave}
              >
                {mode === "list" ? "Back to forms" : "Cancel"}
              </button>
            )}
            {mode === "list" ? (
              <button
                className="agency-button primary"
                type="button"
                onClick={() => setMode("upload")}
              >
                Add template
              </button>
            ) : (
              <button
                type="submit"
                className="agency-button primary"
                disabled={busy}
              >
                {busy
                  ? "Working…"
                  : mutation.uncertain || retry
                    ? "Retry same save"
                    : mode === "upload"
                      ? "Inspect PDF"
                      : mode === "map"
                        ? "Approve edition"
                        : "Revoke edition"}
              </button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
