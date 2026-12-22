"use client";
import { useRef, useState } from "react";
import type {
  CarrierDelivery,
  CarrierDeliveryPage,
  CarrierFeed,
} from "@openams/contracts";
import { request } from "./model";
import { al3File, pauseLabel } from "./delivery-check";
import { DeliveryListCheck } from "./delivery-list-check";
import { Command } from "./connector-setup";

const path = "carrier-files/direct";
const post = (data: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(data),
});
export const loadDeliveries = (query = "") =>
  request<CarrierDeliveryPage>(path + query);

export function countLabel(row: CarrierDelivery) {
  if (!al3File(row.name)) return "";
  if (row.observedCount === null)
    return "Could not count transactions. Review the original.";
  if (row.expectedCount === null)
    return (
      row.observedCount +
      (row.observedCount === 1 ? " transaction read." : " transactions read.") +
      " No sender count."
    );
  if (row.observedCount !== row.expectedCount)
    return (
      "Check count · " +
      row.observedCount +
      " read, " +
      row.expectedCount +
      " expected"
    );
  return "Transaction count matches · " + row.observedCount;
}

export function DirectDelivery({
  initial,
  busy,
  error,
  message,
  run,
  notify,
  back,
  save,
  original,
  date,
  who,
  reconcile,
  changes,
}: {
  initial: CarrierDeliveryPage;
  busy: boolean;
  error: string;
  message: string;
  run: (fn: () => Promise<unknown>) => Promise<void>;
  notify: (message: string) => void;
  back: () => void;
  save: (blob: Blob, name: string) => void;
  original: (row: CarrierDelivery) => Promise<void>;
  date: (s: string) => string;
  who: (s: string) => string;
  reconcile?: (hash: string) => void;
  changes?: (hash: string) => void;
}) {
  const results = useRef<HTMLHeadingElement>(null);
  const [page, setPage] = useState(initial);
  const [feed, setFeed] = useState("");
  const [search, setSearch] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [confirm, setConfirm] = useState("");
  const [filtered, setFiltered] = useState(false);
  const origin = location.origin;
  const safeOrigin =
    /^(?:https:\/\/[a-z0-9.-]+|http:\/\/(?:localhost|127\.0\.0\.1))(?::\d+)?$/i.test(
      origin,
    );
  async function refresh(query = "") {
    const next = await loadDeliveries(query);
    if (query) results.current?.focus();
    setFiltered(!!query);
    setPage(next);
    setConfirm("");
  }
  async function issue() {
    const config = await request<
      Omit<CarrierFeed, "issuedBy"> & { key: string }
    >(path, post({ feed }));
    save(
      new Blob([JSON.stringify({ server: origin, ...config })], {
        type: "application/json",
      }),
      "openams-" + config.feed + ".json",
    );
    notify(
      "Store the downloaded configuration privately. If the download failed, revoke this key before trying again.",
    );
    setFeed("");
    await refresh();
  }
  async function replace(row: CarrierFeed) {
    const config = await request<
      Omit<CarrierFeed, "issuedBy"> & { key: string }
    >(path + "/replace", post({ feed: row.feed, pairing: row.pairing }));
    save(
      new Blob([JSON.stringify({ server: origin, ...config })], {
        type: "application/json",
      }),
      "openams-" + config.feed + ".json",
    );
    notify(
      "Key replaced. The old key is now refused. Give the downloaded configuration to the sender privately and ask them to resend anything missing with the same delivery IDs.",
    );
    await refresh();
  }
  async function revoke(row: CarrierFeed) {
    await request(
      path + "/revoke",
      post({ feed: row.feed, pairing: row.pairing }),
    );
    notify("Key revoked. Earlier receipts and originals are retained.");
    await refresh();
  }
  async function more() {
    if (!page.next) return;
    const next = await loadDeliveries(
      "?before=" + encodeURIComponent(page.next),
    );
    setPage({ ...next, deliveries: [...page.deliveries, ...next.deliveries] });
  }
  return (
    <section
      className="connector-setup direct-delivery"
      aria-label="Direct carrier delivery"
    >
      <div className="connector-toolbar">
        <button className="agency-button" disabled={busy} onClick={back}>
          Back to inbox
        </button>
        <button
          className="agency-button"
          disabled={busy}
          onClick={() => void run(() => refresh())}
        >
          {filtered ? "Show all deliveries" : "Refresh"}
        </button>
      </div>
      <p>
        Receive completed files from an authorized sender using the OpenAMS
        upload API. Each feed has its own upload-only key. This does not connect
        to a carrier network or acknowledge downloads there.
      </p>
      {error && <p role="alert">{error}</p>}
      <div role="status">{busy ? "Working…" : message}</div>
      {page.feeds
        .filter((g) => g.paused)
        .map((g) => (
          <section className="carrier-paused" role="alert" key={g.pairing}>
            <strong>
              {g.feed} ·{" "}
              {pauseLabel(g.paused, who(g.issuedBy), g.expiresAt, date)}
            </strong>
            <p>
              Files sent with this key are refused and no receipt is recorded.{" "}
              {g.lastDelivery
                ? `Last stored delivery: ${g.lastDelivery.deliveryId} on ${date(g.lastDelivery.receivedAt)}.`
                : "No stored delivery from this feed among the latest receipts."}{" "}
              Replace the key, give the new configuration to the sender, and
              ask them to resend anything missing with the same delivery IDs.
              Compare their list under Check expected deliveries.
            </p>
            {safeOrigin && (
              <button
                className="agency-button primary"
                disabled={busy}
                onClick={() => void run(() => replace(g))}
              >
                Replace key and download
              </button>
            )}
          </section>
        ))}
      <details open={page.feeds.some((g) => g.paused) || undefined}>
        <summary>Manage sender keys ({page.feeds.length})</summary>
        <p>
          Use one permanent feed ID per sender. Keys expire after 90 days.
          Revoking a key stops future deliveries. Reuse its feed ID only for the
          same sender.
        </p>
        <form
          className="carrier-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && safeOrigin) void run(issue);
          }}
        >
          <label className="agency-field">
            <span>Feed ID</span>
            <input
              value={feed}
              required
              pattern="[a-z][a-z0-9\-]{0,47}"
              title="Start with a lowercase letter. Use lowercase letters, numbers and hyphens."
              maxLength={48}
              placeholder="daily-policy-files"
              disabled={busy}
              onChange={(e) => setFeed(e.target.value)}
            />
          </label>
          <button
            className="agency-button primary"
            disabled={busy || !safeOrigin || !feed}
          >
            Create key and download
          </button>
        </form>
        {!safeOrigin && (
          <p>Use a secure workspace address to set up delivery.</p>
        )}
        <p>
          For a fictional receipt, save the{" "}
          <a
            href="/downloads/carrier-connector"
            download="carrier-connector.mjs"
            className="agency-text-link"
          >
            Node 24 connector
          </a>{" "}
          beside the private configuration and run the matching command. Refresh
          and compare the receipt checksum.
        </p>
        {page.feeds.map((g) => (
          <section key={g.pairing}>
            <div className="carrier-row">
              <div className="carrier-info">
                <strong>{g.feed}</strong>
                <small>
                  {g.paused
                    ? pauseLabel(g.paused, who(g.issuedBy), g.expiresAt, date)
                    : `${who(g.issuedBy)} · ${
                        Date.parse(g.expiresAt) <= Date.now()
                          ? "Expired"
                          : "Expires"
                      } ${date(g.expiresAt)}`}
                </small>
              </div>
              {confirm === g.pairing ? (
                <>
                  <button
                    className="agency-button"
                    disabled={busy}
                    onClick={() => setConfirm("")}
                  >
                    Cancel
                  </button>
                  <button
                    className="agency-button"
                    disabled={busy}
                    onClick={() => void run(() => revoke(g))}
                  >
                    Confirm revocation
                  </button>
                </>
              ) : (
                <button
                  className="agency-button"
                  disabled={busy}
                  onClick={() => setConfirm(g.pairing)}
                >
                  Revoke key
                </button>
              )}
            </div>
            {safeOrigin && !g.paused && Date.parse(g.expiresAt) > Date.now() && (
              <Command
                text={`node carrier-connector.mjs --direct --test --config openams-${g.feed}.json --server ${origin} --pairing ${g.pairing}`}
              />
            )}
          </section>
        ))}
      </details>
      <DeliveryListCheck
        busy={busy}
        run={run}
        find={(feed, deliveryId) => {
          setSearch(feed);
          setIdentifier(deliveryId);
          void run(() =>
            refresh("?" + new URLSearchParams({ feed, deliveryId })),
          );
        }}
      />
      <details>
        <summary>Find a delivery</summary>
        <form
          className="carrier-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy)
              void run(() =>
                refresh(
                  "?" +
                    new URLSearchParams({
                      feed: search,
                      deliveryId: identifier,
                    }),
                ),
              );
          }}
        >
          <label className="agency-field">
            <span>Sender feed</span>
            <input
              required
              value={search}
              maxLength={48}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <label className="agency-field">
            <span>Delivery ID</span>
            <input
              required
              value={identifier}
              maxLength={128}
              onChange={(e) => setIdentifier(e.target.value)}
            />
          </label>
          <button className="agency-button" disabled={busy}>
            Find receipt
          </button>
        </form>
      </details>
      <h3 ref={results} tabIndex={-1}>
        {filtered ? "Search result" : "Delivery history"}
      </h3>
      <p>
        Storage confirms the original only. Review policy changes and exceptions
        separately. The inbox keeps one copy for identical bytes.
      </p>
      {!page.deliveries.length && (
        <p>{filtered ? "No delivery found." : "No direct deliveries yet."}</p>
      )}
      {page.deliveries.map((row) => (
        <div className="carrier-row" key={row.feed + "/" + row.deliveryId}>
          <div className="carrier-info">
            <strong>
              {row.feed} · {row.deliveryId}
            </strong>
            <small>
              {row.receivedAt
                ? "Stored " + date(row.receivedAt)
                : "Unconfirmed since " +
                  date(row.firstSeenAt) +
                  " · Retry the same delivery."}
            </small>
            <small>
              <bdi>{row.name}</bdi> · {row.bytes.toLocaleString()} bytes ·{" "}
              <span title={row.sha256}>{row.sha256.slice(0, 12)}</span>
            </small>
            {row.reusedOriginal && (
              <small>
                Original already in inbox as <bdi>{row.originalName}</bdi>.
                Prior review retained.
              </small>
            )}
            {row.conflictAt && (
              <strong>
                Conflicting resend refused {date(row.conflictAt)}. Check with
                the sender.
              </strong>
            )}
            {countLabel(row) && <small>{countLabel(row)}</small>}
          </div>
          {row.receivedAt && (
            <>
              <button
                className="agency-button"
                disabled={busy}
                onClick={() =>
                  void run(() => original({ ...row, name: row.originalName }))
                }
              >
                Original
              </button>
              {reconcile && al3File(row.originalName) && (
                <button
                  className="agency-button"
                  disabled={busy}
                  onClick={() => reconcile(row.sha256)}
                >
                  Reconcile download
                </button>
              )}
              {changes && /\.changes\.csv$/i.test(row.originalName) && (
                <button
                  className="agency-button"
                  disabled={busy}
                  onClick={() => changes(row.sha256)}
                >
                  Reconcile changes
                </button>
              )}
            </>
          )}
        </div>
      ))}
      {page.next && (
        <button
          className="agency-button"
          disabled={busy}
          onClick={() => void run(more)}
        >
          Older deliveries
        </button>
      )}
    </section>
  );
}
