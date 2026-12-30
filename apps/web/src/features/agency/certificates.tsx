"use client";
import { useState } from "react";
import type { AmsRecord } from "@openams/contracts";
import {
  findAccount,
  today,
  dateLabel,
  type Book,
  type AgencySession,
} from "./model";
import { certificateEmail, policiesInForce } from "./certificate-model";
import { useAccountCommand } from "./account-command";
import { WriteEmail } from "./write-email";

type Certificate = AmsRecord<"certificates">;

/** A moment as a date and time field shows it on this device. */
const localTime = (iso: string) => {
  const at = new Date(iso);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 19);
};

export function CertificateServicing({
  record,
  book,
  session,
  saved,
  edit,
  open,
}: {
  record: Certificate;
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
  edit: (intent: import("./editor").EditIntent) => void;
  open: (record: AmsRecord) => void;
}) {
  const canWrite = session.writableKinds.includes("certificates");
  const account = findAccount(book, record.data.accountId);
  const holder = record.data.holderEmail || record.data.holderName;
  const [recipient, setRecipient] = useState(holder);
  const [method, setMethod] = useState("email");
  const [evidence, setEvidence] = useState("");
  const [deliveredAt, setDeliveredAt] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const mutation = useAccountCommand(saved);
  async function delivery(event: React.FormEvent) {
    event.preventDefault();
    if (!deliveredAt) return;
    if (
      await mutation.run(() => ({
        id: crypto.randomUUID(),
        action: "certificate.deliver",
        kind: "certificates",
        recordId: record.id,
        expectedVersion: record.version,
        reason: "Staff recorded delivery",
        data: {
          recipient,
          method,
          evidence,
          deliveredAt: new Date(deliveredAt).toISOString(),
          confirmed,
          completeService,
          serviceVersion: service?.version,
        },
      }))
    ) {
      setRecipient(holder);
      setEvidence("");
      setConfirmed(false);
      setCompleteService(false);
    }
  }
  const service = book.services?.find((s) => s.id === record.data.serviceId) as
    | AmsRecord<"services">
    | undefined;
  const [completeService, setCompleteService] = useState(false);
  const related = (book.certificates || []) as Certificate[];
  const previous = related.find(
    (c) => c.id === record.data.previousCertificateId,
  );
  /** Its policies as they are today: a certificate for a new holder shows current terms. */
  const current = policiesInForce(
    book,
    record.data.accountId,
    today(session.timeZone),
  );
  return (
    <section className="agency-certificate-service">
      {service && (
        <p>
          Service request:{" "}
          <button className="agency-button quiet" onClick={() => open(service)}>
            {service.data.title} · {service.data.status}
          </button>
        </p>
      )}
      {record.data.previousCertificateId && (
        <p>
          The previous certificate is retained. Reissue reason:{" "}
          {record.data.reissueReason}{" "}
          {previous && (
            <button
              className="agency-button quiet"
              onClick={() => open(previous)}
            >
              View previous certificate
            </button>
          )}
        </p>
      )}
      {related
        .filter((c) => c.data.previousCertificateId === record.id)
        .map((c) => (
          <button
            key={c.id}
            className="agency-button quiet"
            onClick={() => open(c)}
          >
            Open reissue request · {c.data.status}
          </button>
        ))}
      {canWrite && ["issued", "void"].includes(record.data.status) && (
        <button
          className="agency-button"
          onClick={() =>
            edit({
              kind: "certificates",
              record,
              action: "certificate.reissue",
              accountId: record.data.accountId,
              initial: {
                policyIds: [],
                requestedDate: today(session.timeZone),
              },
            })
          }
        >
          Create renewal / reissue request
        </button>
      )}
      {canWrite && record.data.status === "issued" && current.length > 0 && (
        <button
          className="agency-button"
          onClick={() =>
            edit({
              kind: "certificates",
              accountId: record.data.accountId,
              initial: {
                policyIds: current
                  .filter(({ id }) => record.data.policyIds.includes(id))
                  .map(({ id }) => id),
              },
            })
          }
        >
          New certificate for another holder
        </button>
      )}
      {record.data.status === "issued" && (
        <>
          <h3>Delivery</h3>
          <p>
            Send the issued PDF, then record its delivery below. An email your
            mailbox accepted can still bounce.
          </p>
          <div className="email-actions">
            {canWrite && record.data.documentId && (
              <WriteEmail
                className="agency-button primary"
                label="Email certificate"
                accountId={record.data.accountId}
                book={book}
                session={session}
                filed={saved}
                start={() => ({
                  to: record.data.holderEmail,
                  documentId: record.data.documentId!,
                  ...certificateEmail(
                    record,
                    account?.data.legalName || account?.data.name || "",
                  ),
                })}
                sent={(email) => {
                  setRecipient(email.to.slice(0, 200));
                  setMethod("email");
                  setEvidence(email.reference);
                  setDeliveredAt(localTime(email.at));
                  setConfirmed(false);
                }}
              />
            )}
            {record.data.holderEmail && (
              <a
                className="agency-button"
                href={`/api/agency/certificates/${record.id}/email-draft`}
              >
                Download email draft with PDF
              </a>
            )}
          </div>
          {canWrite && (
            <form onSubmit={delivery}>
              <fieldset
                disabled={mutation.busy || mutation.uncertain}
                className="agency-form-grid"
              >
                <label className="agency-field">
                  <span>Recipient</span>
                  <input
                    required
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                    maxLength={200}
                  />
                </label>
                <label className="agency-field">
                  <span>Delivery channel</span>
                  <select
                    value={method}
                    onChange={(e) => setMethod(e.target.value)}
                  >
                    <option value="email">Email</option>
                    <option value="portal">Recipient portal</option>
                    <option value="mail">Mail</option>
                    <option value="in_person">In person</option>
                  </select>
                </label>
                <label className="agency-field">
                  <span>Delivered at (your local time)</span>
                  <input
                    type="datetime-local"
                    step="1"
                    required
                    value={deliveredAt}
                    onChange={(e) => setDeliveredAt(e.target.value)}
                  />
                </label>
                <label className="agency-field">
                  <span>Delivery evidence / reference</span>
                  <textarea
                    required
                    maxLength={1000}
                    value={evidence}
                    onChange={(e) => setEvidence(e.target.value)}
                    placeholder="Sent-message ID, portal receipt, or handover reference"
                  />
                </label>
                {service && service.data.status !== "completed" && (
                  <label className="agency-checkbox agency-span">
                    <input
                      type="checkbox"
                      checked={completeService}
                      onChange={(e) => setCompleteService(e.target.checked)}
                    />
                    Also complete “{service.data.title}” and attach this issued
                    PDF to its resolution.
                  </label>
                )}
                <label className="agency-checkbox agency-span">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    required
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  I confirm this certificate was delivered and have recorded
                  the supporting reference.
                </label>
              </fieldset>
              <button
                className="agency-button"
                disabled={mutation.busy || !confirmed}
              >
                {mutation.uncertain
                  ? "Retry same delivery record"
                  : "Record delivery"}
              </button>
            </form>
          )}
        </>
      )}
      {mutation.error && (
        <p role="alert" className="agency-form-error">
          {mutation.error}
        </p>
      )}
      {record.data.deliveries.length > 0 && (
        <>
          <h3>Delivery history</h3>
          <ul>
            {record.data.deliveries.map((d) => (
              <li key={d.id}>
                {d.recipient} · {d.method} · {dateLabel(d.deliveredAt)}
                <br />
                {d.evidence}
                <br />
                <small>
                  Recorded by{" "}
                  {session.members.find((m) => m.id === d.recordedBy)?.name ||
                    d.recordedBy}
                  ; staff-attested delivery.
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
