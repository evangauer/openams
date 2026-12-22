"use client";
// The agency's standing choices: which reviewed certificates a client may issue to new
// holders, and which auto policies offer ID cards. Each is turned on per record.
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Download, Plus } from "lucide-react";
import type {
  PortalCertificateOffer,
  PortalIdCardOffer,
} from "@openams/contracts";
import { api, date, downloadIdCardPreview, type PortalSnapshot } from "./api";
import { Empty } from "./primitives";

type Offers = {
  certificates: PortalCertificateOffer[];
  idCards: PortalIdCardOffer[];
};
export function SelfServicePage({
  data,
  changed,
}: {
  data: PortalSnapshot;
  changed: (message: string) => Promise<void>;
}) {
  const accounts = data.accounts;
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [result, setResult] = useState<{
    account: string;
    offers: Offers;
  } | null>(null);
  const offers = result?.account === accountId ? result.offers : null;
  const sequence = useRef(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    if (!accountId) return;
    const serial = ++sequence.current;
    try {
      const response = await api<Offers>(
        `/api/agency/portal/accounts/${accountId}/self-service`,
      );
      if (serial !== sequence.current) return;
      setResult({ account: accountId, offers: response });
      setError("");
    } catch (e) {
      if (serial === sequence.current) setError((e as Error).message);
    }
  }, [accountId]);
  useEffect(() => {
    setResult(null);
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);
  const canAuthorize = ["admin", "manager"].includes(data.actor?.role || "");
  const readOnly = Boolean(data.portal?.readOnly);
  async function run(id: string, fn: () => Promise<void>) {
    setBusy(id);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  const toggle = (on: boolean, label: [string, string]) => (
    <>
      {on ? <Check size={14} /> : <Plus size={14} />} {on ? label[0] : label[1]}
    </>
  );
  if (!accounts.length)
    return (
      <div className="cp-table-wrap">
        <Empty title="No accounts yet">
          Add an account to choose what its clients can get on their own.
        </Empty>
      </div>
    );
  return (
    <>
      <div className="cp-toolbar">
        <label className="cp-account-choice">
          Account
          <select
            aria-label="Account"
            disabled={Boolean(busy)}
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && (
        <p className="cp-error" role="alert">
          {error}
        </p>
      )}
      <h2 className="cp-subheading">Certificates the client can issue</h2>
      <p className="cp-help-text">
        A copy reuses everything on a certificate your team reviewed and issued.
        Only the holder and the date change. Each copy is filed under
        Certificates and in the account's documents, with the client as its
        author.
      </p>
      <div className="cp-table-wrap">
        <table className="cp-table" data-narrow="stack">
          <thead>
            <tr>
              <th>Issued certificate</th>
              <th>Issued</th>
              <th>For the client</th>
            </tr>
          </thead>
          <tbody>
            {offers?.certificates.map((offer) => (
              <tr key={offer.id}>
                <td>
                  <strong>{offer.coverage || "Certificate"}</strong>
                  <small>Made out to {offer.holderName}</small>
                </td>
                <td className="cp-nowrap" data-label="Issued">
                  {date(offer.issuedAt)}
                </td>
                <td data-label="For the client">
                  {offer.unavailable && !offer.enabled ? (
                    <span className="cp-muted">{offer.unavailable}</span>
                  ) : (
                    <button
                      className={`cp-share-button ${offer.enabled ? "cp-shared" : ""}`}
                      disabled={Boolean(busy) || readOnly || !canAuthorize}
                      title={
                        canAuthorize
                          ? undefined
                          : "An administrator or manager decides which certificates clients can issue."
                      }
                      onClick={() =>
                        void run(offer.id, async () => {
                          await api(
                            `/api/agency/portal/certificates/${offer.id}/self-service`,
                            { enabled: !offer.enabled },
                          );
                          await changed(
                            offer.enabled
                              ? "The client can no longer issue copies of this certificate."
                              : "The client can now issue this certificate to new holders.",
                          );
                        })
                      }
                    >
                      {toggle(offer.enabled, [
                        "Client can issue copies",
                        "Let the client issue copies",
                      ])}
                    </button>
                  )}
                  {offer.unavailable && offer.enabled && (
                    <small className="cp-paused">
                      Paused: {offer.unavailable}
                    </small>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {offers && !offers.certificates.length && (
          <Empty title="No issued certificates for this account">
            Prepare and issue one under Certificates. Then choose here whether
            the client can issue it to new holders.
          </Empty>
        )}
        {!offers && !error && <Empty title="Loading…" />}
      </div>
      <h2 className="cp-subheading">ID cards</h2>
      <p className="cp-help-text">
        Cards are drawn from your record of the policy and its listed vehicles
        each time the client downloads them, so they follow the policy term.
      </p>
      <div className="cp-table-wrap">
        <table className="cp-table" data-narrow="stack">
          <thead>
            <tr>
              <th>Auto policy</th>
              <th>Vehicles</th>
              <th>For the client</th>
              <th>
                <span className="cp-sr">Preview</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {offers?.idCards.map((offer) => (
              <tr key={offer.policyId}>
                <td>
                  <strong>{offer.line}</strong>
                  <small>
                    {offer.carrier} · {offer.number}
                  </small>
                </td>
                <td data-label="Vehicles">{offer.vehicles || "None listed"}</td>
                <td data-label="For the client">
                  {offer.unavailable && !offer.enabled ? (
                    <span className="cp-muted">{offer.unavailable}</span>
                  ) : (
                    <button
                      className={`cp-share-button ${offer.enabled ? "cp-shared" : ""}`}
                      disabled={Boolean(busy) || readOnly}
                      onClick={() =>
                        void run(offer.policyId, async () => {
                          await api(
                            `/api/agency/portal/id-cards/${offer.policyId}`,
                            { enabled: !offer.enabled },
                          );
                          await changed(
                            offer.enabled
                              ? "ID cards for this policy are no longer offered to the client."
                              : "The client can now download ID cards for this policy.",
                          );
                        })
                      }
                    >
                      {toggle(offer.enabled, [
                        "Offered to the client",
                        "Offer to the client",
                      ])}
                    </button>
                  )}
                  {offer.unavailable && offer.enabled && (
                    <small className="cp-paused">
                      Paused: {offer.unavailable}
                    </small>
                  )}
                </td>
                <td>
                  {!offer.unavailable && (
                    <button
                      className="cp-icon-button"
                      disabled={Boolean(busy)}
                      aria-label={`Preview ID cards for ${offer.line} ${offer.number}`}
                      onClick={() =>
                        void run(offer.policyId, () =>
                          downloadIdCardPreview(
                            offer.policyId,
                            `ID cards ${offer.number}.pdf`,
                          ),
                        )
                      }
                    >
                      <Download size={18} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {offers && !offers.idCards.length && (
          <Empty title="No auto policies on this account">
            ID cards are offered for auto policies with their vehicles listed.
          </Empty>
        )}
      </div>
    </>
  );
}
