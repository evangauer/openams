"use client";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  ExternalLink,
  MessageSquare,
  Plus,
} from "lucide-react";
import type { AmsCommandResult, AmsRecord } from "@openams/contracts";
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
import { AddressFields } from "./address-fields";
import { workspaceRecord } from "./agency-profile";
import { Unlisted } from "./application-editor";
import { ApplicationFields } from "./application-fields";
import {
  builtFields,
  certificateEmail,
  chosenPolicies,
  currentHolder,
  draftProblem,
  forAnotherHolder,
  handFields,
  holderChoices,
  isSigner,
  openFields,
  policiesInForce,
  requestOf,
  rowBoxes,
  startDraft,
  templateMapping,
  usableForms,
  withoutOverrides,
  withPolicies,
  type Certificate,
  type CertificateDraft,
  type CertificateStart,
} from "./certificate-model";
import { FormChoices } from "./certificate-templates";
import { accountItems } from "./contents-model";
import {
  AgencyRequestError,
  dateLabel,
  findAccount,
  request,
  requestFile,
  today,
  type AgencySession,
  type Book,
} from "./model";
import type { SentEmail } from "./email-model";
import { useLeaveSheet, type LeaveSheet } from "./leave-sheet";
import { Picker } from "./picker";
import { WriteEmail } from "./write-email";
import "./certificate-builder.css";

const json = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** The finished PDF as a person read it. Saving keeps exactly this. */
type Checked = Pick<
  ReturnType<typeof builtFields>,
  "unlisted" | "unprinted" | "unshown"
> & {
  /** What is saved, apart from the choice between a draft and an issued certificate. */
  body: object;
  holderName: string;
  /** Policies on it that are set to cancel. */
  cancelling: AmsRecord<"policies">[];
};

/**
 * Makes one certificate: who it is for, what it shows, the finished PDF to read, and its
 * issuance. Nothing is saved before the last step, and nothing is ever sent from here
 * without a separate choice.
 */
