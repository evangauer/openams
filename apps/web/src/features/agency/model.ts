import { workspaceHeaders } from "./workspace-tenant";
import { AMS_HISTORY_KINDS, amsCalendarDate } from "@openams/contracts";
import type {
  AmsActor,
  AmsKind,
  AmsMember,
  AmsRecord,
  AmsCommand,
  AmsCommandResult,
  AmsPage,
} from "@openams/contracts";
export type { AmsKind, AmsRecord, AmsCommand, AmsMember };
export interface AgencySession {
  portalEnabled?: boolean;
  actor: AmsActor;
  workspaceName: string;
  timeZone?: string;
  certificateTemplateHashes?: string[];
  carrierAssignmentsEnabled?: boolean;
  carrierFilesEnabled?: boolean;
  /** Carrier file keys that are refusing uploads (issuer lost access, or expired). */
  carrierKeysPaused?: number;
  /** Change files among the latest receipts that no one has checked yet. */
  carrierChangesWaiting?: number;
  /** Documents from carriers that nobody has filed to a policy yet. */
  carrierDocumentsWaiting?: number;
  /** This person can create and revoke access keys (docs/access-keys.md). */
  productFeedbackTo?: string;
  accessKeysEnabled?: boolean;
  mailboxReviewEnabled?: boolean;
  /** This person can write email from an account. Sending also needs a connected mailbox. */
  outgoingMailEnabled?: boolean;
  /** Hosted forms are available; publishing may still be off (the public demo). */
  formsEnabled?: boolean;
  formPublishingEnabled?: boolean;
  /** Seconds until this sign-in session expires, where sessions do (hosted sign-in). */
  sessionSecondsLeft?: number;
  /** Team chat and presence are available in this environment. */
  chatEnabled?: boolean;
  calendarConfigured?: boolean;
  defaultOwnerId?: string | null;
  demoAvailable?: boolean;
  demo?: {
    tenantId: string;
    startedAt: string;
    accountId: string;
    policyId: string;
    renewalId: string;
    taskId: string;
    emailId: string;
    serviceId: string;
  } | null;
  members: AmsMember[];
  readableKinds: AmsKind[];
  writableKinds: AmsKind[];
}
/** A symbol, so walking the book's records never meets it. */
export const HISTORY = Symbol("history");
export type Book = Partial<Record<AmsKind, AmsRecord[]>> & {
  /** Reference context only; archived accounts stay out of active lists and pickers. */
  archivedAccounts?: AmsRecord<"accounts">[];
  /** Accounts whose history (historyKinds) is loaded, by historyKey. See history.tsx. */
  [HISTORY]?: ReadonlySet<string>;
};
/**
 * Kinds that grow for as long as the agency works. The book never holds all of them:
 * `book.notes` and the rest are only what has been loaded for the accounts in HISTORY,
 * plus the files open renewals point to. Never count or list them across the agency.
 */
