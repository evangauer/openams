"use client";
import { useState } from "react";
import type { OpportunityProps } from "./opportunities";
import { caseAlerts, shoppingInstructions } from "./renewal-review";
import { marketingPath, renewalCases, type Line } from "./renewal-model";
import type { AgencySession } from "./model";

export function useIncrease(session: AgencySession) {
  const key =
    "openams.renewal.percent." +
    JSON.stringify([session.actor.tenantId, session.actor.userId]);
  const [percent, set] = useState(() => {
    try {
      const n = Number(localStorage.getItem(key));
      if (n > 0 && n <= 10000) return n;
    } catch {}
    return 10;
  });
  const [temporary, warn] = useState(false);
  function save(value: number) {
    set(value);
    try {
      localStorage.setItem(key, String(value));
      warn(false);
    } catch {
      warn(true);
    }
  }
  return { percent, save, temporary };
}
export function IncreaseSetting({
  setting,
}: {
  setting: ReturnType<typeof useIncrease>;
}) {
  return (
    <form
      className="rm-actions rm-threshold"
      onSubmit={(e) => {
        e.preventDefault();
        setting.save(Number(new FormData(e.currentTarget).get("percent")));
      }}
    >
      <label>
        Flag quotes up at least{" "}
        <input
          name="percent"
          aria-label="Premium increase percent"
          type="number"
          min="0.01"
          max="10000"
          step="0.01"
          required
          defaultValue={setting.percent}
        />{" "}
        %
      </label>
      <button className="agency-button">Apply</button>
      <small role="status">
        {setting.percent}% vs. expiring ·{" "}
        {setting.temporary
          ? "Temporary setting. Browser storage unavailable."
          : "For you on this browser"}
      </small>
    </form>
  );
}
export function IncreaseSummary({
  book,
  session,
  navigate,
}: Pick<OpportunityProps, "book" | "session" | "navigate">) {
  const { percent } = useIncrease(session);
  const rows = renewalCases(book).flatMap((row) =>
    caseAlerts(row, percent).map((alert) => ({ row, alert })),
  );
  if (!rows.length) return null;
  return (
    <section
      className="agency-panel op-my-markets"
      aria-label="Premium increases"
    >
      <div className="agency-section-heading">
        <h2>
          Premium increases ≥ {percent}% <span>{rows.length}</span>
        </h2>
        <button onClick={() => navigate(marketingPath())}>
          Review renewals
        </button>
      </div>
      <div className="agency-work-list">
        {rows.slice(0, 5).map(({ row, alert: a }) => (
          <button
            key={JSON.stringify([row.record.id, a.policyId, a.id])}
            onClick={() => navigate(marketingPath(row.record.id, a.policyId))}
          >
            <div>
              <strong>
                {row.account.data.name} · {a.line}
              </strong>
              <small>{a.carrier}</small>
            </div>
            <span className="agency-overdue">{a.change}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
export function ShoppingBrief({ line }: { line: Line }) {
  const [message, set] = useState("");
  const text = shoppingInstructions(line);
  return (
    <details className="rm-review">
      <summary>Prepare re-quote instructions</summary>
      <p>
        Review these details before copying or downloading. Add them alongside
        the application in your quoting tool and choose authorized carriers
        there. No quotes have been requested.
      </p>
      <textarea
        aria-label="Re-quote instructions"
        rows={7}
        readOnly
        value={text}
      />
      <div className="rm-actions">
        <button
          className="agency-button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              set("Instructions copied.");
            } catch {
              set("Select the instructions and copy manually.");
            }
          }}
        >
          Copy instructions
        </button>
        <a
          className="agency-button"
          href={"data:text/plain;charset=utf-8," + encodeURIComponent(text)}
          download="renewal-instructions.txt"
        >
          Download TXT
        </a>
        <small role="status">{message}</small>
      </div>
    </details>
  );
}