export function CertificateBuilder({
  start,
  book,
  session,
  saved,
  refresh,
  close,
  navigate,
  recordOnly,
  leaveSheet,
}: {
  start: CertificateStart;
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[], announce?: boolean) => void;
  /** Reads the agency's records again and hands them over once they are here. */
  refresh: (loaded: (book: Book) => void) => Promise<void>;
  close: () => void;
  navigate: (page: string) => void;
  /** Tracks a certificate that is made somewhere else, with what was entered so far. */
  recordOnly: (entered: ReturnType<typeof requestOf>) => void;
  leaveSheet: LeaveSheet;
}) {
  const id = useId();
  const day = today(session.timeZone);
  const forms = usableForms(book);
  /** The request or draft on file this finishes. The next certificate has none. */
  const [record, setRecord] = useState(start.record);
  const [entered, setDraft] = useState(() => startDraft(start, book, day));
  const draft = currentHolder(entered, book);
  const focus = useReturnFocus();
  const [step, setStep] = useState<"details" | "review" | "done">("details");
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState("");
  const [checked, setChecked] = useState<Checked>();
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState<"preview" | "draft" | "issue" | "refresh">();
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  /** The save whose answer never came back. Only the same one may be sent again. */
  const [unconfirmed, setUnconfirmed] = useState<"draft" | "issue">();
  const [issued, setIssued] = useState<Certificate>();
  const [every, setEvery] = useState(false);
  const [asked, setAsked] = useState(start.asked);
  const pending = useRef<string>(undefined);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => () => URL.revokeObjectURL(preview), [preview]);
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [step]);

  const account = findAccount(book, draft.accountId);
  const template = forms.find((row) => row.id === draft.templateId);
  const chosen = chosenPolicies(book, draft.policyIds);
  const built =
    template &&
    account &&
    builtFields(draft, template.data, {
      account: account.data,
      workspace: workspaceRecord(book)?.data,
      agency: session.workspaceName,
      policies: chosen,
      items: accountItems(book, draft.accountId),
      date: day,
    });
  const open = template ? openFields(template.data, chosen.length) : [];
  const holders = useMemo(
    () => holderChoices(book, draft.accountId),
    [book, draft.accountId],
  );
  const locked = Boolean(busy || unconfirmed);
  const unsaved = dirty && step !== "done";
  const { ask, question } = useQuestion(
    "Discard this certificate? Nothing has been saved.",
    close,
  );

  useLeaveSheet(leaveSheet, unsaved, locked, ask);

  function change(next: Partial<CertificateDraft>) {
    setDraft((before) => ({ ...currentHolder(before, book), ...next }));
    setDirty(true);
    setError("");
  }
  const type = (key: string, value: string | boolean) =>
    change({ typed: { ...draft.typed, [key]: value } });
  function leave() {
    if (unsaved && !locked) ask({});
    else if (!locked) close();
  }
  function choosePolicies(policyIds: string[]) {
    setDraft((before) => withPolicies(before, template?.data, policyIds));
    setDirty(true);
    setError("");
  }
  function mark(policyId: string, label: string, on: boolean) {
    const others = (draft.marks[policyId] ?? []).filter((row) => row !== label);
    change({
      marks: { ...draft.marks, [policyId]: on ? [...others, label] : others },
    });
  }
  const failed = (failure: unknown) => {
    setStale(
      failure instanceof AgencyRequestError &&
        ["certificate_sources_changed", "stale_record", "sources_unavailable"].includes(
          failure.code,
        ),
    );
    setError(failure instanceof Error ? failure.message : "That didn’t work. Try again.");
  };

  async function review() {
    const problem = draftProblem(draft);
    if (problem) {
      setError(problem);
      return;
    }
    if (!template || !account || !built || busy) return;
    const { fields, typed, ...notes } = built;
    const next: Checked = {
      ...notes,
      holderName: draft.holderName.trim(),
      cancelling: chosen.filter(({ data }) => data.cancellationDate),
      body: {
        ...(record && {
          certificate: { id: record.id, version: record.version },
        }),
        request: {
          ...requestOf(draft),
          accountId: account.id,
          policyIds: chosen.map((policy) => policy.id),
          ownerId: record
            ? record.data.ownerId
            : session.members.some(
                  (member) =>
                    member.id === session.actor.userId && member.active,
                )
              ? session.actor.userId
              : null,
          requestedDate: record?.data.requestedDate ?? day,
        },
        templateId: template.id,
        accountVersion: account.version,
        policyVersions: chosen.map(({ id, version }) => ({ id, version })),
        fields,
        typed,
      },
    };
    setBusy("preview");
    setError("");
    setStale(false);
    try {
      const pdf = await requestFile(
        `certificate-templates/${template.id}/preview`,
        json({ fields }),
      );
      setPreview(
        URL.createObjectURL(new Blob([pdf], { type: "application/pdf" })),
      );
      setChecked(next);
      setReviewed(false);
      setStep("review");
    } catch (failure) {
      failed(failure);
    } finally {
      setBusy(undefined);
    }
  }
  async function save(kind: "draft" | "issue") {
    if (busy || !checked || (kind === "issue" && !reviewed)) return;
    pending.current ??= JSON.stringify({
      commandId: crypto.randomUUID(),
      ...checked.body,
      ...(kind === "issue" && { reviewed: true }),
    });
    setBusy(kind);
    setError("");
    setStale(false);
    try {
      const { records } = await request<AmsCommandResult>("certificates/make", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: pending.current,
      });
      pending.current = undefined;
      setUnconfirmed(undefined);
      saved(records, kind === "draft");
      if (kind === "draft") close();
      else {
        setIssued(
          records.findLast((row) => row.kind === "certificates") as Certificate,
        );
        setStep("done");
      }
    } catch (failure) {
      const unknown =
        !(failure instanceof AgencyRequestError) ||
        failure.status >= 500 ||
        failure.status === 408;
      if (!unknown) pending.current = undefined;
      setUnconfirmed(unknown ? kind : undefined);
      if (unknown)
        setError(
          "The save couldn’t be confirmed. Try again: it picks up where it stopped and never makes a second certificate.",
        );
      else failed(failure);
    } finally {
      setBusy(undefined);
    }
  }
  /** Reads the agency's records again and goes back to check them. */
  async function reload() {
    setBusy("refresh");
    let latest: Book | undefined;
    await refresh((next) => {
      latest = next;
    });
    setBusy(undefined);
    if (!latest) {
      setError("The latest details couldn’t be loaded. Try again.");
      return;
    }
    const onFile = (latest.certificates as Certificate[] | undefined)?.find(
      ({ id }) => id === record?.id,
    );
    if (onFile && onFile.version !== record?.version) {
      // Someone else saved this draft, so theirs is the one to go on from.
      setRecord(onFile);
      setDraft(startDraft({ record: onFile }, latest, day));
      setDirty(false);
    } else setDraft((before) => withoutOverrides(before, template?.data));
    setStale(false);
    setError("");
    setStep("details");
  }
  /** Another holder: nothing that was said for this one carries over. */
  function another() {
    const { name = "", legalName = "", dba = "" } = account?.data ?? {};
    setDraft(forAnotherHolder(draft, template?.data, [name, legalName, dba]));
    setRecord(undefined);
    setAsked(undefined);
    setIssued(undefined);
    setDirty(false);
    setStep("details");
  }

  const problems = (
    <FormError message={error}>
      {stale && (
        <button type="button" disabled={Boolean(busy)} onClick={() => void reload()}>
          {busy === "refresh" ? "Loading…" : "Load the latest details"}
        </button>
      )}
    </FormError>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && leave()}>
      <DialogContent
        data-brand="openams"
        className="agency-dialog op-editor sp-dialog cb"
        data-step={step}
        guard={false}
        showClose={!locked}
        onPointerDownOutside={(event) => dirty && event.preventDefault()}
        {...focus}
      >
        <DialogHeader>
          <DialogTitle>
            {step === "done"
              ? "Certificate issued"
              : step === "review"
                ? "Check the certificate"
                : record
                  ? "Finish certificate"
                  : "New certificate"}
          </DialogTitle>
          <DialogDescription>
            {account
              ? `For ${account.data.legalName || account.data.name}`
              : "Shows someone else what a client is insured for."}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (step === "details") void review();
          }}
        >
          <DialogBody ref={body}>
            {!forms.length ? (
              session.writableKinds.includes("certificatetemplates") ? (
                <>
                  <p className="cf-lead">
                    Choose the form your certificates are made on. You can add others
                    later.
                  </p>
                  <FormChoices
                    upload={() => {
                      close();
                      navigate("certificatetemplates");
                    }}
                    added={(records, form) => {
                      saved(records, false);
                      setDraft((now) => ({ ...now, templateId: form.id }));
                    }}
                  />
                </>
              ) : (
                <p className="cb-empty">
                  Your agency hasn’t added a certificate form yet. An administrator or
                  manager can add one under Certificates, on the Certificate templates
                  tab.
                </p>
              )
            ) : step === "details" ? (
              <>
                {problems}
                <fieldset disabled={locked} className="cb-details">
                  {asked && (
                    <div className="cb-asked">
                      <strong>What was asked for</strong>
                      <p>{asked}</p>
                    </div>
                  )}
                  {!start.record && !start.accountId && (
                    <section>
                      <h3 id={`${id}-client`}>Client</h3>
                      <Picker
                        id={`${id}-account`}
                        labelledBy={`${id}-client`}
                        label="Clients"
                        placeholder="Choose a client"
                        value={draft.accountId || null}
                        required
                        options={((book.accounts || []) as AmsRecord<"accounts">[])
                          .filter((row) => !row.data.consolidation)
                          .map((row) => ({
                            id: row.id,
                            label: row.data.name,
                            detail: [row.data.address.city, row.data.address.state]
                              .filter(Boolean)
                              .join(", "),
                            keywords: `${row.data.legalName} ${row.data.dba}`,
                          }))
                          .sort((a, b) => a.label.localeCompare(b.label))}
                        onChange={(accountId) => {
                          setDraft({
                            ...startDraft(
                              { accountId: accountId || "", initial: start.initial },
                              book,
                              day,
                            ),
                            templateId: draft.templateId,
                          });
                          setDirty(true);
                          setError("");
                        }}
                      />
                    </section>
                  )}
                  {account && (
                    <Policies
                      offered={[
                        ...new Map(
                          [
                            ...policiesInForce(book, draft.accountId, day),
                            ...chosen,
                          ].map((policy) => [policy.id, policy]),
                        ).values(),
                      ]}
                      inForce={policiesInForce(book, draft.accountId, day)}
                      draft={draft}
                      boxes={(policyId) => {
                        const place = chosen.findIndex((row) => row.id === policyId);
                        return template && place >= 0
                          ? rowBoxes(template.data, place).map((box) => box.label)
                          : [];
                      }}
                      choose={choosePolicies}
                      mark={mark}
                    />
                  )}
                  {account && (
                    <HolderFields
                      id={id}
                      choices={holders}
                      draft={draft}
                      change={change}
                    />
                  )}
                  {account && template && built && (
                    <section>
                      <h3>What it says</h3>
                      <label className="agency-field">
                        <span>
                          Description of operations, locations and vehicles (optional)
                        </span>
                        <textarea
                          rows={3}
                          maxLength={4000}
                          value={draft.description}
                          placeholder="The job, the location, or the wording the holder asked for"
                          onChange={(event) =>
                            change({ description: event.target.value })
                          }
                        />
                      </label>
                      {forms.length > 1 && (
                        <label className="agency-field">
                          <span>Form</span>
                          <select
                            value={draft.templateId}
                            onChange={(event) =>
                              change({ templateId: event.target.value, typed: {} })
                            }
                          >
                            {forms.map((row) => (
                              <option key={row.id} value={row.id}>
                                {row.data.name} · {row.data.edition}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      {!template.data.mapping && (
                        <p className="cb-note">
                          Nobody has matched this form’s fields to your records yet, so
                          most of it has to be typed. An administrator or manager can
                          match them once, on the Certificate templates tab.
                        </p>
                      )}
                      {handFields(template.data).length <= 4 &&
                        handFields(template.data).map((field) => (
                          <OneField
                            key={field.pdfKey}
                            field={field}
                            value={built.fields[field.pdfKey]}
                            type={type}
                            me={session.actor.name}
                          />
                        ))}
                      {!workspaceRecord(book)?.data.address?.line1 &&
                        templateMapping(template.data).some((source) =>
                          source.startsWith("agency."),
                        ) && (
                          <p className="cb-note">
                            Your agency’s mailing address isn’t on file, so it won’t
                            print. An administrator can add it under Settings.
                          </p>
                        )}
                      <button
                        type="button"
                        className="cb-link"
                        aria-expanded={every}
                        onClick={() => setEvery(!every)}
                      >
                        {every ? "Hide the form’s fields" : "Change any field on the form"}
                        {handFields(template.data).length > 4 &&
                          ` (${handFields(template.data).length} are filled in by hand)`}
                      </button>
                      {every && (
                        <ApplicationFields
                          fields={open.map(({ pdfKey }) => ({ key: pdfKey }))}
                          labels={(index) =>
                            `${open[index].section} ${open[index].label}`
                          }
                        >
                          {(index) => {
                            const field = open[index];
                            return (
                              <OneField
                                field={field}
                                value={built.fields[field.pdfKey]}
                                type={type}
                                me={session.actor.name}
                                section
                                undo={
                                  field.pdfKey in draft.typed
                                    ? () => {
                                        const { [field.pdfKey]: _, ...typed } =
                                          draft.typed;
                                        change({ typed });
                                      }
                                    : undefined
                                }
                              />
                            );
                          }}
                        </ApplicationFields>
                      )}
                    </section>
                  )}
                </fieldset>
              </>
            ) : step === "review" ? (
              <>
                {problems}
                {checked && <Warnings {...checked} />}
                {navigator.pdfViewerEnabled && (
                  <iframe
                    className="cb-pdf"
                    title="The finished certificate"
                    src={`${preview}#toolbar=0&navpanes=0&view=FitH`}
                  />
                )}
                <p className="cb-open">
                  <a
                    className="agency-button"
                    href={preview}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={14} aria-hidden="true" /> Open the PDF
                  </a>
                  <span>Nothing is saved yet.</span>
                </p>
                <label className="cb-confirm">
                  <input
                    type="checkbox"
                    checked={reviewed}
                    disabled={locked}
                    onChange={(event) => setReviewed(event.target.checked)}
                  />
                  <span>
                    I read this certificate and checked it against the policies. What
                    it says is what they provide, and I have the authority to issue it.
                  </span>
                </label>
              </>
            ) : (
              issued && (
                <Issued
                  certificate={issued}
                  book={book}
                  session={session}
                  saved={saved}
                  another={another}
                  answer={
                    start.portalRequestId
                      ? () => navigate(`portal/inbox/${start.portalRequestId}`)
                      : undefined
                  }
                />
              )
            )}
          </DialogBody>
          <DialogFooter>
            {step === "review" ? (
              <>
                <button
                  type="button"
                  className="agency-button cb-back"
                  disabled={locked}
                  onClick={() => {
                    setError("");
                    setStep("details");
                  }}
                >
                  <ArrowLeft size={15} aria-hidden="true" /> Back
                </button>
                {unconfirmed !== "issue" && (
                  <button
                    type="button"
                    className="agency-button"
                    disabled={Boolean(busy)}
                    onClick={() => void save("draft")}
                  >
                    {busy === "draft"
                      ? "Saving…"
                      : unconfirmed
                        ? "Try again"
                        : "Save as draft"}
                  </button>
                )}
                {unconfirmed !== "draft" && (
                  <button
                    type="button"
                    className="agency-button primary"
                    disabled={Boolean(busy) || !reviewed}
                    onClick={() => void save("issue")}
                  >
                    {busy === "issue"
                      ? "Issuing…"
                      : unconfirmed
                        ? "Try again"
                        : "Issue certificate"}
                  </button>
                )}
              </>
            ) : step === "done" ? (
              <button type="button" className="agency-button primary" onClick={close}>
                Done
              </button>
            ) : (
              <>
                {!record && (
                  <button
                    type="button"
                    className="cb-link cb-elsewhere"
                    disabled={locked}
                    onClick={() => recordOnly(requestOf(draft))}
                  >
                    Made somewhere else? Record it here
                  </button>
                )}
                <button
                  type="button"
                  className="agency-button"
                  disabled={locked}
                  onClick={leave}
                >
                  Cancel
                </button>
                {forms.length > 0 && (
                  <button
                    type="submit"
                    className="agency-button primary"
                    disabled={locked || !account}
                  >
                    {busy === "preview" ? "Making the PDF…" : "See the certificate"}
                    {busy !== "preview" && <ArrowRight size={15} aria-hidden="true" />}
                  </button>
                )}
              </>
            )}
          </DialogFooter>
        </form>
        {question}
      </DialogContent>
    </Dialog>
  );
}

function Policies({
  offered,
  inForce,
  draft,
  boxes,
  choose,
  mark,
}: {
  offered: AmsRecord<"policies">[];
  inForce: AmsRecord<"policies">[];
  draft: CertificateDraft;
  boxes: (policyId: string) => string[];
  choose: (policyIds: string[]) => void;
  mark: (policyId: string, label: string, on: boolean) => void;
}) {
  const { policyIds, marks } = draft;
  return (
    <section>
      <div className="cb-heading">
        <h3>Policies to show</h3>
        {inForce.length > 1 && policyIds.length < inForce.length && (
          <button
            type="button"
            className="cb-link"
            onClick={() => choose(inForce.map((policy) => policy.id))}
          >
            Select all
          </button>
        )}
      </div>
      {!offered.length ? (
        <p className="cb-empty">
          This client has no policies in force. A certificate shows issued coverage, so
          record the policy as issued first. Drafts and past terms can’t be shown.
        </p>
      ) : (
        <ul className="cb-policies">
          {offered.map(({ id, data }) => {
            const on = policyIds.includes(id);
            const notes = inForce.some((policy) => policy.id === id)
              ? [
                  data.cancellationDate &&
                    `Set to cancel ${dateLabel(data.cancellationDate)}`,
                  !data.coverages.length && "No limits on file, so none will print",
                ]
              : ["Not in force today"];
            return (
              <li key={id} data-on={on || undefined}>
                <label>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(event) =>
                      choose(
                        event.target.checked
                          ? [...policyIds, id]
                          : policyIds.filter((row) => row !== id),
                      )
                    }
                  />
                  <span>
                    <strong>{data.line}</strong>
                    <small>
                      {data.number} · {data.carrier}
                    </small>
                    <small>
                      {dateLabel(data.effectiveDate)} to {dateLabel(data.expirationDate)}
                    </small>
                    {notes.map((note) => note && <em key={note}>{note}</em>)}
                  </span>
                </label>
                {on && boxes(id).length > 0 && (
                  <div className="cb-marks">
                    {boxes(id).map((label) => (
                      <label key={label}>
                        <input
                          type="checkbox"
                          checked={marks[id]?.includes(label) ?? false}
                          onChange={(event) => mark(id, label, event.target.checked)}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {policyIds.some((id) => boxes(id).length) && (
        <p className="cb-note">
          Tick a box only if the policy or an endorsement already provides it.
        </p>
      )}
    </section>
  );
}

function HolderFields({
  id,
  choices,
  draft,
  change,
}: {
  id: string;
  choices: ReturnType<typeof holderChoices>;
  draft: CertificateDraft;
  change: (next: Partial<CertificateDraft>) => void;
}) {
  return (
    <section>
      <h3 id={`${id}-holder`}>Who it is for</h3>
      {choices.length > 0 && (
        <Picker
          id={`${id}-holders`}
          labelledBy={`${id}-holder`}
          label="Holders"
          placeholder="Choose a holder from before, or enter one below"
          value={null}
          options={choices}
          onChange={(key) => {
            const choice = choices.find((row) => row.id === key);
            if (choice) change(choice.holder);
          }}
        />
      )}
      <div className="cb-pair">
        <label className="agency-field">
          <span>Certificate holder</span>
          <input
            required
            maxLength={500}
            value={draft.holderName}
            placeholder="The company or person asking for proof"
            // A saved holder's own details would replace what is typed here.
            onChange={(event) =>
              change({ holderName: event.target.value, holderId: null })
            }
          />
        </label>
        <label className="agency-field">
          <span>Email (optional)</span>
          <input
            type="email"
            maxLength={254}
            value={draft.holderEmail}
            onChange={(event) =>
              change({ holderEmail: event.target.value, holderId: null })
            }
          />
        </label>
      </div>
      <div className="agency-field">
        <span>Mailing address</span>
        <AddressFields
          label="Holder"
          value={draft.holderAddress}
          set={(address) =>
            change({
              holderAddress: address as CertificateDraft["holderAddress"],
              holderId: null,
            })
          }
        />
      </div>
    </section>
  );
}

type FormField = AmsRecord<"certificatetemplates">["data"]["fields"][number];
/** One field of the form, as it will print. */
function OneField({
  field,
  value,
  type,
  me,
  section,
  undo,
}: {
  field: FormField;
  value: string | boolean;
  type: (key: string, value: string | boolean) => void;
  me: string;
  /** Says which part of the form it is in, where fields from all parts are listed. */
  section?: boolean;
  undo?: () => void;
}) {
  const name =
    section && field.section !== "Form fields"
      ? `${field.section} · ${field.label}`
      : field.label;
  if (field.type === "checkbox")
    return (
      <label className="cb-check">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => type(field.pdfKey, event.target.checked)}
        />
        {name}
      </label>
    );
  const signer = isSigner(field);
  return (
    <div className="cb-field">
      <label className="agency-field">
        <span>{name}</span>
        {field.multiline ? (
          <textarea
            rows={3}
            maxLength={field.maxLength}
            value={String(value)}
            onChange={(event) => type(field.pdfKey, event.target.value)}
          />
        ) : (
          <input
            maxLength={field.maxLength}
            value={String(value)}
            placeholder={signer ? "The person signing for your agency" : undefined}
            onChange={(event) => type(field.pdfKey, event.target.value)}
          />
        )}
      </label>
      {signer && !value && (
        <button
          type="button"
          className="cb-link"
          onClick={() => type(field.pdfKey, me.slice(0, field.maxLength))}
        >
          Sign as {me}
        </button>
      )}
      {undo && (
        <button type="button" className="cb-link" onClick={undo}>
          Undo my change
        </button>
      )}
    </div>
  );
}

/** What to know before reading the PDF: what isn't on it, and what is about to end. */
function Warnings({
  unlisted,
  unprinted,
  unshown,
  cancelling,
  holderName,
}: Checked) {
  return (
    <>
      {cancelling.length > 0 && (
        <Warning
          title={
            cancelling.length === 1
              ? "One policy is set to cancel"
              : `${cancelling.length} policies are set to cancel`
          }
        >
          {cancelling.map(({ id, data }) => (
            <p key={id}>
              {data.line} · {data.number} · {dateLabel(data.cancellationDate!)}
            </p>
          ))}
          <p>The certificate shows the whole term and doesn’t say so.</p>
        </Warning>
      )}
      <Unlisted rows={unlisted} />
      {unprinted.length > 0 && (
        <Warning
          title={
            unprinted.length === 1
              ? "One policy isn’t on this form"
              : `${unprinted.length} policies aren’t on this form`
          }
        >
          {unprinted.map((policy) => (
            <p key={policy.number}>
              {policy.line} · {policy.number}
            </p>
          ))}
          <p>
            Go back to type them in on the form itself, take them off, or use another
            form.
          </p>
        </Warning>
      )}
      {unshown.includes("holder") && (
        <Warning title={`The form doesn’t name ${holderName}`}>
          <p>
            None of its fields is matched to the holder. Go back and type their name and
            address on the form itself.
          </p>
        </Warning>
      )}
      {unshown.includes("description") && (
        <Warning title="Your description isn’t on the form">
          <p>
            None of its fields is matched to it. Go back and type it on the form itself,
            or use another form.
          </p>
        </Warning>
      )}
    </>
  );
}
const Warning = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="sp-warning" role="status">
    <strong>{title}</strong>
    {children}
  </div>
);

/** What can be done with a certificate once it is issued. Each is its own choice. */
function Issued({
  certificate,
  book,
  session,
  saved,
  another,
  answer,
}: {
  certificate: Certificate;
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[], announce?: boolean) => void;
  another: () => void;
  /** Goes back to the portal request this certificate was made for. */
  answer?: () => void;
}) {
  const { data } = certificate;
  const account = findAccount(book, data.accountId);
  const client = account?.data.name ?? "the client";
  const [email, setEmail] = useState<SentEmail>();
  const [shared, setShared] = useState(false);
  return (
    <div className="cb-done">
      <p className="cb-issued" role="status">
        <Check size={18} aria-hidden="true" />
        <span>
          <strong>{data.holderName}</strong>
          Issued and saved to {client}’s records.{" "}
          {email &&
            `Emailed to ${email.to}. Record its delivery on the certificate. `}
          {shared && `${client} can download it in their portal.`}
          {!email && !shared && "It hasn’t been sent to anyone."}
        </span>
      </p>
      <div className="cb-actions">
        <a
          className="agency-button primary"
          href={`/api/agency/documents/${data.documentId}/content`}
          download
        >
          <Download size={15} aria-hidden="true" /> Download PDF
        </a>
        <WriteEmail
          className="agency-button"
          label="Email it"
          accountId={data.accountId}
          book={book}
          session={session}
          filed={(records) => saved(records, false)}
          sent={setEmail}
          start={() => ({
            to: data.holderEmail,
            documentId: data.documentId!,
            ...certificateEmail(
              certificate,
              account?.data.legalName || account?.data.name || "",
            ),
          })}
        />
        <button type="button" className="agency-button" onClick={another}>
          <Plus size={15} aria-hidden="true" /> Same policies, another holder
        </button>
      </div>
      {session.portalEnabled && (
        <section className="cb-portal">
          <h3>Client portal</h3>
          <PortalChoice
            path={`portal/documents/${data.documentId}/share`}
            body={{ shared: true }}
            title={`Let ${client} download it`}
            text="It joins the past certificates in their portal."
            action="Share"
            done="Shared"
            chosen={() => setShared(true)}
          />
          {["admin", "manager"].includes(session.actor.role) ? (
            <PortalChoice
              path={`portal/certificates/${certificate.id}/self-service`}
              body={{ enabled: true }}
              title={`Let ${client} make copies for other holders`}
              text="Only the holder and the date can change. Copies stop when a policy on it changes, ends or is set to cancel."
              action="Allow"
              done="Allowed"
            />
          ) : (
            <p className="cb-note">
              An administrator or manager can let {client} make copies for other holders.
            </p>
          )}
          {answer && (
            <button type="button" className="agency-button" onClick={answer}>
              <MessageSquare size={15} aria-hidden="true" /> Answer their request
            </button>
          )}
        </section>
      )}
    </div>
  );
}
function PortalChoice({
  path,
  body,
  title,
  text,
  action,
  done,
  chosen,
}: {
  path: string;
  body: Record<string, boolean>;
  title: string;
  text: string;
  action: string;
  done: string;
  chosen?: () => void;
}) {
  const [state, setState] = useState<"ready" | "busy" | "done">("ready");
  const [error, setError] = useState("");
  return (
    <div className="cb-choice">
      <span>
        <strong>{title}</strong>
        <small>{text}</small>
        {error && <small role="alert">{error}</small>}
      </span>
      <button
        type="button"
        className="agency-button"
        disabled={state === "busy"}
        // Still in reach once done, so the keyboard keeps its place.
        aria-disabled={state === "done"}
        onClick={() => {
          if (state === "done") return;
          setState("busy");
          setError("");
          request(path, json(body)).then(
            () => {
              setState("done");
              chosen?.();
            },
            (failure: unknown) => {
              setState("ready");
              setError(
                failure instanceof Error
                  ? failure.message
                  : "That didn’t work. Try again.",
              );
            },
          );
        }}
      >
        {state === "done" && <Check size={15} aria-hidden="true" />}
        {state === "done" ? done : state === "busy" ? "Saving…" : action}
      </button>
    </div>
  );
}