export const historyKinds: readonly AmsKind[] = AMS_HISTORY_KINDS;
export const isHistoryKind = (kind: AmsKind) => historyKinds.includes(kind);
export function findAccount(book: Book, id: string | null | undefined) {
  return (book.accounts?.find((record) => record.id === id) ||
    book.archivedAccounts?.find((record) => record.id === id)) as
    | AmsRecord<"accounts">
    | undefined;
}
export const titles: Record<AmsKind, string> = {
  workspace: "Agency setup",
  accounts: "Accounts",
  contacts: "Contacts",
  exposures: "Exposures",
  policies: "Policy terms",
  policychanges: "Scheduled endorsements",
  opportunities: "Opportunities",
  carrierwork: "Download exceptions",
  carrierchanges: "Carrier changes",
  downloadreviews: "Download reviews",
  marketactivities: "Market activity",
  carriers: "Carriers and markets",
  renewals: "Renewals",
  renewalsheets: "Renewal sheets",
  tasks: "Tasks",
  notes: "Activity notes",
  reminders: "Reminders",
  correspondence: "Correspondence",
  services: "Service requests",
  claims: "Claims",
  documents: "Documents",
  certificates: "Certificates",
  certificateholders: "Certificate holders",
  certificatetemplates: "Certificate templates",
  applicationtemplates: "Application templates",
  invoices: "Invoices",
  payments: "Receipts & payments",
  commissions: "Direct-bill commissions",
  journals: "General ledger",
  statements: "Carrier statements",
  producerpay: "Producer statements",
  accounting: "Accounting setup",
  suggestions: "Suggestions",
  forms: "Forms",
  formsubmissions: "Form submissions",
};
export const singular: Record<AmsKind, string> = {
  workspace: "agency setup",
  accounts: "account",
  contacts: "contact",
  exposures: "exposure",
  policies: "policy term",
  policychanges: "scheduled endorsement",
  opportunities: "opportunity",
  carrierwork: "download exception",
  carrierchanges: "carrier change batch",
  downloadreviews: "download review",
  marketactivities: "market activity",
  carriers: "carrier or market",
  renewals: "renewal",
  renewalsheets: "renewal sheet",
  tasks: "task",
  notes: "activity note",
  reminders: "reminder",
  correspondence: "filed email",
  services: "service request",
  claims: "claim",
  documents: "document",
  certificates: "certificate request",
  certificateholders: "certificate holder",
  certificatetemplates: "certificate template",
  applicationtemplates: "application template",
  invoices: "invoice",
  payments: "payment",
  commissions: "commission",
  journals: "journal",
  statements: "carrier statement",
  producerpay: "producer statement",
  accounting: "accounting setup",
  suggestions: "suggestion",
  forms: "form",
  formsubmissions: "form submission",
};
export const human = (value: string) =>
  value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .replace(/^./, (char) => char.toUpperCase());
export const today = (timeZone = "UTC") =>
  amsCalendarDate(new Date(), timeZone);
export const money = (cents: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(cents / 100);
export const dateLabel = (value: unknown) =>
  typeof value === "string" && value
    ? new Date(
        value.length > 10 ? value : `${value}T12:00:00`,
      ).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "—";
/** "4 days overdue", "Due today", or the date while it is still to come. */
export function dueLabel(due: string, day: string) {
  if (due === day) return "Due today";
  if (due > day) return dateLabel(due);
  const days = (Date.parse(day) - Date.parse(due)) / 86400000;
  return days + " " + (days === 1 ? "day" : "days") + " overdue";
}
/** What happened, in one line. People know a claim by that, not by its number. */
function claimTitle({ description }: AmsRecord<"claims">["data"]) {
  const [line] = description.trim().split("\n");
  return line.length > 90 ? line.slice(0, 89).trimEnd() + "…" : line;
}
/** The number the carrier gave it, for the line under what happened. */
export const claimLabel = ({ data }: AmsRecord<"claims">) =>
  data.claimNumber ? `Claim ${data.claimNumber}` : "Claim, no carrier number yet";
export function recordTitle(record: AmsRecord) {
  if (record.kind === "claims")
    return claimTitle((record as AmsRecord<"claims">).data);
  const d = record.data as Record<string, unknown>;
  return String(
    d.name ||
      d.title ||
      d.subject ||
      d.holderName ||
      d.number ||
      d.reference ||
      (record.kind === "notes" ? d.body : d.description) ||
      (record.kind === "commissions"
        ? `${d.carrier} · ${human(String(d.transaction))}`
        : singular[record.kind]),
  );
}
export function recordAccount(record: AmsRecord) {
  return record.kind === "accounts"
    ? record.id
    : "accountId" in record.data
      ? record.data.accountId
      : null;
}
/** Raised on window when the API refuses a request because of the agency's access state. */
export const ACCESS_REFUSED_EVENT = "openams:access-refused";
export class AgencyRequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
/**
 * Raised on window when a workspace request shows the person can't continue in this tab:
 * their session ended (401), or their membership of the agency did (403). The workspace
 * pauses background work and explains, instead of each feature retrying on its own.
 */
export const SESSION_ENDED_EVENT = "openams:session-ended";
export type SessionEndReason = "signed_out" | "access_ended";
export interface SessionEndedDetail {
  reason: SessionEndReason;
}
/** Why a refusal ends the session in this tab, or null when it doesn't. */
export function sessionEndReason(
  status: number,
  code: string,
): SessionEndReason | null {
  if (status === 401) return "signed_out";
  if (
    status === 403 &&
    (code === "membership_inactive" || code === "agency_required")
  )
    return "access_ended";
  return null;
}
/** Tells the workspace a request was refused because the session ended. */
export function announceSessionEnded(reason: SessionEndReason) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<SessionEndedDetail>(SESSION_ENDED_EVENT, {
      detail: { reason },
    }),
  );
}
/** A signed-in person coming back is the same one only with the same agency. */
export function sameActor(
  a: Pick<AmsActor, "userId" | "tenantId">,
  b: Pick<AmsActor, "userId" | "tenantId"> | null | undefined,
) {
  return Boolean(b) && a.userId === b!.userId && a.tenantId === b!.tenantId;
}
/**
 * After a session ended: has this person come back? Asks the workspace session directly
 * (not through request(), which would announce the ended session again).
 * "resume": the same person and agency, so this tab can carry on as it is.
 * "other_person": someone else is signed in now; nothing in this tab is theirs.
 * "signed_out": the session (or membership) is refused.
 * "unknown": the check couldn't tell (offline, service unavailable); ask again later.
 */
