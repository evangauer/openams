"use client";
import { useCallback, useEffect, useState } from "react";
import { api, accountName, date, type PortalSnapshot } from "./api";
import { Drawer, Empty } from "./primitives";

type Delivery = {
  id: string;
  kind: string;
  state: string;
  attempts: number;
  accountId: string;
  createdAt: string;
  resumed: boolean;
  mailBlocked: boolean;
  messageReference: string | null;
};
const labels: Record<string, string> = {
  queued: "Queued",
  sending: "Submitting",
  accepted: "Accepted by email provider",
  delivered: "Delivery reported by staff",
  bounced: "Bounce reported by staff",
  complained: "Complaint reported by staff",
  failed: "Failed",
  uncertain: "Acceptance uncertain",
  cancelled: "Cancelled",
};
export function DeliveryPage({ data }: { data: PortalSnapshot }) {
  const [rows, setRows] = useState<Delivery[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [review, setReview] = useState<{
    row: Delivery;
    action: "retry" | "report" | "resume";
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [outcome, setOutcome] = useState("delivered");
  const [reference, setReference] = useState("");
  const load = useCallback(async () => {
    try {
      setRows(
        (await api<{ deliveries: Delivery[] }>("/api/agency/portal/deliveries"))
          .deliveries,
      );
      setError("");
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const canReview =
    !data.portal?.readOnly &&
    ["admin", "manager"].includes(data.actor?.role || "");
  function open(row: Delivery, action: "retry" | "report" | "resume") {
    setReview({ row, action });
    setAcknowledged(false);
    setOutcome("delivered");
    setReference("");
    setError("");
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!review) return;
    setBusy(true);
    setError("");
    try {
      await api(
        `/api/agency/portal/deliveries/${review.row.id}/${review.action}`,
        review.action === "report"
          ? { outcome, reference }
          : review.action === "resume"
            ? { reviewed: acknowledged }
            : { acknowledgeDuplicate: acknowledged },
      );
      setReview(null);
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="cp-toolbar">
        <p>Latest 100 invitations and service notifications</p>
        <button className="cp-button" onClick={() => void load()}>
          Refresh delivery
        </button>
      </div>
      <p className="cp-help-text">
        Provider acceptance does not confirm inbox delivery. Review your mail
        provider's delivery logs and record outcomes here. Reporting a bounce or
        complaint stops further portal mail to that address until reviewed.
        Replace an invitation to send a fresh link.
      </p>
      {error && !review && (
        <p className="cp-error" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p role="status">Loading delivery activity…</p>
      ) : (
        <div className="cp-table-wrap">
          <table className="cp-table">
            <thead>
              <tr>
                <th>Notification</th>
                <th>Account</th>
                <th>Created</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    {row.kind === "invitation"
                      ? "Client invitation"
                      : row.kind === "team_update"
                        ? "Staff update"
                        : "Client update"}
                  </td>
                  <td>{accountName(data, row.accountId)}</td>
                  <td>{date(row.createdAt)}</td>
                  <td>{labels[row.state] || "Unavailable"}</td>
                  <td>
                    {canReview && (
                      <>
                        {row.kind !== "invitation" &&
                          ["failed", "uncertain"].includes(row.state) && (
                            <button
                              className="cp-text-button"
                              onClick={() => open(row, "retry")}
                            >
                              Review retry
                            </button>
                          )}
                        {[
                          "accepted",
                          "uncertain",
                          "delivered",
                          "bounced",
                          "complained",
                        ].includes(row.state) && (
                          <button
                            className="cp-text-button"
                            onClick={() => open(row, "report")}
                          >
                            Report outcome
                          </button>
                        )}
                        {row.mailBlocked && !row.resumed && (
                          <button
                            className="cp-text-button"
                            onClick={() => open(row, "resume")}
                          >
                            Review blocked mail
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && (
            <Empty title="No delivery activity yet">
              Queued invitations and request updates will appear here.
            </Empty>
          )}
        </div>
      )}
      {review && (
        <Drawer
          title={
            review.action === "report"
              ? "Report provider outcome"
              : review.action === "resume"
                ? "Review blocked mail"
                : "Review this notification"
          }
          description="Only an administrator or manager can make this audited change."
          onClose={() => {
            if (!busy) setReview(null);
          }}
        >
          <form onSubmit={(event) => void submit(event)}>
            <div className="cp-drawer-body cp-request-form">
              {review.row.messageReference && (
                <label>
                  Outgoing message reference
                  <input readOnly value={review.row.messageReference} />
                  <span className="cp-help-text">
                    Find this reference in the provider's Message-ID header
                    before recording an outcome.
                  </span>
                </label>
              )}
              {review.action === "report" ? (
                <>
                  <p>
                    Check the provider's record for this specific notification.
                    These are staff-reported outcomes; the portal does not
                    receive automatic delivery receipts.
                  </p>
                  <label>
                    Provider outcome
                    <select
                      value={outcome}
                      onChange={(event) => setOutcome(event.target.value)}
                    >
                      <option value="delivered">Delivered</option>
                      <option value="bounced">Bounced</option>
                      <option value="complained">Recipient complaint</option>
                    </select>
                  </label>
                  <label>
                    Provider delivery reference
                    <input
                      required
                      maxLength={200}
                      value={reference}
                      onChange={(event) => setReference(event.target.value)}
                      placeholder="Message ID or incident reference; no message contents"
                    />
                  </label>
                </>
              ) : review.action === "resume" ? (
                <>
                  <p>
                    Confirm the recipient wants these messages and the delivery
                    issue has been resolved. Resuming permits future messages;
                    it does not resend old notifications.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      checked={acknowledged}
                      onChange={(event) =>
                        setAcknowledged(event.target.checked)
                      }
                    />{" "}
                    I verified the address, recipient consent, and provider
                    status.
                  </label>
                </>
              ) : (
                <>
                  <p>
                    {review.row.state === "uncertain"
                      ? "The mail provider may already have accepted this message. Check its delivery logs before requesting another attempt."
                      : "The previous attempt failed. Confirm the contact and mail configuration before trying again."}
                  </p>
                  {review.row.state === "uncertain" && (
                    <label>
                      <input
                        type="checkbox"
                        checked={acknowledged}
                        onChange={(event) =>
                          setAcknowledged(event.target.checked)
                        }
                      />{" "}
                      I reviewed the send and understand the recipient may
                      receive a duplicate.
                    </label>
                  )}
                </>
              )}
              {error && (
                <p className="cp-error" role="alert">
                  {error}
                </p>
              )}
              <button
                className="cp-button cp-primary"
                disabled={
                  busy ||
                  ((review.action === "resume" ||
                    (review.action === "retry" &&
                      review.row.state === "uncertain")) &&
                    !acknowledged)
                }
              >
                {busy
                  ? "Saving…"
                  : review.action === "report"
                    ? "Record outcome"
                    : review.action === "resume"
                      ? "Allow future mail"
                      : "Queue another attempt"}
              </button>
            </div>
          </form>
        </Drawer>
      )}
    </>
  );
}
