import { amsCanWrite, isNextTerm, policyNumberKey } from "@openams/contracts";
import { human, type AgencySession, type AmsRecord, type Book } from "./model";
import { reviewDate, serviceBook, servicingPath } from "./servicing-model";
import { marketingPath, outcomeLabel, renewalCases } from "./renewal-model";

export const canViewRenewalReport = (session: AgencySession) =>
  session.actor.role === "admin" || session.actor.role === "manager";

export function reportRows(book: Book, session: AgencySession, day: string) {
  if (!canViewRenewalReport(session)) return [];
  const team = new Map(session.members.map((m) => [m.id, m.name]));
  const members = new Map(
    session.members
      .filter((m) => m.active && amsCanWrite(m.role, "renewals"))
      .map((m) => [m.id, m.name]),
  );
  const tasks = new Map<string, Set<string>>();
  for (const t of (book.tasks ?? []) as AmsRecord<"tasks">[]) {
    const id = t.data.renewalId;
    if (
      !id ||
      !t.data.renewalReview ||
      t.archivedAt ||
      t.data.status === "done"
    )
      continue;
    const active = tasks.get(id) ?? new Set();
    active.add(t.id);
    tasks.set(id, active);
  }
  return renewalCases(
    book,
    session.carrierFilesEnabled ? { members: session.members, day } : undefined,
  ).map((c) => {
    const { record, account, closed } = c;
    const d = record.data,
      review = d.premiumReview;
    const ownerId = d.ownerId && members.has(d.ownerId) ? d.ownerId : "";
    const active = tasks.get(record.id);
    const openTasks = active?.size ?? 0;
    const expected = !closed && review && review.status !== "reviewed";
    const late =
      !closed && d.followUpDate && d.followUpDate < day ? d.followUpDate : "";
    const delay = d.firstAssignedAt
      ? Date.parse(d.firstAssignedAt) - Date.parse(record.createdAt)
      : NaN;
    const assignedMs = Number.isFinite(delay) && delay >= 0 ? delay : null;
    const waiting =
      !closed &&
      (review?.status === "waiting" ||
        d.stage === "waiting" ||
        !!d.waitingOn.trim());
    const missing = !closed && !d.nextAction.trim();
    const overdue = !closed && c.due < day;
    const issue = expected ? !active?.has(review.taskId) : openTasks > 0;
    const duplicate = openTasks > 1;
    const status = closed
      ? outcomeLabel(d.stage)
      : waiting
        ? "Waiting"
        : human(review?.status ?? d.stage);
    const flags = [
      overdue && "Overdue",
      !closed && !ownerId && "Unassigned",
      missing && "No next action",
      c.attention && "Needs review",
      c.download && "Download issue",
      duplicate && "Duplicate tasks",
      issue && (expected ? "Missing task" : "Unexpected task"),
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      id: record.id,
      name: account.data.name,
      title: d.title,
      ownerId,
      owner:
        members.get(ownerId) ??
        (closed ? team.get(d.ownerId ?? "") || "Unknown" : "Unassigned"),
      expires: d.expirationDate,
      status,
      stage: d.stage,
      closed,
      closedAt: d.closedAt,
      assignedMs,
      due: closed ? "" : c.due,
      followUp: d.followUpDate ?? "",
      overdue,
      waiting,
      missing,
      flags,
      overdueDate: d.firstOverdueDate || late,
      openTasks,
      duplicate,
      issue,
      review: !!c.attention,
      download: !!c.download,
      handoff: !!expected,
      action: closed ? d.outcomeReason : d.nextAction,
      checkIn: d.checkIn,
      path: marketingPath(record.id, c.attention?.id ?? c.download?.id),
      downloadPath: c.download && marketingPath(record.id, c.download.id),
      policies: c.lines
        .map((l) => l.policy?.data.number)
        .filter(Boolean)
        .join(", "),
    };
  });
}
export type ReportRow = ReturnType<typeof reportRows>[number];
export const segments = {
  all: "All cases",
  open: "Open",
  overdue: "Overdue now",
  waiting: "Waiting",
  unassigned: "Unassigned",
  missing: "Missing next action",
  handoff: "Open handoffs",
  review: "Needs review",
  download: "Download issues",
  late: "Follow-up past due at least once",
  duplicate: "Duplicate review tasks",
  issue: "Other task issues",
  measured: "Timed assignments",
  side: "Side message needed",
  previous: "Previous system used",
  closed: "Closed",
  renewed: "Fully renewed",
  partial: "Partially renewed",
  lost: "Lost",
  without: "Closed without a spreadsheet",
  unknown: "Spreadsheet use unknown",
};
export type Segment = keyof typeof segments;
export function matches(row: ReportRow, segment: Segment) {
  switch (segment) {
    case "all":
      return true;
    case "open":
      return !row.closed;
    case "unassigned":
      return !row.closed && !row.ownerId;
    case "late":
      return !!row.overdueDate;
    case "measured":
      return row.assignedMs !== null;
    case "side":
      return row.checkIn?.sideMessage === "yes";
    case "previous":
      return row.checkIn?.previousSystem === "yes";
    case "without":
      return row.closed && row.checkIn?.spreadsheet === "no";
    case "unknown":
      return (
        row.closed && (!row.checkIn || row.checkIn.spreadsheet === "unknown")
      );
    case "renewed":
    case "partial":
    case "lost":
      return row.stage === segment;
    default:
      return row[segment];
  }
}
export function summarize(rows: ReportRow[]) {
  const counts = Object.fromEntries(
    (Object.keys(segments) as Segment[]).map((k) => [
      k,
      rows.filter((r) => matches(r, k)).length,
    ]),
  ) as Record<Segment, number>;
  const times = rows
    .flatMap((r) => (r.assignedMs === null ? [] : [r.assignedMs]))
    .sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  const median = times.length
    ? (times[mid] + times[Math.floor((times.length - 1) / 2)]) / 2
    : null;
  const sideKnown = rows.filter(
    (r) => r.checkIn && r.checkIn.sideMessage !== "unknown",
  ).length;
  const previousKnown = rows.filter(
    (r) => r.checkIn && r.checkIn.previousSystem !== "unknown",
  ).length;
  return { counts, median, sideKnown, previousKnown };
}
export function elapsed(ms: number | null) {
  if (ms === null) return "—";
  if (!ms) return "At creation";
  if (ms < 60000) return "<1 min";
  if (ms < 3600000) return Math.floor(ms / 60000) + " min";
  if (ms < 86400000) return (ms / 3600000).toFixed(1) + " hr";
  return (ms / 86400000).toFixed(1) + " days";
}
export function reportCsv(rows: ReportRow[], day: string) {
  const headings = [
    "As of",
    "Case ID",
    "Account",
    "Renewal",
    "Policies",
    "Expires",
    "Owner",
    "Status",
    "Earliest due",
    "Follow-up",
    "First overdue follow-up",
    "First assignment (seconds)",
    "Open review tasks",
    "Flags",
    "Next action or outcome",
    "Closed at (UTC)",
    "Side message needed",
    "Spreadsheet used",
    "Previous system used",
    "Reason",
  ];
  return [
    headings,
    ...rows.map((r) => [
      day,
      r.id,
      r.name,
      r.title,
      r.policies,
      r.expires,
      r.owner,
      r.status,
      r.due,
      r.followUp,
      r.overdueDate,
      r.assignedMs === null ? "" : r.assignedMs / 1000,
      r.openTasks,
      r.flags,
      r.action,
      r.closedAt,
      r.checkIn?.sideMessage || "unknown",
      r.closed ? r.checkIn?.spreadsheet || "unknown" : "",
      r.checkIn?.previousSystem || "unknown",
      r.checkIn?.reason,
    ]),
  ];
}

