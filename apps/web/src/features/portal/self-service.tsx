"use client";
// The agency's standing choices for one account: the policies its clients see, whether a
// coming cancellation shows, which reviewed certificates they may issue to new holders,
// and which auto policies offer ID cards.
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Download, Plus } from "lucide-react";
import type {
  PortalCertificateOffer,
  PortalIdCardOffer,
  PortalPolicyVisibility,
} from "@openams/contracts";
import { AccountPicker } from "./account-picker";
import { api, date, downloadIdCardPreview, type PortalSnapshot } from "./api";
import { Empty, Status } from "./primitives";

type Offers = {
  certificates: PortalCertificateOffer[];
  idCards: PortalIdCardOffer[];
  policies: PortalPolicyVisibility[];
};
export function SelfServicePage({
  data,
  changed,
}: {
  data: PortalSnapshot;
  changed: (message: string) => Promise<void>;
}) {
  // The server lists the accounts whose clients can open the portal, latest first.
  const [account, setAccount] = useState({
    id: data.accounts[0]?.id ?? "",
    name: data.accounts[0]?.name ?? "",
  });
  const accountId = account.id;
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
  const show = (
    policy: PortalPolicyVisibility,
    part: "policy" | "notice",
    shown: boolean,
  ) =>
    void run(policy.policyId + part, async () => {
      await api(`/api/agency/portal/policies/${policy.policyId}/visibility`, {
        part,
        shown,
      });
      await changed(
        part === "policy"
          ? shown
            ? "The client can see this policy again."
            : "The client no longer sees this policy."
          : shown
            ? "The client now sees this notice on the policy."
            : "The client no longer sees this notice.",
      );
    });
  const toggle = (on: boolean, label: [string, string]) => (
    <>
      {on ? <Check size={14} /> : <Plus size={14} />} {on ? label[0] : label[1]}
    </>
  );
  const finder = (
    <div className="cp-access-bar">
      <div className="cp-access-filters cp-account-finder">
        <AccountPicker
          required
          value={account.id}
          selectedName={account.name}
          withAccess={data.accounts}
          disabled={Boolean(busy)}
          onChange={(id, name) => setAccount({ id, name })}
        />
      </div>
    </div>
  );
  if (!accountId)
    return (
      <>
        {finder}
        <div className="cp-table-wrap">
          <Empty title="Choose an account">
            Find an account above to choose which policies its clients see, and
            what they can get on their own.
          </Empty>
        </div>
      </>
    );
  return (
    <>
      {finder}
      {error && (
        <p className="cp-error" role="alert">
          {error}
        </p>
      )}
      <h2 className="cp-subheading">Policies the client sees</h2>
      <p className="cp-help-text">
        Clients see the carrier, number, dates, premium and coverages of each
        policy past draft. Hide one to keep it between you and your team. A
        cancellation or non-renewal on its record stays private until you show
        it.
      </p>
      <div className="cp-table-wrap">
        <table className="cp-table" data-narrow="stack">
          <thead>
            <tr>
              <th>Policy</th>
              <th>Term</th>
              <th>Status</th>
              <th>For the client</th>
              <th>Coming notice</th>
            </tr>
          </thead>
          <tbody>
            {offers?.policies.map((policy) => (
              <tr key={policy.policyId}>
                <td>
                  <strong>{policy.line}</strong>
                  <small>
                    {policy.carrier}&nbsp;· {policy.number}
                  </small>
                </td>
                <td className="cp-nowrap" data-label="Term">
                  {date(policy.effectiveDate)} to {date(policy.expirationDate)}
                </td>
                <td data-label="Status">
                  <Status status={policy.status} />
                </td>
                <td data-label="For the client">
                  <button
                    className={`cp-share-button ${policy.visible ? "cp-shared" : ""}`}
                    disabled={Boolean(busy) || readOnly}
                    aria-label={`${policy.visible ? "Hide" : "Show"} ${policy.line} ${policy.number}`}
                    onClick={() => show(policy, "policy", !policy.visible)}
                  >
                    {toggle(policy.visible, ["Visible", "Show this policy"])}
                  </button>
                </td>
                <td data-label="Coming notice">
                  {policy.notice ? (
                    <>
                      <button
                        className={`cp-share-button ${policy.notice.shown ? "cp-shared" : ""}`}
                        disabled={Boolean(busy) || readOnly || !policy.visible}
                        onClick={() =>
                          show(policy, "notice", !policy.notice!.shown)
                        }
                      >
                        {toggle(policy.notice.shown, [
                          "Client sees it",
                          "Show it to the client",
                        ])}
                      </button>
                      <small>
                        {policy.notice.kind === "cancellation"
                          ? "Cancellation"
                          : "Non-renewal"}
                        , {date(policy.notice.date)}
                      </small>
                    </>
                  ) : (
                    <span className="cp-muted">None</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {offers && !offers.policies.length && (
          <Empty title="No policies past draft">
            Record a policy as issued to share it with this account's clients.
          </Empty>
        )}
        {!offers && !error && <Empty title="Loading…" />}
      </div>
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
            Issue one under Certificates. Then choose here whether the client can
            make it out to new holders.
          </Empty>
        )}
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
                    {offer.carrier}&nbsp;· {offer.number}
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
