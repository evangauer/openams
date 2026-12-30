"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import {
  AmsCarrierSchema,
  CARRIER_TYPES,
  carrierKey,
  type AmsCarrierContact,
  type CarrierType,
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
import { useUnsaved } from "@/components/ui/question";
import { useAccountCommand } from "./account-command";
import { money, type AgencySession, type AmsRecord } from "./model";
import {
  carrierCommand,
  listed,
  parseRate,
  rateLabel,
  typeLabel,
  type Carrier,
  type DirectoryRow,
} from "./carrier-model";
import "./opportunities.css";
import "./carriers.css";

const count = (n: number, one: string, many = one + "s") =>
  `${n} ${n === 1 ? one : many}`;

export function CarrierEditor({
  row,
  name = "",
  session,
  saved,
  close,
}: {
  /** The entry to open, with what the book places under it. Omit to add one. */
  row?: DirectoryRow;
  /** A name to start a new entry with. */
  name?: string;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
  close: () => void;
}) {
  const record: Carrier | undefined = row?.record;
  const d = record?.data;
  const mutation = useAccountCommand((records) => {
    saved(records);
    close();
  });
  const writable =
    session.writableKinds.includes("carriers") && !record?.archivedAt;
  const manager = ["admin", "manager"].includes(session.actor.role);
  const locked = mutation.busy || mutation.uncertain;
  const [dirty, setDirty] = useState(false);
  const [aliases, setAliases] = useState((d?.aliases ?? []).join("\n"));
  const [kept, setKept] = useState("");
  const [contacts, setContacts] = useState<AmsCarrierContact[]>(
    d?.contacts ?? [],
  );
  const [problem, setProblem] = useState("");
  const [archiving, setArchiving] = useState(false);

  function contact(id: string, patch: Partial<AmsCarrierContact>) {
    setContacts(contacts.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    setDirty(true);
  }
  /** Keep the old name so policies and submissions saved under it still match. */
  function renamed(next: string) {
    if (!d || carrierKey(next) === carrierKey(d.name) || !carrierKey(next))
      return;
    const names = listed(aliases);
    if (names.some((n) => carrierKey(n) === carrierKey(d.name))) return;
    setAliases([...names, d.name].join("\n"));
    setKept(d.name);
  }
  function submit(form: FormData) {
    if (locked || !writable) return;
    const value = (key: string) => String(form.get(key) ?? "").trim();
    const rates = manager
      ? {
          newCommissionBps: parseRate(value("newCommission")),
          renewalCommissionBps: parseRate(value("renewalCommission")),
          commissionNotes: value("commissionNotes"),
        }
      : {
          newCommissionBps: d?.newCommissionBps ?? null,
          renewalCommissionBps: d?.renewalCommissionBps ?? null,
          commissionNotes: d?.commissionNotes ?? "",
        };
    if (
      Number.isNaN(rates.newCommissionBps) ||
      Number.isNaN(rates.renewalCommissionBps)
    ) {
      setProblem(
        "Enter each commission as a percent from 0 to 100, such as 12.5.",
      );
      return;
    }
    const name = value("name");
    const parsed = AmsCarrierSchema.safeParse({
      name,
      type: value("type"),
      // The entry's own name is never also one of its other names.
      aliases: listed(aliases).filter(
        (n) => carrierKey(n) !== carrierKey(name),
      ),
      naic: value("naic"),
      agencyCode: value("agencyCode"),
      lines: listed(String(form.get("lines") ?? "")),
      phone: value("phone"),
      website: value("website"),
      submissionEmail: value("submissionEmail"),
      portalUrl: value("portalUrl"),
      submissionNotes: value("submissionNotes"),
      ...rates,
      contacts: contacts.map((c) => ({
        ...c,
        name: c.name.trim(),
        email: c.email.trim(),
      })),
      notes: value("notes"),
    });
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      const field = String(issue.path[0] ?? "");
      setProblem(
        field === "aliases"
          ? "Keep other names to 20, each up to 500 characters."
          : field === "lines"
            ? "Keep lines to 60, each up to 500 characters."
            : field === "contacts"
              ? "Give each contact a name and a valid email, or leave the email blank."
              : field === "website" || field === "portalUrl"
                ? "Enter web addresses in full, starting with https://."
                : issue.message,
      );
      return;
    }
    setProblem("");
    void mutation.run(() =>
      carrierCommand(parsed.data, record, crypto.randomUUID()),
    );
  }
  function archive(reason: string) {
    if (!record || locked) return;
    void mutation.run(() => ({
      id: crypto.randomUUID(),
      kind: "carriers",
      action: "archive",
      recordId: record.id,
      expectedVersion: record.version,
      data: {},
      reason,
    }));
  }
  const { leave, question } = useUnsaved("Discard unsaved changes to this entry?", dirty, locked);
  const error = problem || mutation.error;
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) leave(close);
      }}
    >
      <DialogContent
        className="agency-dialog op-editor cd-editor"
        showClose={!locked}
        guard={false}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{d?.name || "Add a carrier or market"}</DialogTitle>
          <DialogDescription>
            {d
              ? `${typeLabel(d.type)}${
                  row
                    ? ` · ${count(row.activeTerms, "active term")}${row.activeTerms ? ` · ${money(row.premiumCents)}` : ""} · ${count(row.openMarkets, "open submission")}`
                    : ""
                }`
              : "Record where submissions go and who to call. Policies and submissions find this entry by its name."}
          </DialogDescription>
        </DialogHeader>
        <form
          onChange={() => setDirty(true)}
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            if (archiving) archive(String(form.get("archiveReason") ?? ""));
            else submit(form);
          }}
        >
          <DialogBody>
            {archiving ? (
              <div className="op-grid">
                <p className="agency-span op-hint">
                  Archiving takes this entry out of the directory and frees
                  its names. Policies and submissions keep the carrier name
                  they were saved with. Nothing is sent to the carrier.
                </p>
                <label className="agency-field agency-span">
                  <span>Reason for archiving</span>
                  <textarea
                    name="archiveReason"
                    rows={3}
                    maxLength={500}
                    required
                  />
                </label>
              </div>
            ) : (
              <fieldset disabled={locked || !writable}>
                <div className="op-grid">
                  <label className="agency-field">
                    <span>Name</span>
                    <input
                      name="name"
                      required
                      maxLength={500}
                      defaultValue={d?.name ?? name}
                      onBlur={(e) => renamed(e.target.value)}
                    />
                  </label>
                  <label className="agency-field">
                    <span>Type</span>
                    <select name="type" defaultValue={d?.type ?? "carrier"}>
                      {(Object.keys(CARRIER_TYPES) as CarrierType[]).map(
                        (key) => (
                          <option key={key} value={key}>
                            {CARRIER_TYPES[key]}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                  <label className="agency-field agency-span">
                    <span>Other names, one per line</span>
                    <textarea
                      rows={2}
                      value={aliases}
                      onChange={(e) => setAliases(e.target.value)}
                    />
                  </label>
                  <p className="agency-span op-hint">
                    {kept
                      ? `“${kept}” was added so records saved under the earlier name still match. Remove it if the earlier name was a mistake.`
                      : "Other spellings on policies, submissions and downloads. Capitals, punctuation and spacing are ignored."}
                  </p>
                  <label className="agency-field">
                    <span>NAIC number</span>
                    <input name="naic" maxLength={10} defaultValue={d?.naic} />
                  </label>
                  <label className="agency-field">
                    <span>Agency code</span>
                    <input
                      name="agencyCode"
                      maxLength={500}
                      defaultValue={d?.agencyCode}
                    />
                  </label>
                  <label className="agency-field agency-span">
                    <span>Lines written, one per line</span>
                    <textarea
                      name="lines"
                      rows={3}
                      defaultValue={(d?.lines ?? []).join("\n")}
                    />
                  </label>
                </div>
                <h3>Submissions</h3>
                <div className="op-grid">
                  <label className="agency-field">
                    <span>Submission email</span>
                    <input
                      type="email"
                      name="submissionEmail"
                      maxLength={254}
                      defaultValue={d?.submissionEmail}
                    />
                  </label>
                  <label className="agency-field">
                    <span>Portal address</span>
                    <input
                      type="url"
                      name="portalUrl"
                      maxLength={500}
                      placeholder="https://"
                      defaultValue={d?.portalUrl}
                    />
                  </label>
                  <label className="agency-field agency-span">
                    <span>How to submit</span>
                    <textarea
                      name="submissionNotes"
                      rows={2}
                      maxLength={2000}
                      defaultValue={d?.submissionNotes}
                      placeholder="Required forms, minimum premium, turnaround"
                    />
                  </label>
                </div>
                <section className="op-markets" aria-label="Contacts">
                <div className="op-heading">
                  <h3>
                    Contacts <small>{contacts.length}</small>
                  </h3>
                  {writable && contacts.length < 30 && (
                    <button
                      type="button"
                      className="agency-button"
                      onClick={() => {
                        setContacts([
                          ...contacts,
                          {
                            id: crypto.randomUUID(),
                            name: "",
                            role: "",
                            email: "",
                            phone: "",
                            notes: "",
                          },
                        ]);
                        setDirty(true);
                      }}
                    >
                      <Plus size={14} />
                      Add contact
                    </button>
                  )}
                </div>
                {contacts.map((c, index) => (
                  <fieldset
                    key={c.id}
                    className="op-market"
                    aria-label={`Contact ${index + 1}`}
                  >
                    <div className="op-heading">
                      <strong>{c.name || `Contact ${index + 1}`}</strong>
                      {writable && (
                        <button
                          type="button"
                          className="op-link"
                          onClick={() => {
                            setContacts(contacts.filter((x) => x.id !== c.id));
                            setDirty(true);
                          }}
                        >
                          <X size={13} />
                          Remove
                        </button>
                      )}
                    </div>
                    <div className="op-grid">
                      <label className="agency-field">
                        <span>Name</span>
                        <input
                          required
                          maxLength={500}
                          value={c.name}
                          onChange={(e) =>
                            contact(c.id, { name: e.target.value })
                          }
                        />
                      </label>
                      <label className="agency-field">
                        <span>Role</span>
                        <input
                          maxLength={500}
                          placeholder="Underwriter, marketing rep"
                          value={c.role}
                          onChange={(e) =>
                            contact(c.id, { role: e.target.value })
                          }
                        />
                      </label>
                      <label className="agency-field">
                        <span>Email</span>
                        <input
                          type="email"
                          maxLength={254}
                          value={c.email}
                          onChange={(e) =>
                            contact(c.id, { email: e.target.value })
                          }
                        />
                      </label>
                      <label className="agency-field">
                        <span>Phone</span>
                        <input
                          maxLength={40}
                          value={c.phone}
                          onChange={(e) =>
                            contact(c.id, { phone: e.target.value })
                          }
                        />
                      </label>
                      <label className="agency-field agency-span">
                        <span>Notes</span>
                        <input
                          maxLength={1000}
                          placeholder="Lines handled, territory, best time to call"
                          value={c.notes}
                          onChange={(e) =>
                            contact(c.id, { notes: e.target.value })
                          }
                        />
                      </label>
                    </div>
                  </fieldset>
                ))}
                </section>
                <h3>Commission</h3>
                <fieldset disabled={!manager}>
                  <div className="op-grid">
                    <label className="agency-field">
                      <span>New business (%)</span>
                      <input
                        name="newCommission"
                        inputMode="decimal"
                        maxLength={7}
                        defaultValue={rateLabel(
                          d?.newCommissionBps ?? null,
                        ).replace("%", "")}
                      />
                    </label>
                    <label className="agency-field">
                      <span>Renewal (%)</span>
                      <input
                        name="renewalCommission"
                        inputMode="decimal"
                        maxLength={7}
                        defaultValue={rateLabel(
                          d?.renewalCommissionBps ?? null,
                        ).replace("%", "")}
                      />
                    </label>
                    <label className="agency-field agency-span">
                      <span>Commission notes</span>
                      <input
                        name="commissionNotes"
                        maxLength={1000}
                        placeholder="Varies by line, contingency, fees"
                        defaultValue={d?.commissionNotes}
                      />
                    </label>
                  </div>
                </fieldset>
                <p className="op-hint">
                  {manager
                    ? "A reference for the team. Each policy term keeps its own commission rate, and these figures do not change it."
                    : "Set by an administrator or manager. Each policy term keeps its own commission rate."}
                </p>
                <h3>General</h3>
                <div className="op-grid">
                  <label className="agency-field">
                    <span>Main phone</span>
                    <input name="phone" maxLength={40} defaultValue={d?.phone} />
                  </label>
                  <label className="agency-field">
                    <span>Website</span>
                    <input
                      type="url"
                      name="website"
                      maxLength={500}
                      placeholder="https://"
                      defaultValue={d?.website}
                    />
                  </label>
                  <label className="agency-field agency-span">
                    <span>Notes</span>
                    <textarea
                      name="notes"
                      rows={3}
                      maxLength={10000}
                      defaultValue={d?.notes}
                      placeholder="Appetite, underwriting guidelines, appointment details"
                    />
                  </label>
                </div>
              </fieldset>
            )}
          </DialogBody>
          {error && (
            <p className="op-error" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            {mutation.uncertain ? (
              <button
                type="button"
                className="agency-button primary"
                disabled={mutation.busy}
                onClick={() => void mutation.retry()}
              >
                Retry same save
              </button>
            ) : archiving ? (
              <>
                <button
                  type="button"
                  className="agency-button quiet"
                  disabled={locked}
                  onClick={() => setArchiving(false)}
                >
                  Back
                </button>
                <button className="agency-button primary" disabled={locked}>
                  {mutation.busy ? "Archiving…" : "Archive entry"}
                </button>
              </>
            ) : (
              <>
                {record && writable && manager && !dirty && (
                  <button
                    type="button"
                    className="agency-button"
                    disabled={locked}
                    onClick={() => setArchiving(true)}
                  >
                    Archive
                  </button>
                )}
                <button
                  type="button"
                  className="agency-button quiet"
                  disabled={locked}
                  onClick={() => leave(close)}
                >
                  {writable ? "Cancel" : "Close"}
                </button>
                {writable && (
                  <button className="agency-button primary" disabled={locked}>
                    {mutation.busy
                      ? "Saving…"
                      : record
                        ? "Save changes"
                        : "Add to directory"}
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
