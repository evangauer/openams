import {
  bindingBlockers,
  bindingPhase,
  outstandingRequirements,
  type AmsBinding,
  type AmsBindingAction,
  type AmsIssuedPolicy,
  type AmsMember,
} from "@openams/contracts";
import type { AmsRecord, Book } from "./model";
import type { Opportunity } from "./opportunity-model";
import { carrierOwners } from "./renewal-steps";

export function currentBinding(d: Opportunity["data"]) {
  const b = d.binding;
  return !d.closedAt && b && !b.stopped && !b.reconciliation ? b : undefined;
}

export function bindingDue(b: AmsBinding) {
  if (b.stopped || b.reconciliation) return null;
  const dates = b.conditions
    .filter((c) => c.status === "open")
    .map((c) => c.dueDate);
  if (b.download?.followUpOn) dates.push(b.download.followUpOn);
  if (b.reviewOn) dates.push(b.reviewOn);
  return dates.sort()[0] || null;
}

/** What is next on bind work. `bindingDue` says by when. */
export function bindingTask(b: AmsBinding) {
  const due = bindingDue(b);
  const phase = bindingPhase(b);
  const open = bindingBlockers(b, phase === "selected" ? "request" : "issue");
  const conditionDue = open.some((c) => c.dueDate === due);
  if (phase === "stopped") return "Tracking ended";
  if (phase === "reconciled") return "Term reconciled";
  if (b.download?.status === "held") return "Carrier download on hold";
  if (b.confirmation?.assessment.status === "review")
    return "Review confirmation differences";
  if (open.length && (phase !== "requested" || conditionDue))
    return `${open.length} open condition${open.length === 1 ? "" : "s"}`;
  if (phase === "selected")
    return b.recipient ? "Review bind request" : "Prepare bind request";
  return phase === "requested" ? "Awaiting confirmation" : "Review issued term";
}

export function blockers(
  record: Opportunity,
  b: AmsBinding,
  applicant: string,
) {
  const d = record.data;
  return [
    ...(!b.request && applicant !== b.applicant
      ? [
          "The applicant name changed. Check the account and record a new choice if needed.",
        ]
      : []),
    ...(d.missingInfo ? [d.missingInfo] : []),
    ...outstandingRequirements(d.preparation, b.marketId).map((r) => r.label),
    ...bindingBlockers(b, b.request ? "issue" : "request").map((c) => c.label),
  ];
}

export function bindingCommand(
  type: AmsBindingAction["type"],
  form: FormData,
  conditions: AmsBinding["conditions"],
  policies: AmsRecord<"policies">[],
  /** The issued policy, when it is entered here instead of picked. */
  issued?: AmsIssuedPolicy,
) {
  const get = (key: string) => String(form.get(key) || "");
  const confirmed = form.has("confirmed");
  switch (type) {
    case "select": {
      const id = get("proposal");
      return {
        type,
        marketId: get("marketId"),
        chosenBy: get("chosenBy"),
        decisionOn: get("decisionOn"),
        authorization: get("authorization"),
        effectiveDate: get("effectiveDate"),
        expirationDate: get("expirationDate"),
        confirmed,
        proposal:
          id === "external"
            ? {
                source: "external",
                reference: get("reference"),
                terms: get("terms"),
              }
            : { source: "comparison", documentId: id },
      };
    }
    case "plan":
      return {
        type,
        reviewOn: get("reviewOn") || null,
        recipient: get("recipient"),
        instructions: get("instructions"),
        conditions,
      };
    case "request":
    case "confirm":
      return {
        type,
        occurredOn: get("occurredOn"),
        reference: get("reference"),
        followUpOn: get("followUpOn"),
        ...(type === "confirm" && {
          assessment:
            get("assessment") === "review"
              ? { status: "review", details: get("details") }
              : { status: get("assessment") },
        }),
        confirmed,
      };
    case "reconcile": {
      const policyId = get("policyId");
      return {
        type,
        ...(issued
          ? { issued }
          : {
              policyId,
              policyVersion: policies.find((p) => p.id === policyId)?.version,
            }),
        reviewed: confirmed,
        review: get("review"),
        resolution: get("resolution"),
      };
    }
    case "stop":
      return {
        type,
        reason: get("reason"),
        reference: get("reference"),
        confirmed,
      };
  }
}

export function dueBindingReviews(
  book: Book,
  members: readonly AmsMember[],
  memberId: string,
  day: string,
) {
  const ownerOf = carrierOwners(book, members);
  const accounts = new Map(
    (
      [
        ...(book.archivedAccounts || []),
        ...(book.accounts || []),
      ] as AmsRecord<"accounts">[]
    ).map((r) => [r.id, r]),
  );
  return ((book.opportunities || []) as Opportunity[])
    .flatMap((record) => {
      const d = record.data;
      const b = currentBinding(d);
      if (record.archivedAt || !b || ownerOf(d) !== memberId) return [];
      const due = bindingDue(b);
      if (!due || due > day) return [];
      const primary =
        accounts.get(d.accountId)?.data.consolidation?.targetId || d.accountId;
      const account = accounts.get(primary);
      if (!account || account.archivedAt) return [];
      return [{ id: record.id, binding: b, due, account: account.data.name }];
    })
    .sort((a, b) => a.due.localeCompare(b.due));
}
