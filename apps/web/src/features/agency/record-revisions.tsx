"use client";

import { useState, type ReactNode } from "react";
import {
  dateLabel,
  human,
  money,
  recordTitle,
  request,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import { PhoneLink } from "./phone";
import type { AmsBuildingSchedule } from "@openams/contracts";
import { rentSummary } from "./property-schedule";

/** A saved field's name as people read it. */
export const detailLabel = (key: string) =>
  key === "exposureIds"
    ? "What and who it covers"
    : human(
        key
          .replace(/Cents$/, "")
          .replace(/Bps$/, " rate")
          .replace(/Ids?$/, ""),
      );
export function DetailValue({
  field,
  value,
  book,
  session,
}: {
  field: string;
  value: unknown;
  book: Book;
  session: AgencySession;
}): ReactNode {
  if (field === "buildingSchedule" && value && typeof value === "object" && "rentRoll" in value && Array.isArray(value.rentRoll)) {
    const { annualRentCents, rentRoll, ...facts } = value as AmsBuildingSchedule;
    const rent = rentSummary({ ...facts, annualRentCents, rentRoll });
    return <DetailValue field="schedule" value={{
      ...facts,
      units: rent.units ?? null,
      annualRentalIncomeCents: rent.annual ?? null,
      ...(rent.incomplete ? { incomeBasis: "Incomplete rent roll" } : {}),
      ...(rentRoll.length ? { rentRoll } : {}),
    }} book={book} session={session}/>;
  }
  if (field.endsWith("Cents")) return money(Number(value));
  if (field.endsWith("Bps")) return `${Number(value) / 100}%`;
  if (/Date$|At$|^dateOf/.test(field)) return dateLabel(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && /phone$|^mobile$/i.test(field))
    return <PhoneLink number={value} className="agency-text-link" />;
  if (typeof value === "string" && field.endsWith("Id")) {
    const member = session.members.find((m) => m.id === value);
    const related = Object.values(book)
      .flat()
      .find((r) => r.id === value);
    return member?.name || (related ? recordTitle(related) : value);
  }
  if (Array.isArray(value))
    return (
      <ul className="agency-value-list">
        {value.map((item, index) => (
          <li key={index}>
            <DetailValue
              field={field.endsWith("Ids") ? field.slice(0, -1) : field}
              value={item}
              book={book}
              session={session}
            />
          </li>
        ))}
      </ul>
    );
  if (value && typeof value === "object")
    return (
      <span className="agency-nested-values">
        {Object.entries(value)
          .filter(([key, v]) => key !== "id" && v !== "" && v !== null)
          .map(([key, v]) => (
            <span key={key}>
              <small>{detailLabel(key)}</small>
              <DetailValue
                field={key}
                value={v}
                book={book}
                session={session}
              />
            </span>
          ))}
      </span>
    );
  return typeof value === "string"
    ? [
        "status",
        "stage",
        "billing",
        "priority",
        "kind",
        "method",
        "type",
      ].includes(field)
      ? human(value)
      : value
    : String(value ?? "—");
}
export function RecordRevisions({
  record,
  book,
  session,
}: {
  record: AmsRecord;
  book: Book;
  session: AgencySession;
}) {
  const [revision, setRevision] = useState<AmsRecord | null>(null);
  const [error, setError] = useState("");
  async function load(value: string) {
    if (!value) {
      setRevision(null);
      return;
    }
    try {
      const result = await request<{ record: AmsRecord }>(
        `records/${record.kind}/${record.id}/revisions/${value}`,
      );
      setRevision(result.record);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load revision.");
    }
  }
  return (
    <section className="agency-revisions">
      <h3>Saved history</h3>
      <p>
        Revisions preserve the record as it was saved. Audit history adds the
        actor, action, and reason.
      </p>
      <select
        aria-label="View saved revision"
        value={revision?.revision || ""}
        onChange={(e) => void load(e.target.value)}
      >
        <option value="">Choose a revision</option>
        {Array.from(
          { length: Math.min(record.revision, 200) },
          (_, i) => record.revision - i,
        ).map((number) => (
          <option key={number} value={number}>
            Revision {number}
          </option>
        ))}
      </select>
      {error && <p role="alert">{error}</p>}
      {revision && (
        <>
          <p>
            Saved {dateLabel(revision.updatedAt)} by{" "}
            {session.members.find((m) => m.id === revision.updatedBy)?.name ||
              revision.updatedBy}
          </p>
          <DetailValue
            field="revision"
            value={revision.data}
            book={book}
            session={session}
          />
        </>
      )}
    </section>
  );
}
