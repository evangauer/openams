"use client";

import { useState } from "react";
import { Check, Copy, Download, RefreshCw } from "lucide-react";

export type FolderGrant = {
  expiresAt: string;
  issuedBy: string;
  /** Why uploads with this key are refused right now, if they are. */
  paused?: "issuer" | "expired" | null;
  pairing: string;
  testReceipt: { receivedAt: string; checksum: string } | null;
};

export function Command({ text }: { text: string }) {
  const [label, setLabel] = useState("Copy command");
  return (
    <div className="connector-command">
      <code>{text}</code>
      <button
        className="agency-button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setLabel("Copied");
          } catch {
            setLabel("Select text to copy");
          }
        }}
      >
        <Copy size={14} />
        {label}
      </button>
    </div>
  );
}

export function ConnectorSetup({
  grant,
  busy,
  who,
  date,
  pair,
  revoke,
  refresh,
  back,
  error,
  message,
}: {
  grant: FolderGrant | null;
  busy: boolean;
  who: (id: string) => string;
  date: (value: string) => string;
  pair: () => void;
  revoke: () => void;
  refresh: () => void;
  back: () => void;
  error: string;
  message: string;
}) {
  const [confirm, setConfirm] = useState(false);
  const expired = grant && !(Date.parse(grant.expiresAt) > Date.now());
  const origin = location.origin;
  const command =
    grant &&
    !expired &&
    /^[0-9a-f]{24}$/.test(grant.pairing) &&
    /^(?:https:\/\/[a-zA-Z0-9.-]+|http:\/\/(?:localhost|127\.0\.0\.1))(?::\d+)?$/.test(
      origin,
    )
      ? "node carrier-connector.mjs --config openams-connector.json --server " +
        origin +
        " --pairing " +
        grant.pairing
      : null;
  return (
    <section className="connector-setup" aria-label="Folder connector setup">
      <div className="connector-toolbar">
        <button className="agency-button" disabled={busy} onClick={back}>
          Back to inbox
        </button>
        <small>{origin}</small>
      </div>
      <ol>
        <li>
          <strong>Prepare the receiving computer</strong>
          <p>
            Use Node.js 24.22.1 or a later 24.x release. Save both downloads in
            one private, unsynced directory outside the pickup folder. Keep
            their original names.
          </p>
          <a
            className="agency-button"
            href="/downloads/carrier-connector"
            download="carrier-connector.mjs"
          >
            <Download size={14} />
            Download connector
          </a>
        </li>
        <li>
          <strong>Pair this workspace</strong>
          {grant ? (
            <>
              <p>
                Key issued by {who(grant.issuedBy)} ·{" "}
                {expired ? "Expired" : "Expires"} {date(grant.expiresAt)}
              </p>
              {grant.paused === "issuer" && (
                <p role="alert">
                  <strong>
                    Paused · {who(grant.issuedBy)} is no longer an active
                    manager.
                  </strong>{" "}
                  Uploads from the paired folder are refused. Revoke this key,
                  pair again with a new one, then rerun the connector so it
                  sends the files still waiting in the folder.
                </p>
              )}
              {confirm ? (
                <>
                  <p>
                    Stop uploads with this key? Reconcile pending files first. A
                    new key cannot read the old queue.
                  </p>
                  <div className="connector-toolbar">
                    <button
                      className="agency-button"
                      disabled={busy}
                      onClick={() => setConfirm(false)}
                    >
                      Cancel
                    </button>
                    <button
                      className="agency-button primary"
                      disabled={busy}
                      onClick={revoke}
                    >
                      Confirm revocation
                    </button>
                  </div>
                </>
              ) : (
                <button
                  className="agency-button"
                  disabled={busy}
                  onClick={() => setConfirm(true)}
                >
                  Revoke key
                </button>
              )}
            </>
          ) : (
            <>
              <p>
                The configuration contains a private upload key. Only the
                receiving user should have access. It can be downloaded once.
              </p>
              <button
                className="agency-button primary"
                disabled={busy}
                onClick={pair}
              >
                <Download size={14} />
                Create and download 90-day key
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <div role="status">{busy ? "Working…" : message}</div>
        </li>
        <li>
          <strong>Verify one fictional delivery</strong>
          {command && grant ? (
            <>
              <p>
                Open a terminal in the private directory and run this command.
                It uses a temporary folder and keeps one fictional file in this
                inbox per key. Reruns reuse the same file.
              </p>
              <Command text={command + " --test"} />
              <div className="connector-toolbar">
                <button
                  className="agency-button primary"
                  disabled={busy}
                  onClick={refresh}
                >
                  <RefreshCw size={14} />
                  Check receipt
                </button>
                {grant.testReceipt ? (
                  <strong className="connector-receipt">
                    <Check size={15} />
                    First received {date(grant.testReceipt.receivedAt)} ·{" "}
                    {grant.testReceipt.checksum}
                  </strong>
                ) : (
                  <span>Awaiting test receipt</span>
                )}
              </div>
              {grant.testReceipt && (
                <>
                  <p>
                    Compare the checksum above with the terminal. This confirms
                    a past test upload only. The connector has no mailbox
                    access.
                  </p>
                  <details>
                    <summary>Next step for completed exports</summary>
                    <p>
                      Confirm the receiver can export closed copies. In the
                      private directory, create an empty folder named{" "}
                      <b>pickup</b>. Only after the producer finishes, replace
                      the example path below with one approved file.
                    </p>
                    <Command
                      text={
                        'node carrier-connector.mjs --stage "path/to/completed.001" --folder pickup'
                      }
                    />
                    <p>
                      Send marked files once. Expect one confirmation and zero
                      pending or deferred files. Verify the original in the
                      inbox before scheduling anything.
                    </p>
                    <Command
                      text={command + " --folder pickup --once --require-ready"}
                    />
                    <p>
                      For continuous pickup, omit{" "}
                      <code>--once --require-ready</code>. Each closed file
                      still needs its own .ready checksum from staging. Stop
                      with Ctrl+C.
                    </p>
                  </details>
                </>
              )}
            </>
          ) : (
            <p>
              {!grant
                ? "Pair the workspace to see its test command."
                : expired
                  ? "Reconcile pending files before replacing this expired key."
                  : "Use an HTTPS workspace or the local evaluation server with a compatible API."}
            </p>
          )}
        </li>
      </ol>
    </section>
  );
}
