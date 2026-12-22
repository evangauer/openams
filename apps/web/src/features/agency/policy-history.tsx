import { amsPolicyStatusAt, type AmsRecord } from "@openams/contracts";
import { dateLabel, type Book } from "./model";
import { marketingPath } from "./renewal-model";
import { renewalDay } from "./sale-model";

/** Where this term's renewal stands, or when it will open. */
export function PolicyRenewal({
  policy,
  book,
  day,
  navigate,
}: {
  policy: AmsRecord<"policies">;
  book: Book;
  day: string;
  navigate: (path: string) => void;
}) {
  if (!["active", "scheduled"].includes(amsPolicyStatusAt(policy.data, day)))
    return null;
  const renewal = ((book.renewals || []) as AmsRecord<"renewals">[]).find(
    (r) => !r.archivedAt && r.data.policyIds.includes(policy.id),
  );
  if (renewal) {
    const { stage, followUpDate, nextAction } = renewal.data;
    const closed = ["renewed", "lost"].includes(stage);
    return (
      <p className="agency-form-note">
        {closed
          ? `Renewal ${stage}.`
          : `Renewal open${followUpDate ? `, follow up ${dateLabel(followUpDate)}` : ""}.${nextAction ? ` ${nextAction.replace(/\.?$/, ".")}` : ""}`}{" "}
        <button
          type="button"
          className="account-text-button"
          onClick={() => navigate(marketingPath(renewal.id, policy.id))}
        >
          Open renewal
        </button>
      </p>
    );
  }
  const followed = ((book.policies || []) as AmsRecord<"policies">[]).some(
    (p) =>
      !p.archivedAt &&
      p.data.status !== "draft" &&
      p.data.previousPolicyId === policy.id,
  );
  const opens = !followed && renewalDay(book, policy.data.expirationDate);
  return opens && opens > day ? (
    <p className="agency-form-note">Renewal opens {dateLabel(opens)}.</p>
  ) : null;
}

export function PolicyHistory({ policy }: { policy: AmsRecord<"policies"> }) {
  const events = policy.data.reinstatements ?? [];
  if (!events.length) return null;
  return (
    <section
      className="agency-policy-history"
      aria-label="Cancellation and reinstatement history"
    >
      <h3>Cancellation and reinstatement history</h3>
      <p>
        Recorded carrier dates and evidence. Policy terms and carrier review
        determine coverage.
      </p>
      <ol>
        {events.map((event, index) => (
          <li key={`${event.recordedAt}-${index}`}>
            <strong>
              Cancelled {dateLabel(event.cancellationDate)} · Reinstated{" "}
              {dateLabel(event.effectiveDate)}
            </strong>
            <p>
              {event.cancellationDate === event.effectiveDate
                ? "Reinstatement recorded with no lapse."
                : "A cancellation interval remains in the recorded history."}
            </p>
            <dl>
              <dt>Cancellation evidence</dt>
              <dd>{event.cancellationReference}</dd>
              <dt>Reinstatement evidence</dt>
              <dd>{event.sourceReference}</dd>
              <dt>Review note</dt>
              <dd>{event.reason}</dd>
            </dl>
            {event.sourceDocumentId && (
              <a
                className="agency-button"
                href={`/api/agency/documents/${event.sourceDocumentId}/content`}
                target="_blank"
                rel="noreferrer"
              >
                Open reinstatement document
              </a>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
