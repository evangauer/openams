import {
  amsCalendarDate,
  isRenewalClosed,
  isRenewalOf,
  amsCanWrite,
  amsPolicyStatusAt,
  opportunityDueDate,
  type AmsMember,
  type AmsPostBind,
} from "@openams/contracts";
import { coverageText } from "./contents-model";
import { dateLabel, money, type AmsRecord, type Book } from "./model";

export type Term = AmsRecord<"policies">;
export type Request = AmsRecord<"services">;
export type Work = Request & {
  data: Request["data"] & { postBind: AmsPostBind };
};
type Renewal = AmsRecord<"renewals">;
type Win = AmsRecord<"opportunities">;
type Account = AmsRecord<"accounts">;
export type Action =
  | "delivery"
  | "requirement"
  | "endorsement"
  | "renewal"
  | "followUp"
  | "submit"
  | "deliver"
  | "resolve";
export const servicingPath = (id?: string) =>
  id ? `services/postbind/${id}` : "services/postbind";
export const isOpenRenewal = (r: Renewal) => !isRenewalClosed(r.data.stage);
export const reviewDate = (p: Term, day = "") =>
  opportunityDueDate(
    { mode: "expiration", nextExpiration: p.data.expirationDate, leadDays: 90 },
    day,
  )!;
export const canOwn = (member: AmsMember) =>
  member.active && amsCanWrite(member.role, "services");
export const serviceKinds = {
  delivery: "Policy delivery",
  requirement: "Requirement",
  endorsement: "Endorsement",
};
export type ServiceTerm = {
  policy: Term;
  account: Account;
  ownerId?: string;
  win?: Win;
  eligible: boolean;
  requests: Work[];
  renewals: Renewal[];
  latestDelivery?: Work;
};
export type ServiceRow = {
  term: ServiceTerm;
  title: string;
  detail: string;
  ownerId?: string;
  due: string;
  kind: "handoff" | "request" | "renewal";
  renewalId?: string;
};

export function deliveryHolds(r: Work, items: Work[]) {
  const ids = r.data.postBind.blockingIds || [];
  return ids.flatMap((id) => {
    const item = items.find((x) => x.id === id);
    return item?.data.postBind.blocksId === r.id &&
      ["satisfied", "waived"].includes(
        item.data.postBind.closure?.outcome || "",
      )
      ? []
      : [item?.data.title || "Unavailable requirement"];
  });
}

