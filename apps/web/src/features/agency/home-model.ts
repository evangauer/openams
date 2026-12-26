import { sheetWork } from "./renewal-steps";
import { canonicalAccountId } from "./account-identity-model";
import { isRenewalClosed } from "@openams/contracts";
import { human, recordTitle, type AmsRecord, type Book } from "./model";
import { marketingPath, renewalCases } from "./renewal-model";

export type HomeWork = {
  record: AmsRecord;
  type: "Task" | "Renewal" | "Service";
  title: string;
  /** What is happening now: the waiting reason or the next step. */
  detail: string;
  due: string;
  ownerId: string | null;
  status: string;
  waiting: boolean;
  /** Opens the renewal review, the same place the queue and the report open. */
  path?: string;
};

/**
 * Open work for My day. A renewal and the follow-up task of its premium review
 * are one piece of work, so they share one row that opens the review.
 */
export function homeWork(book: Book): HomeWork[] {
  const cases = new Map(renewalCases(book).map((c) => [c.record.id, c]));
  const covered = new Set<string>();
  const items: HomeWork[] = [];
  for (const record of (book.renewals || []) as AmsRecord<"renewals">[]) {
    const d = record.data;
    if (record.archivedAt || isRenewalClosed(d.stage)) continue;
    const review = d.premiumReview;
    if (review) covered.add(review.taskId);
    const waitingOn = (d.waitingOn || "").trim();
    const waiting =
      review?.status === "waiting" || d.stage === "waiting" || !!waitingOn;
    const found = cases.get(record.id);
    items.push({
      record,
      type: "Renewal",
      title: d.title,
      detail: waiting
        ? ["Waiting", waitingOn, d.nextAction !== waitingOn && d.nextAction]
            .filter(Boolean).join(" · ")
        : d.nextAction || "Add a next action",
      due: d.followUpDate || d.expirationDate || "",
      ownerId: d.ownerId ?? null,
      status: waiting
        ? "waiting"
        : review && review.status !== "reviewed"
          ? review.status
          : d.stage || "review",
      waiting,
      ...(found && {
        path: marketingPath(
          record.id,
          found.attention?.id ?? found.download?.id,
        ),
      }),
    });
  }
  for (const record of sheetWork(book)) {
    const d = record.data;
    items.push({
      record, type: "Renewal", title: d.nextAction, detail: "Renewal sheet",
      due: d.dueDate || d.expirationDate, ownerId: d.ownerId,
      waiting: false, status: "open",
      path: `renewals/sheet/${canonicalAccountId(book, d.accountId)}/${d.expirationDate}`,
    });
  }
  for (const record of (book.tasks || []) as AmsRecord<"tasks">[]) {
    const d = record.data;
    if (record.archivedAt || d.status === "done" || covered.has(record.id))
      continue;
    items.push({
      record,
      type: "Task",
      title: recordTitle(record),
      detail: "",
      due: d.dueDate || "",
      ownerId: d.ownerId ?? null,
      status: d.status || "open",
      waiting: d.status === "waiting",
    });
  }
  for (const record of (book.services || []) as AmsRecord<"services">[]) {
    const d = record.data;
    if (record.archivedAt || d.status === "completed") continue;
    items.push({
      record,
      type: "Service",
      title: recordTitle(record),
      detail: "",
      due: d.dueDate || "",
      ownerId: d.ownerId ?? null,
      status: d.status || "open",
      waiting: d.status === "waiting",
    });
  }
  return items.sort((a, b) =>
    (a.due || "9999").localeCompare(b.due || "9999"),
  );
}

/** One status word per row. "Needs you" is only for the signed-in owner. */
export function homeStatus(
  item: Pick<HomeWork, "waiting" | "due" | "ownerId" | "status">,
  me: string,
  day: string,
  soon: boolean,
): { label: string; tone?: "off" | "you" } {
  if (item.waiting) return { label: "Waiting", tone: "off" };
  if (item.due && item.due < day) return { label: "Overdue", tone: "you" };
  if (item.ownerId === me && soon) return { label: "Needs you", tone: "you" };
  return { label: soon ? "Due soon" : human(item.status) };
}
