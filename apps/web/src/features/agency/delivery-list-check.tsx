"use client";
import { useState } from "react";
import type { CarrierDelivery } from "@openams/contracts";
import { request } from "./model";
import { exportRows } from "./csv-export";
import {
  deliveryHeaders,
  deliveryList,
  compareDeliveries,
} from "./delivery-check";

export function DeliveryListCheck({
  busy,
  run,
  find,
}: {
  busy: boolean;
  run: (fn: () => Promise<unknown>) => Promise<void>;
  find: (feed: string, id: string) => void;
}) {
  const [rows, setRows] = useState<ReturnType<typeof compareDeliveries>>([]);
  const issues = rows.filter((r) => r.issues.length);
  async function check(file: File) {
    if (file.size > 200000) throw new Error("Choose a CSV up to 200 KB.");
    const input = deliveryList(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      ),
    );
    const actual = await request<CarrierDelivery[]>(
      "carrier-files/direct/check",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          input.map(({ feed, deliveryId }) => ({ feed, deliveryId })),
        ),
      },
    );
    setRows(compareDeliveries(input, actual));
  }
  return (
    <details>
      <summary>Check expected deliveries</summary>
      <p>
        Use an independent list of 1–100 files. Only feed and delivery IDs go to
        the workspace. Include a transaction count for AL3 files. This check
        covers listed deliveries only.
      </p>
      <div className="carrier-row">
        <button
          className="agency-button"
          disabled={busy}
          onClick={() =>
            exportRows([deliveryHeaders], "expected-deliveries.csv")
          }
        >
          Download template
        </button>
        <label className="agency-field">
          <span>Expected deliveries CSV</span>
          <input
            type="file"
            accept=".csv"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              setRows([]);
              if (file) void run(() => check(file));
            }}
          />
        </label>
      </div>
      {!!rows.length && (
        <>
          <div className="carrier-row">
            <strong role="status">
              {rows.length} checked · {issues.length} to review
            </strong>
            <button
              className="agency-button"
              disabled={busy}
              onClick={() =>
                exportRows(
                  [
                    [
                      "Row",
                      "Feed",
                      "Delivery",
                      "Received (UTC)",
                      "Expected count",
                      "Read count",
                      "Result",
                    ],
                    ...rows.map((r) => [
                      r.line,
                      r.feed,
                      r.deliveryId,
                      r.receivedAt ?? "",
                      r.expected ?? "",
                      r.actual ?? "",
                      r.issues.join(" / ") || "Matched",
                    ]),
                  ],
                  "delivery-results.csv",
                )
              }
            >
              Export results
            </button>
          </div>
          <p>Choose the file again to rerun this comparison after a retry.</p>
          {issues.map((r) => (
            <div key={r.line} className="carrier-row">
              <div className="carrier-info">
                <strong>
                  Row {r.line} · {r.feed} · {r.deliveryId}
                </strong>
                <small>{r.issues.join(" · ")}</small>
              </div>
              <button
                className="agency-button"
                disabled={busy}
                onClick={() => find(r.feed, r.deliveryId)}
              >
                Look up delivery
              </button>
            </div>
          ))}
        </>
      )}
    </details>
  );
}
