"use client";
// The client's certificates: the ones already made out, ready to send again, and new ones.
import { useState } from "react";
import { Download, FileBadge, RotateCw, Share } from "lucide-react";
import {
  canSend,
  date,
  day,
  download,
  send,
  type PortalActions,
  type PortalIssuedCertificate,
  type PortalSnapshot,
} from "./api";
import { Empty, SearchBox } from "./primitives";
import { CertificateIssuer, readyCertificates } from "./self-service-client";

export function CertificatesPage({
  data,
  actions,
}: {
  data: PortalSnapshot;
  actions: PortalActions;
}) {
  const offers = readyCertificates(data);
  const issued = data.issuedCertificates ?? [];
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(20);
  /** Open for someone new, or to make this one again. */
  const [issuing, setIssuing] = useState<PortalIssuedCertificate | "new">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const matching = issued.filter((row) =>
    `${row.holderName} ${row.coverage}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const sends = canSend();
  const start = (row?: PortalIssuedCertificate) =>
    offers.length
      ? setIssuing(row ?? "new")
      : actions.create({ kind: "certificate", holder: row });
  const get = (row: PortalIssuedCertificate) => {
    setBusy(row.id);
    setError("");
    void (
      sends
        ? send(row.documentId, row.name)
        : download(row.documentId, false, row.name)
    )
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(""));
  };
  return (
    <>
      <section className="cp-certificate-start">
        <FileBadge size={26} />
        <div>
          <h2>Someone new asking for proof of insurance?</h2>
          <p>
            {offers.length
              ? "Enter their name and address. The certificate is ready to send right away."
              : "Tell your team who it is for. They will prepare it and share it here."}
          </p>
        </div>
        <button className="cp-button cp-primary" onClick={() => start()}>
          {offers.length ? "Get a certificate" : "Request a certificate"}
        </button>
      </section>
      <div className="cp-toolbar">
        <h2>Already made out</h2>
        {issued.length > 5 && (
          <SearchBox
            value={query}
            onChange={(value) => {
              setQuery(value);
              setLimit(20);
            }}
            placeholder="Find a holder"
          />
        )}
      </div>
      {error && (
        <p className="cp-error" role="alert">
          {error}
        </p>
      )}
      <ul className="cp-list">
        {matching.slice(0, limit).map((row) => (
          <li className="cp-certificate-row" key={row.id}>
            <div>
              <strong>{row.holderName}</strong>
              <span>{row.coverage}</span>
              <span>
                Issued {day(row.issuedAt)}
                {!row.outdated &&
                  `\u00a0· Shows coverage to ${day(row.coverageEnds)}`}
              </span>
              {row.outdated && (
                <span className="cp-certificate-outdated">{row.outdated}</span>
              )}
            </div>
            <div className="cp-certificate-actions">
              <button
                className="cp-button"
                disabled={Boolean(busy)}
                aria-label={`${sends ? "Send or save" : "Download"} the certificate for ${row.holderName}, issued ${date(row.issuedAt)}`}
                onClick={() => get(row)}
              >
                {sends ? <Share size={16} /> : <Download size={16} />}
                {busy === row.id
                  ? "Preparing…"
                  : sends
                    ? "Send or save"
                    : "Download"}
              </button>
              <button
                className="cp-button"
                aria-label={`Make a new certificate for ${row.holderName}`}
                onClick={() => start(row)}
              >
                <RotateCw size={15} />
                {offers.length ? "Make a new one" : "Request a new one"}
              </button>
            </div>
          </li>
        ))}
        {!matching.length && (
          <li>
            {issued.length ? (
              <Empty title="No matching certificates">
                Try another name.
              </Empty>
            ) : (
              <Empty title="No certificates yet">
                Each one you get is kept here, so you can send it again.
              </Empty>
            )}
          </li>
        )}
      </ul>
      {matching.length > limit && (
        <button
          className="cp-button cp-more"
          onClick={() => setLimit((x) => x + 20)}
        >
          Show more certificates
        </button>
      )}
      {issuing && (
        <CertificateIssuer
          offers={offers}
          from={issuing === "new" ? undefined : issuing}
          onClose={() => setIssuing(undefined)}
          request={actions.create}
          issued={() =>
            void actions.changed(
              "Your certificate was issued. It is saved in the list below.",
            )
          }
        />
      )}
    </>
  );
}