export function workload(rows: ReportRow[], day: string) {
  const groups = new Map<
    string,
    {
      id: string;
      name: string;
      open: number;
      overdue: number;
      today: number;
      waiting: number;
    }
  >();
  for (const row of rows) {
    if (row.closed) continue;
    const group = groups.get(row.ownerId) ?? {
      id: row.ownerId,
      name: row.owner,
      open: 0,
      overdue: 0,
      today: 0,
      waiting: 0,
    };
    group.open++;
    if (row.overdue) group.overdue++;
    if (row.due === day) group.today++;
    if (row.waiting) group.waiting++;
    groups.set(group.id, group);
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.overdue - a.overdue || b.open - a.open || a.name.localeCompare(b.name),
  );
}

/** Look beyond cases: a newly imported term may have neither a win nor a service request. */
export function upcomingWithoutCase(
  book: Book,
  session: AgencySession,
  day: string,
) {
  if (!canViewRenewalReport(session)) return [];
  const { terms } = serviceBook(book, session.members, day, session.timeZone);
  const owners = new Map(session.members.map((m) => [m.id, m.name]));
  const replaced = new Set<string>();
  const sameNumber = new Map<string, AmsRecord<"policies">[]>();
  for (const { policy, account } of terms.values()) {
    const key = policyNumberKey(policy.data.number);
    const same = sameNumber.get(key);
    if (same) same.push(policy);
    else sameNumber.set(key, [policy]);
    const prior = policy.data.previousPolicyId;
    if (
      prior &&
      policy.data.status === "active" &&
      terms.get(prior)?.account.id === account.id
    )
      replaced.add(prior);
  }
  const noteOn = (policy: AmsRecord<"policies">) => {
    if (replaced.has(policy.id)) return "Check linked replacement";
    const same = sameNumber.get(policyNumberKey(policy.data.number)) ?? [];
    if (same.some((next) => isNextTerm(next, policy)))
      return "Next term on file, not linked";
    return policy.data.nonrenewal ? "Check nonrenewal notice" : "Review policy";
  };
  return [...terms.values()]
    .filter(
      (t) => t.eligible && !t.renewals.length && reviewDate(t.policy) <= day,
    )
    .map(({ policy: p, account, ownerId }) => ({
      id: p.id,
      path: servicingPath(p.id),
      account: account.data.name,
      owner: owners.get(ownerId ?? "") || "No suggested owner",
      number: p.data.number,
      line: p.data.line,
      expires: p.data.expirationDate,
      carrier: p.data.carrier,
      premium: p.data.premiumCents,
      note: noteOn(p),
    }))
    .sort(
      (a, b) =>
        a.expires.localeCompare(b.expires) ||
        a.account.localeCompare(b.account),
    );
}