// Build the term index once. A policy may have several requests and may be
// included in a multi-policy renewal. Keep each work item visible separately.
export function serviceBook(
  book: Book,
  members: AmsMember[],
  day: string,
  timeZone = "UTC",
) {
  const accounts = new Map(
    (
      [...(book.archivedAccounts || []), ...(book.accounts || [])] as Account[]
    ).map((a) => [a.id, a]),
  );
  const owners = new Set(members.filter(canOwn).map((m) => m.id));
  const terms = new Map<string, ServiceTerm>();
  for (const p of (book.policies || []) as Term[]) {
    const original = accounts.get(p.data.accountId);
    const account = original?.data.consolidation
      ? accounts.get(original.data.consolidation.targetId)
      : original;
    if (
      !account ||
      account.archivedAt ||
      p.archivedAt ||
      p.data.status === "draft"
    )
      continue;
    const eligible =
      p.data.status === "active" &&
      ["scheduled", "active"].includes(amsPolicyStatusAt(p.data, day));
    terms.set(p.id, {
      policy: p,
      account,
      eligible,
      requests: [],
      renewals: [],
    });
  }
  for (const win of (book.opportunities || []) as Win[]) {
    const term = terms.get(win.data.policyId || "");
    if (
      term &&
      !win.archivedAt &&
      win.data.stage === "won" &&
      (!term.win || win.updatedAt > term.win.updatedAt)
    )
      term.win = win;
  }
  for (const r of (book.services || []) as Request[]) {
    if (!r.archivedAt && r.data.postBind)
      terms.get(r.data.policyId || "")?.requests.push(r as Work);
  }
  for (const renewal of (book.renewals || []) as Renewal[]) {
    if (renewal.archivedAt) continue;
    for (const id of renewal.data.policyIds) {
      const term = terms.get(id);
      if (term && isRenewalOf(renewal, term.policy)) term.renewals.push(renewal);
    }
  }
  const rows: ServiceRow[] = [];
  const shownRenewals = new Set<string>();
  for (const term of terms.values()) {
    const { policy: p, account, requests, win } = term;
    // One that was closed can be followed by another, which is the one to work on.
    term.renewals.sort((a, b) => Number(isOpenRenewal(b)) - Number(isOpenRenewal(a)));
    term.ownerId = [
      account.data.serviceOwnerId,
      p.data.producerId,
      win?.data.producerId,
      account.data.producerId,
    ].find((id): id is string => !!id && owners.has(id));
    const earlier = new Set(requests.map((r) => r.data.postBind.previousId));
    term.latestDelivery = requests.find(
      (r) => r.data.postBind.kind === "delivery" && !earlier.has(r.id),
    );
    requests.sort(
      (a, b) =>
        Number(!!a.data.postBind.closure) - Number(!!b.data.postBind.closure) ||
        a.data.dueDate.localeCompare(b.data.dueDate) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    for (const { data: d } of requests) {
      if (d.status === "completed") continue;
      const w = d.postBind;
      rows.push({
        term,
        title: w.kind === "requirement" ? d.title : serviceKinds[w.kind],
        detail: w.nextAction,
        ownerId: d.ownerId || undefined,
        due: d.dueDate,
        kind: "request",
      });
    }
    if (win && term.eligible && !term.latestDelivery) {
      rows.push({
        term,
        title: "Start policy delivery",
        detail: "Won opportunity · assign a handoff",
        ownerId: term.ownerId,
        due: amsCalendarDate(
          new Date(win.data.closedAt || win.updatedAt),
          timeZone,
        ),
        kind: "handoff",
      });
    }
    if (term.eligible && !term.renewals.length && (win || requests.length)) {
      const due = reviewDate(p);
      rows.push({
        term,
        title: "Prepare renewal",
        detail: "Set the review date and owner",
        due,
        ownerId: term.ownerId,
        kind: "renewal",
      });
    }
    for (const r of term.renewals) {
      if (!isOpenRenewal(r) || shownRenewals.has(r.id)) continue;
      shownRenewals.add(r.id);
      rows.push({
        term,
        title: r.data.title,
        renewalId: r.id,
        detail: r.data.nextAction || "Review expiring terms",
        due: r.data.followUpDate || r.data.expirationDate,
        ownerId: r.data.ownerId || undefined,
        kind: "renewal",
      });
    }
  }
  return {
    terms,
    rows: rows.sort(
      (a, b) =>
        a.due.localeCompare(b.due) ||
        a.term.account.data.name.localeCompare(b.term.account.data.name),
    ),
  };
}

/** The client's other current policies that expire the same day and have no renewal yet. */
export function expiringTogether(book: Book, { policy, account }: ServiceTerm, day: string) {
  const accounts = [account.id, ...account.data.consolidatedAccountIds];
  const renewals = ((book.renewals || []) as Renewal[]).filter((r) => !r.archivedAt);
  return ((book.policies || []) as Term[]).filter(
    (p) =>
      p.id !== policy.id &&
      !p.archivedAt &&
      p.data.expirationDate === policy.data.expirationDate &&
      accounts.includes(p.data.accountId) &&
      p.data.status === "active" &&
      ["scheduled", "active"].includes(amsPolicyStatusAt(p.data, day)) &&
      !renewals.some((r) => isRenewalOf(r, p)),
  );
}

export function renewalBrief(book: Book, term: ServiceTerm) {
  const { id, data: p } = term.policy;
  // Keep notes internal, limited to this term and editable before saving.
  const claims = ((book.claims || []) as AmsRecord<"claims">[]).filter(
    (r) => !r.archivedAt && r.data.policyId === id,
  );
  const changes = (
    (book.policychanges || []) as AmsRecord<"policychanges">[]
  ).filter(
    (r) =>
      !r.archivedAt && r.data.policyId === id && r.data.status === "scheduled",
  );
  const open = ((book.services || []) as Request[]).filter(
    (r) =>
      !r.archivedAt && r.data.policyId === id && r.data.status !== "completed",
  );
  const lines = [
    `${p.line} · ${p.number} · ${p.carrier} · expires ${p.expirationDate}`,
    `Premium ${money(p.premiumCents)} · ${p.exposureIds.length} vehicles, people or property · ${p.coverages.length} coverage entries`,
    `Claims on file ${claims.length} (${claims.filter((c) => c.data.status !== "closed").length} not closed) · Open service items ${open.length} · Scheduled changes ${changes.length}`,
    ...(p.nonrenewal
      ? [`Nonrenewal notice dated ${p.nonrenewal.noticeDate}`]
      : []),
    ...p.coverages
      .slice(0, 5)
      .map((c) => coverageText({ ...c, notes: "" }, book)),
    ...(p.coverages.length > 5
      ? [
          `Review ${p.coverages.length - 5} more coverage entries on the policy.`,
        ]
      : []),
    "Verify current exposures, terms, loss history and outstanding changes before marketing.",
  ];
  return lines.join("\n").slice(0, 10000);
}

export function originalsForTerm(
  book: Book,
  policyId: string,
  category: "policy" | "endorsement",
) {
  return ((book.documents || []) as AmsRecord<"documents">[]).filter(
    (d) =>
      !d.archivedAt &&
      !d.data.submissionOutput &&
      d.data.category === category &&
      (!d.data.policyId || d.data.policyId === policyId),
  );
}

export function eligibleCopies(book: Book, term: ServiceTerm, r: Work) {
  const category =
    r.data.postBind.kind === "delivery" ? "policy" : "endorsement";
  const ids = new Set([
    term.account.id,
    ...term.account.data.consolidatedAccountIds,
  ]);
  return originalsForTerm(book, term.policy.id, category).filter((d) =>
    ids.has(d.data.accountId),
  );
}

export function servicingData(
  mode: Action,
  f: FormData,
  term: ServiceTerm,
  files: AmsRecord<"documents">[],
) {
  const read = (key: string) => String(f.get(key) || "");
  const assignment = { ownerId: read("ownerId"), dueDate: read("dueDate") };
  const proof = {
    occurredOn: read("occurredOn"),
    reference: read("reference"),
    confirmed: f.has("confirmed"),
  };
  const external = {
    ...proof,
    recipient: read("recipient"),
    method: read("method"),
  };
  const d = term.latestDelivery;
  const delivery = d ? { id: d.id, version: d.version } : null;
  switch (mode) {
    case "delivery":
      return {
        type: mode,
        ...assignment,
        ...(delivery && { previous: delivery }),
        prerequisites: f.getAll("prerequisites").map((id) => ({
          id,
          version: term.requests.find((r) => r.id === id)?.version,
        })),
      };
    case "renewal":
      return {
        type: mode,
        ...assignment,
        alsoPolicyIds: f.getAll("alsoPolicyIds").map(String),
        nextAction: read("nextAction"),
        notes: read("notes"),
      };
    case "requirement":
      return {
        type: mode,
        ...assignment,
        title: read("title"),
        details: read("details"),
        ...(f.has("blocks") && { blocks: delivery }),
      };
    case "endorsement":
      return {
        type: mode,
        ...assignment,
        requestedBy: read("requestedBy"),
        receivedOn: read("receivedOn"),
        effectiveDate: read("effectiveDate"),
        reference: read("reference"),
        change: read("change"),
      };
    case "followUp":
      return {
        type: mode,
        ...assignment,
        nextAction: read("nextAction"),
        status: read("status"),
      };
    case "submit":
      return { type: mode, ...external, followUpOn: read("followUpOn") };
    case "resolve":
      return {
        type: mode,
        ...proof,
        outcome: read("outcome"),
        explanation: read("explanation"),
      };
    case "deliver": {
      const id = read("copy");
      const doc = files.find((d) => d.id === id);
      return {
        type: mode,
        ...external,
        copy:
          id === "external"
            ? { source: "external", reference: read("copyReference") }
            : { source: "document", documentId: id, sha256: doc?.data.sha256 },
      };
    }
  }
}

export function serviceDraft(term: ServiceTerm, item: Work) {
  const p = term.policy.data;
  const { request, issuance } = item.data.postBind;
  const name = term.account.data.legalName || term.account.data.name;
  const subject = `${p.line} policy ${p.number} with ${p.carrier} for ${name}`;
  if (request && !issuance)
    return `Please review the following change to ${subject}, requested for ${dateLabel(request.effectiveDate)}.\n\n${item.data.description}\n\nPlease confirm the effective date, wording, premium impact and any outstanding requirements in writing.`;
  return [
    issuance
      ? `Please review the endorsement effective ${dateLabel(issuance.effectiveDate)} for ${subject}.`
      : `Please review the policy documents for ${subject}. The policy term runs from ${dateLabel(p.effectiveDate)} to ${dateLabel(p.expirationDate)}.`,
    "Please review the named insured, dates, limits, deductibles and exclusions. Contact us with any questions or corrections.",
  ].join("\n\n");
}