export type SessionRecovery =
  | { kind: "resume"; secondsLeft?: number }
  | { kind: "other_person" | "signed_out" | "unknown" };
export async function checkSessionRecovery(
  actor: Pick<AmsActor, "userId" | "tenantId">,
): Promise<SessionRecovery> {
  const response = await fetch("/api/agency/session", { cache: "no-store", headers: workspaceHeaders() }).catch(() => null);
  if (!response) return { kind: "unknown" };
  const next = (await response.json().catch(() => null)) as
    | (Partial<AgencySession> & { error?: string; code?: string })
    | null;
  if (!response.ok)
    return {
      kind: sessionEndReason(response.status, next?.error || next?.code || "")
        ? "signed_out"
        : "unknown",
    };
  if (!next?.actor || typeof next.actor.userId !== "string")
    return { kind: "unknown" };
  if (!sameActor(actor, next.actor)) return { kind: "other_person" };
  return {
    kind: "resume",
    ...(typeof next.sessionSecondsLeft === "number"
      ? { secondsLeft: next.sessionSecondsLeft }
      : {}),
  };
}
/** Used when a refusal carries no message of its own; the API's messages take precedence. */
const STATUS_MESSAGES: Record<number, string> = {
  413: "This is more than your agency can store or send at once. Nothing was saved.",
  429: "Your agency is making too many requests right now. Wait a moment and try again.",
};
/** The agency service's answer, or the reason it gave for refusing. */
async function answer(path: string, init?: RequestInit) {
  const response = await fetch(`/api/agency/${path}`, {
    ...init,
    headers: workspaceHeaders(init?.headers),
    cache: "no-store",
  });
  if (response.ok) return response;
  const value = await response.json().catch(() => ({}));
  // A change refused because of the agency's access state (external access control):
  // tell the hosted shell so it can explain why and offer a way to restore access.
  if (
    response.status === 402 &&
    typeof value.error === "string" &&
    value.error.startsWith("access_") &&
    typeof window !== "undefined"
  )
    window.dispatchEvent(
      new CustomEvent(ACCESS_REFUSED_EVENT, {
        detail: { code: value.error, message: value.message },
      }),
    );
  const code = value.error || value.code || "request_failed";
  const ended = sessionEndReason(response.status, code);
  if (ended) announceSessionEnded(ended);
  throw new AgencyRequestError(
    response.status,
    code,
    value.message ||
      STATUS_MESSAGES[response.status] ||
      value.error ||
      "The request failed.",
  );
}
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await answer(path, init);
  return (await response.json().catch(() => ({}))) as T;
}
/** A request that is answered with a file. */
export const requestFile = async (path: string, init?: RequestInit) =>
  (await answer(path, init)).blob();
