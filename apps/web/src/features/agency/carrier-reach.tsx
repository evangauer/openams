"use client";
import { contactLine, typeLabel, type Carrier } from "./carrier-model";

/**
 * How to reach a market, from the directory: where submissions go and who to
 * call. It shows what the agency recorded. Nothing is sent from here.
 */
export function CarrierReach({
  entry,
  name,
  open,
}: {
  entry: Carrier | undefined;
  name: string;
  open?: (entry: Carrier) => void;
}) {
  if (!name.trim()) return null;
  if (!entry)
    return (
      <p className="cd-reach cd-reach-none">
        Not in the carrier and market directory.
      </p>
    );
  const d = entry.data;
  const contacts = d.contacts.slice(0, 2);
  return (
    <div className="cd-reach">
      <strong>
        {d.name} · {typeLabel(d.type)}
        {d.agencyCode && ` · Agency code ${d.agencyCode}`}
      </strong>
      {d.submissionEmail && (
        <span>
          Submissions to{" "}
          <a href={`mailto:${d.submissionEmail}`}>{d.submissionEmail}</a>
        </span>
      )}
      {d.portalUrl && (
        <span>
          Portal{" "}
          <a href={d.portalUrl} target="_blank" rel="noreferrer">
            {d.portalUrl.replace(/^https?:\/\//, "")}
          </a>
        </span>
      )}
      {d.submissionNotes && <span>{d.submissionNotes}</span>}
      {contacts.map((c) => (
        <span key={c.id}>{contactLine(c)}</span>
      ))}
      {d.contacts.length > contacts.length && (
        <span>
          {d.contacts.length - contacts.length} more{" "}
          {d.contacts.length - contacts.length === 1 ? "contact" : "contacts"} in
          the directory
        </span>
      )}
      {!d.submissionEmail && !d.portalUrl && !d.submissionNotes && !contacts.length && (
        <span>No submission address or contact recorded yet.</span>
      )}
      {open && (
        <button type="button" className="op-link" onClick={() => open(entry)}>
          Open in the directory
        </button>
      )}
    </div>
  );
}
