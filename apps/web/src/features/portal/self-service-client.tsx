"use client";
// What a client can get without waiting: a certificate for a new holder, and ID cards.
import { useState } from "react";
import { ArrowRight, Check, Download, FileBadge, IdCard } from "lucide-react";
import type {
  PortalCertificateOffer,
  PortalIdCardOffer,
} from "@openams/contracts";
import {
  api,
  date,
  download,
  downloadIdCards,
  type NewRequest,
  type PortalSnapshot,
} from "./api";
import { Drawer } from "./primitives";

/** Certificates this client can issue right now. */
export const readyCertificates = (data: PortalSnapshot) =>
  (data.certificates ?? []).filter((offer) => !offer.unavailable);
/** Policies with ID cards this client can download right now. */
export const readyIdCards = (data: PortalSnapshot) =>
  (data.idCards ?? []).filter((offer) => !offer.unavailable);

export function CertificateIssuer({
  offers,
  onClose,
  request,
  issued,
}: {
  offers: PortalCertificateOffer[];
  onClose: () => void;
  /** Hands over to an ordinary request when the client needs different wording. */
  request: (input: NewRequest) => void;
  issued: () => void;
}) {
  const [certificateId, setCertificateId] = useState(offers[0].id);
  const [commandId, setCommandId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{
    documentId: string;
    name: string;
    holder: string;
  } | null>(null);
  const offer = offers.find((o) => o.id === certificateId) ?? offers[0];
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) || "");
    setBusy(true);
    setError("");
    try {
      const copy = await api<{ documentId: string; name: string }>(
        `/api/portal/certificates/${offer.id}/copy`,
        {
          id: commandId,
          holderName: text("holderName"),
          line1: text("line1"),
          line2: text("line2"),
          city: text("city"),
          state: text("state"),
          postalCode: text("postalCode"),
        },
      );
      setResult({ ...copy, holder: text("holderName") });
      issued();
      await download(copy.documentId, false, copy.name).catch(() => {
        /* The button below downloads it again. */
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const differentWording = () => {
    onClose();
    request({ kind: "certificate" });
  };
  if (result)
    return (
      <Drawer
        title="Your certificate is ready"
        description={`Issued to ${result.holder}`}
        onClose={onClose}
      >
        <div className="cp-drawer-body">
          <span className="cp-big-icon">
            <Check size={30} />
          </span>
          <p>
            Send it to {result.holder} whenever you are ready. It is saved in
            your Documents, and your agency has a record of it.
          </p>
          {error && (
            <p className="cp-error" role="alert">
              {error}
            </p>
          )}
          <button
            className="cp-button cp-primary"
            onClick={() =>
              void download(result.documentId, false, result.name).catch(
                (e: Error) => setError(e.message),
              )
            }
          >
            <Download size={17} />
            Download certificate
          </button>
          <button
            className="cp-button"
            onClick={() => {
              setResult(null);
              setCommandId(crypto.randomUUID());
            }}
          >
            Issue another
          </button>
        </div>
      </Drawer>
    );
  return (
    <Drawer
      title="Get a certificate"
      description="Proof of insurance for a new holder, ready in seconds."
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="cp-drawer-form"
        onSubmit={(event) => void submit(event)}
        onChange={() => setCommandId(crypto.randomUUID())}
      >
        <div className="cp-drawer-body">
          {offers.length > 1 ? (
            <label>
              Coverage to show
              <select
                value={offer.id}
                onChange={(e) => setCertificateId(e.target.value)}
              >
                {offers.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.coverage}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="cp-offer">
              <FileBadge size={22} />
              <div>
                <strong>{offer.coverage}</strong>
                <span>Reviewed by your agency {date(offer.issuedAt)}</span>
              </div>
            </div>
          )}
          <label>
            Certificate holder
            <input
              name="holderName"
              required
              minLength={2}
              maxLength={200}
              autoComplete="off"
              placeholder="Business or person asking for proof"
            />
          </label>
          <label>
            Street address
            <input name="line1" required maxLength={200} autoComplete="off" />
          </label>
          <label>
            Suite or floor
            <input name="line2" maxLength={200} autoComplete="off" />
          </label>
          <div className="cp-form-row cp-form-row-address">
            <label>
              City
              <input name="city" required maxLength={100} autoComplete="off" />
            </label>
            <label>
              State
              <input
                name="state"
                required
                pattern="[A-Za-z]{2}"
                maxLength={2}
                placeholder="NY"
                autoComplete="off"
                title="Two-letter state"
              />
            </label>
            <label>
              ZIP
              <input
                name="postalCode"
                required
                minLength={3}
                maxLength={12}
                inputMode="numeric"
                autoComplete="off"
              />
            </label>
          </div>
          <div className="cp-callout">
            This issues the certificate your agency reviewed, made out to this
            holder. Nothing else on it changes. Need an additional insured, a
            waiver or special wording?{" "}
            <button
              type="button"
              className="cp-text-button"
              onClick={differentWording}
            >
              Ask your team instead
            </button>
          </div>
          {error && (
            <p className="cp-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer>
          <button
            className="cp-button"
            type="button"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button className="cp-button cp-primary" disabled={busy}>
            {busy ? "Issuing…" : "Issue certificate"}
            <ArrowRight size={17} />
          </button>
        </footer>
      </form>
    </Drawer>
  );
}

export const idCardFile = (offer: PortalIdCardOffer) =>
  `ID cards ${offer.number}.pdf`;
export function IdCardPicker({
  offers,
  onClose,
}: {
  offers: PortalIdCardOffer[];
  onClose: () => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  return (
    <Drawer
      title="Get an ID card"
      description="Current cards for the vehicles on your policy."
      onClose={onClose}
    >
      <div className="cp-drawer-body">
        {offers.map((offer) => (
          <div className="cp-offer" key={offer.policyId}>
            <IdCard size={22} />
            <div>
              <strong>{offer.line}</strong>
              <span>
                {offer.carrier} · {offer.number} · {offer.vehicles}{" "}
                {offer.vehicles === 1 ? "vehicle" : "vehicles"}
              </span>
            </div>
            <button
              className="cp-button"
              disabled={Boolean(busy)}
              aria-label={`Download ID cards for ${offer.line} ${offer.number}`}
              onClick={() => {
                setBusy(offer.policyId);
                setError("");
                void downloadIdCards(offer.policyId, idCardFile(offer))
                  .catch((e: Error) => setError(e.message))
                  .finally(() => setBusy(""));
              }}
            >
              <Download size={16} />
              {busy === offer.policyId ? "Preparing…" : "Download"}
            </button>
          </div>
        ))}
        {error && (
          <p className="cp-error" role="alert">
            {error}
          </p>
        )}
        <p className="cp-muted">
          Cards come from your agency's record of the policy. If a vehicle is
          missing, send your team a request.
        </p>
      </div>
    </Drawer>
  );
}