export async function command(input: AmsCommand) {
  return request<AmsCommandResult>("commands", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}
/** One page, tried again once when the service is briefly unavailable or busy. */
async function readPage(path: string, signal: AbortSignal) {
  const read = () => request<AmsPage<AmsRecord>>(path, { signal });
  return read().catch(async (error: unknown) => {
    const wait =
      error instanceof AgencyRequestError
        ? { 503: 250, 429: 10_000 }[error.status]
        : undefined;
    if (!wait) throw error;
    await new Promise((resolve) => setTimeout(resolve, wait));
    signal.throwIfAborted();
    return read();
  });
}
/**
 * Every record a list request matches, following each cursor to the end. Never silently
 * turns a partial read into a total or an incomplete picker: it finishes or it throws.
 */
export async function readAll(
  kind: AmsKind,
  filters: Record<string, string>,
  signal: AbortSignal,
  progress?: (count: number) => void,
): Promise<AmsRecord[]> {
  const records: AmsRecord[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({
      limit: "500",
      ...filters,
      ...(cursor ? { cursor } : {}),
    });
    const page: AmsPage<AmsRecord> = await readPage(
      `records/${kind}?${query}`,
      signal,
    );
    records.push(...page.items);
    cursor = page.nextCursor;
    progress?.(records.length);
  } while (cursor);
  return records;
}
export const readArchived = (
  kind: AmsKind,
  signal: AbortSignal,
  accountId?: string,
) =>
  readAll(
    kind,
    { includeArchived: "only", ...(accountId ? { accountId } : {}) },
    signal,
  );
/** The files open renewal reviews were based on: the worklists check their versions. */
async function readOfferFiles(book: Book, signal: AbortSignal) {
  const ids = [
    ...new Set(
      ((book.renewals || []) as AmsRecord<"renewals">[]).flatMap((r) =>
        (r.data.premiumReview?.offers || []).flatMap((offer) =>
          offer.document ? [offer.document.id] : [],
        ),
      ),
    ),
  ];
  const files: AmsRecord[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const page = await readPage(
      `records/documents?ids=${ids.slice(start, start + 100).join(",")}`,
      signal,
    );
    files.push(...page.items);
  }
  return files;
}
export async function readBook(
  session: AgencySession,
  signal: AbortSignal,
): Promise<Book> {
  // Working records load in full, whatever their number, because the queues, reports
  // and pickers total them. History is read per account or a page at a time.
  const pairs = [];
  const kinds = session.readableKinds.filter((kind) => !isHistoryKind(kind));
  for (let start = 0; start < kinds.length; start += 4) {
    const batch = kinds.slice(start, start + 4);
    pairs.push(...await Promise.all(batch.map(async (kind) =>
      [
        kind,
        await readAll(
          kind,
          kind === "accounts" ? { includeArchived: "true" } : {},
          signal,
        ),
      ] as const,
    )));
  }
  const book: Book = Object.fromEntries(pairs);
  for (const kind of historyKinds)
    if (session.readableKinds.includes(kind)) book[kind] = [];
  if (book.documents) book.documents = await readOfferFiles(book, signal);
  if (book.accounts) {
    book.archivedAccounts = book.accounts.filter(
      (record) => record.archivedAt,
    ) as AmsRecord<"accounts">[];
    book.accounts = book.accounts.filter((record) => !record.archivedAt);
  }
  return book;
}
/** Adds records to the book, keeping whichever copy of each is the later revision. */
export function mergeRecords(book: Book, kind: AmsKind, records: AmsRecord[]) {
  const rows = new Map((book[kind] || []).map((row) => [row.id, row]));
  for (const record of records) {
    const known = rows.get(record.id);
    if (!known || known.revision <= record.revision) rows.set(record.id, record);
  }
  return [...rows.values()].filter((row) => !row.archivedAt);
}

/** Who wrote a note: the source system's author for imported history. */
export function noteAuthor(record: AmsRecord<"notes">, session: Pick<AgencySession, "members">) {
  const origin = record.data.importOrigin;
  if (origin) return origin.sourceAuthor || `Imported from ${origin.source}`;
  return (
    session.members.find((member) => member.id === record.createdBy)?.name ||
    "Former teammate"
  );
}
