"use client";
// What a client can get without waiting: a certificate for a new holder, and ID cards.
import { useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Download,
  FileBadge,
  IdCard,
  Share,
} from "lucide-react";
import type {
  PortalCertificateOffer,
  PortalIdCardOffer,
} from "@openams/contracts";
import { typedIn } from "@/components/ui/typed";
import {
  api,
  canSend,
  date,
  download,
  downloadIdCards,
  send,
  type Holder,
  type NewRequest,
  type PortalIssuedCertificate,
  type PortalSnapshot,
} from "./api";
import { Drawer } from "./primitives";

/** Certificates this client can issue right now. */
export const readyCertificates = (data: PortalSnapshot) =>
  (data.certificates ?? []).filter((offer) => !offer.unavailable);
/** Policies with ID cards this client can download right now. */
export const readyIdCards = (data: PortalSnapshot) =>
  (data.idCards ?? []).filter((offer) => !offer.unavailable);

/** Whether two certificates show the same lines, in whatever order they list them. */
const sameLines = (a: { coverage: string }, b: { coverage: string }) => {
  const lines = ({ coverage }: { coverage: string }) =>
    coverage.split(", ").sort().join();
  return lines(a) === lines(b);
};
/** What to start from: the one that says the same as the certificate being made again. */
export function firstOffer(
  offers: PortalCertificateOffer[],
  from?: PortalIssuedCertificate,
) {
  if (!from) return offers[0];
  const alike = offers.filter((offer) => sameLines(offer, from));
  return (
    offers.find(({ id }) => id === from.offerId) ??
    (alike.length === 1 ? alike[0] : undefined) ??
    // Other coverage or wording is the client's to choose, unless there is only one.
    (offers.length === 1 ? offers[0] : undefined)
  );
}
/** Tells apart two that show the same coverage, by who each was first made for. */
export const offerNote = (
  offer: PortalCertificateOffer,
  offers: PortalCertificateOffer[],
) =>
  offers.some((other) => other !== offer && sameLines(other, offer))
    ? `Worded like the one for ${offer.holderName}, reviewed ${date(offer.issuedAt)}`
    : `Reviewed by your agency ${date(offer.issuedAt)}`;

/** Hands what was typed so far to the agency, which makes the certificate instead. */
export const requestFor = ({
  holderName,
  ...holderAddress
}: { holderName: string } & Holder["holderAddress"]): NewRequest => ({
  kind: "certificate",
  holder:
    holderName || Object.values(holderAddress).some(Boolean)
      ? { holderName, holderAddress }
      : undefined,
});

