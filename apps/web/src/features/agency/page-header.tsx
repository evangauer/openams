import type { ReactNode } from "react";
import { dateLabel, dueLabel } from "./model";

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

/**
 * The day someone owes work. Once it has passed it turns red and says how late it is,
 * unless the work is finished. Every list shows it this way.
 */
export function DueDate({
  date,
  day,
  done,
}: {
  date: string;
  day: string;
  done?: boolean;
}) {
  return (
    <time
      dateTime={date}
      title={dateLabel(date)}
      className={!done && date < day ? "agency-overdue" : undefined}
    >
      {done ? dateLabel(date) : dueLabel(date, day)}
    </time>
  );
}

/** The same in a record's details, where there is room for the day as well. */
export function DueDay({
  date,
  day,
  done,
}: {
  date: string;
  day: string;
  done?: boolean;
}) {
  return (
    <>
      {dateLabel(date)}
      {!done && date <= day && (
        <>
          {" · "}
          <DueDate date={date} day={day} />
        </>
      )}
    </>
  );
}

/** What is next on something, and by when. */
export interface Step {
  text: string;
  date?: string | null;
  more?: string;
}
export function NextStep({ step, day }: { step: Step; day: string }) {
  return (
    <span className="agency-step">
      <span title={step.text}>{step.text}</span>
      {step.date && (
        <span>
          {" · "}
          <DueDate date={step.date} day={day} />
        </span>
      )}
      {step.more && <span>{` · ${step.more}`}</span>}
    </span>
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
