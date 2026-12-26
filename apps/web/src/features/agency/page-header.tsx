import type { ReactNode } from "react";

export function PageHeader({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="agency-page-header">
      <div>
        <div className="agency-overline">{eyebrow}</div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}

/** Keep the same due and overdue cues when a phone collapses the work list. */
export function DueSummary({
  rows,
  day,
}: {
  rows: { due: string | null }[];
  day: string;
}) {
  const overdue = rows.filter((row) => row.due && row.due < day).length;
  const today = rows.filter((row) => row.due === day).length;
  return (
    <small className="agency-due-summary">
      {overdue > 0 && <b>{overdue} overdue</b>}
      {overdue > 0 && today > 0 && " · "}
      {today > 0 && `${today} due today`}
    </small>
  );
}