export function CertificateIssuer({
  offers,
  from,
  onClose,
  request,
  issued,
}: {
  /** None once the agency stops offering copies, which can happen while this is open. */
  offers: PortalCertificateOffer[];
  /** One from before, to make again for the same holder. */
  from?: PortalIssuedCertificate;
  onClose: () => void;
  /** Hands over to an ordinary request when the client needs different wording. */
  request: (input: NewRequest) => void;
  issued: () => void;
}) {
  const [certificateId, setCertificateId] = useState(
    () => firstOffer(offers, from)?.id,
  );
  const [commandId, setCommandId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{
    documentId: string;
    name: string;
    holder: string;
  } | null>(null);
  const offer = offers.find((o) => o.id === certificateId);
  const [before, setBefore] = useState(from);
  const form = useRef<HTMLFormElement>(null);
  /** The holder as the fields say it now. */
  const entered = () => {
    const values = new FormData(form.current!);
    const text = (name: string) => String(values.get(name) || "").trim();
    return {
      holderName: text("holderName"),
      line1: text("line1"),
      line2: text("line2"),
      city: text("city"),
      state: text("state"),
      postalCode: text("postalCode"),
    };
  };
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!offer) return;
    const details = entered();
    setBusy(true);
    setError("");
    try {
      const copy = await api<{ documentId: string; name: string }>(
        `/api/portal/certificates/${offer.id}/copy`,
        { id: commandId, ...details },
      );
      setResult({ ...copy, holder: details.holderName });
      issued();
      // Where it would open in place of this page, it waits for a tap.
      if (!canSend())
        await download(copy.documentId, false, copy.name).catch(() => {
          /* The button below downloads it again. */
        });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const askTeam = () => {
    const input = { ...requestFor(entered()), typed: typedIn(form.current!) };
    onClose();
    request(input);
  };
  /** Hands over the finished file, or says why it couldn't. */
  const get = (file: Promise<void>) => {
    setBusy(true);
    setError("");
    void file
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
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
            Send it to {result.holder} whenever you are ready. It is saved under
            Certificates, and your agency has a record of it.
          </p>
          {error && (
            <p className="cp-error" role="alert">
              {error}
            </p>
          )}
          {canSend() ? (
            <>
              <button
                className="cp-button cp-primary"
                disabled={busy}
                onClick={() => get(send(result.documentId, result.name))}
              >
                <Share size={17} />
                {busy ? "Preparing…" : "Send or save"}
              </button>
              <button
                className="cp-button"
                disabled={busy}
                onClick={() =>
                  get(download(result.documentId, false, result.name))
                }
              >
                <FileBadge size={17} />
                View certificate
              </button>
            </>
          ) : (
            <button
              className="cp-button cp-primary"
              disabled={busy}
              onClick={() =>
                get(download(result.documentId, false, result.name))
              }
            >
              <Download size={17} />
              {busy ? "Preparing…" : "Download certificate"}
            </button>
          )}
          <button
            className="cp-button"
            disabled={busy}
            onClick={() => {
              setResult(null);
              setBefore(undefined);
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
      description="Proof of insurance, made out to the person or business asking for it."
      busy={busy}
      onClose={onClose}
    >
      <form
        ref={form}
        className="cp-drawer-form"
        onSubmit={(event) => void submit(event)}
        onChange={() => setCommandId(crypto.randomUUID())}
      >
        <fieldset className="cp-drawer-body" disabled={busy}>
          {!offers.length ? (
            <div className="cp-callout" role="status">
              Your agency isn't offering certificates to issue yourself right
              now. Your team can still make this one. What you entered goes with
              your request.
            </div>
          ) : offers.length > 1 || !offer ? (
            <fieldset className="cp-choices">
              <legend>Coverage to show</legend>
              {offers.map((o) => (
                <label key={o.id}>
                  <input
                    type="radio"
                    name="coverage"
                    required
                    checked={o.id === certificateId}
                    onChange={() => setCertificateId(o.id)}
                  />
                  <span>
                    <strong>{o.coverage}</strong>
                    <small>{offerNote(o, offers)}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <div className="cp-offer">
              <FileBadge size={22} />
              <div>
                <strong>{offer.coverage}</strong>
                <span>{offerNote(offer, offers)}</span>
              </div>
            </div>
          )}
          <label>
            Certificate holder
            <input
              name="holderName"
              defaultValue={before?.holderName}
              required
              minLength={2}
              maxLength={200}
              autoComplete="off"
              placeholder="Business or person asking for proof"
            />
          </label>
          <label>
            Street address
            <input
              name="line1"
              defaultValue={before?.holderAddress.line1}
              required
              maxLength={200}
              autoComplete="off"
            />
          </label>
          <label>
            Suite or floor (optional)
            <input
              name="line2"
              defaultValue={before?.holderAddress.line2}
              maxLength={200}
              autoComplete="off"
            />
          </label>
          <div className="cp-form-row cp-form-row-address">
            <label>
              City
              <input
                name="city"
                defaultValue={before?.holderAddress.city}
                required
                maxLength={100}
                autoComplete="off"
              />
            </label>
            <label>
              State
              <input
                name="state"
                defaultValue={before?.holderAddress.state}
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
                defaultValue={before?.holderAddress.postalCode}
                required
                minLength={3}
                maxLength={12}
                inputMode="numeric"
                autoComplete="off"
              />
            </label>
          </div>
          {offers.length > 0 && (
            <div className="cp-callout">
              This issues the certificate your agency reviewed, made out to this
              holder. Nothing else on it changes. Need an additional insured, a
              waiver or special wording?{" "}
              <button
                type="button"
                className="cp-text-button"
                onClick={askTeam}
              >
                Ask your team instead
              </button>
            </div>
          )}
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
          {offers.length ? (
            <button className="cp-button cp-primary" disabled={busy}>
              {busy ? "Issuing…" : "Issue certificate"}
              <ArrowRight size={17} />
            </button>
          ) : (
            <button
              className="cp-button cp-primary"
              type="button"
              onClick={askTeam}
            >
              Ask your team
              <ArrowRight size={17} />
            </button>
          )}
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
                {offer.carrier}&nbsp;· {offer.number}&nbsp;· {offer.vehicles}{" "}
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
