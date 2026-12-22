import {
  amsCanWrite,
  amsPolicyStatusAt,
  type AmsMember,
  type AmsPolicyService,
  type AmsPostBind,
  type AmsRecord,
  type AmsServiceProgress,
  type AmsLinkedEndorsementSchema,
} from "@openams/contracts";
import type { z } from "zod";
import { planRenewal, type RenewalContext } from "./renewal-opening.js";
import { AmsError, digest, type AmsTransaction } from "./repository.js";

type Service = AmsRecord<"services">;
type Policy = AmsRecord<"policies">;
type Scheduled = AmsRecord<"policychanges">;
type Context = {
  tx: AmsTransaction;
  today: string;
  by: string;
  at: string;
  members: AmsMember[];
  sameAccount: (a: string, b: string) => Promise<boolean>;
  renewals: RenewalContext;
};
const invalid = (message: string): never => {
  throw new AmsError(422, "invalid_servicing", message);
};
const conflict = (message: string): never => {
  throw new AmsError(409, "servicing_state", message);
};
function checkVersion(record: Policy | Service, expected: string) {
  if (record.version !== expected)
    throw new AmsError(
      409,
      "stale_record",
      "The policy or request changed. Review the current version.",
    );
}
function checkOwner(ctx: Context, ownerId: string) {
  if (
    !ctx.members.some(
      (m) => m.id === ownerId && m.active && amsCanWrite(m.role, "services"),
    )
  )
    invalid("Choose an active team member who can manage service requests.");
}
function due(ctx: Context, date: string) {
  if (date < ctx.today) invalid("Set the next review for today or later.");
}
function openRequest(r: Service, p: Policy) {
  const work = r.data.postBind;
  if (
    !work ||
    r.archivedAt ||
    work.closure ||
    r.data.status === "completed" ||
    r.data.policyId !== p.id ||
    r.data.accountId !== p.data.accountId
  )
    return conflict("Choose an open service request for this policy.");
  return work;
}
async function linked(
  ctx: Context,
  p: Policy,
  link: { id: string; version: string },
) {
  const r = await ctx.tx.get("services", link.id);
  if (
    !r ||
    r.archivedAt ||
    r.data.policyId !== p.id ||
    r.data.accountId !== p.data.accountId
  )
    return invalid("Choose a request for this policy.");
  checkVersion(r, link.version);
  return r;
}
function eligible(p: Policy, day: string) {
  return (
    p.data.status === "active" &&
    ["active", "scheduled"].includes(amsPolicyStatusAt(p.data, day))
  );
}

function title(p: Policy, label: string) {
  return `${label} · ${p.data.number} · ${p.data.line}`.slice(0, 500);
}

// Give each delivery in a chain a unique identity. Two people starting the
// same handoff cannot create two open deliveries, even on different clients.
export async function startService(
  ctx: Context,
  p: Policy,
  i: AmsPolicyService,
) {
  const term = p.data;
  if (!eligible(p, ctx.today))
    return conflict("Choose a current or upcoming issued policy.");
  checkOwner(ctx, i.ownerId);
  due(ctx, i.dueDate);
  const common = { accountId: term.accountId, ownerId: i.ownerId };
  if (i.type === "renewal") {
    if (i.dueDate >= term.expirationDate)
      return invalid("Plan the renewal review before expiration.");
    const also: Policy[] = [];
    for (const id of i.alsoPolicyIds) {
      const other = await ctx.tx.get("policies", id);
      if (
        !other ||
        other.archivedAt ||
        !eligible(other, ctx.today) ||
        other.data.expirationDate !== term.expirationDate ||
        !(await ctx.sameAccount(other.data.accountId, term.accountId))
      )
        return invalid(
          "Choose current policies on this account that expire the same day.",
        );
      also.push(other);
    }
    const plan = await planRenewal(ctx.renewals, p, also);
    return {
      kind: "renewals" as const,
      id: plan.id,
      previous: plan.previous,
      data: {
        ...plan.data,
        ownerId: i.ownerId,
        followUpDate: i.dueDate,
        nextAction: i.nextAction,
        notes: i.notes,
      },
    };
  }
  const base = { ...common, policyId: p.id, dueDate: i.dueDate };
  const work = { kind: i.type, openedRevision: p.revision };
  if (i.type === "delivery") {
    if (i.previous) {
      const previous = await linked(ctx, p, i.previous);
      if (
        previous.data.postBind?.kind !== "delivery" ||
        !previous.data.postBind.closure
      )
        return invalid("Finish the previous policy delivery first.");
    }
    const id = `delivery_${digest([p.id, i.previous?.id ?? null])}`;
    if (await ctx.tx.get("services", id))
      return conflict("A delivery already exists. Review the latest request.");
    const requirements: Service[] = [];
    for (const ref of i.prerequisites) {
      const item = await linked(ctx, p, ref);
      const detail = openRequest(item, p);
      if (
        detail.kind !== "requirement" ||
        detail.blocksId ||
        requirements.some((r) => r.id === item.id)
      )
        return invalid(
          "Choose each open, unassigned delivery requirement once.",
        );
      requirements.push(item);
    }
    return {
      kind: "services" as const,
      id,
      requirements,
      data: {
        ...base,
        type: "document",
        title: title(p, "Policy delivery"),
        postBind: {
          ...work,
          nextAction: "Review the policy copy and record delivery",
          ...(i.previous && { previousId: i.previous.id }),
          blockingIds: requirements.map((r) => r.id),
        },
      },
    };
  }
  if (i.type === "requirement") {
    let parent: Service | undefined;
    if (i.blocks) {
      parent = await linked(ctx, p, i.blocks);
      const delivery = openRequest(parent, p);
      if (
        delivery.kind !== "delivery" ||
        (delivery.blockingIds?.length || 0) >= 50
      )
        return invalid(
          "Choose an open policy delivery with room for this requirement.",
        );
    }
    return {
      kind: "services" as const,
      parent,
      data: {
        ...base,
        type: "general",
        title: i.title,
        description: i.details,
        postBind: {
          ...work,
          nextAction: "Collect and verify the required item",
          ...(parent && { blocksId: parent.id }),
        },
      },
    };
  }
  if (
    i.receivedOn > ctx.today ||
    i.effectiveDate < term.effectiveDate ||
    i.effectiveDate >= term.expirationDate ||
    amsPolicyStatusAt(term, i.effectiveDate) !== "active"
  )
    return invalid(
      "Use an actual receipt date and a requested effective date inside the policy term.",
    );
  const { requestedBy, receivedOn, effectiveDate, reference } = i;
  return {
    kind: "services" as const,
    data: {
      ...base,
      type: "endorsement",
      title: title(p, "Endorsement request"),
      description: i.change,
      postBind: {
        ...work,
        nextAction: "Review instructions and record the request to the carrier",
        request: { requestedBy, receivedOn, effectiveDate, reference },
      },
    },
  };
}

export async function progressService(
  ctx: Context,
  r: Service,
  p: Policy,
  policyVersion: string,
  e: AmsServiceProgress,
) {
  checkVersion(p, policyVersion);
  const d = r.data;
  const b = openRequest(r, p);
  const stamp = { by: ctx.by, at: ctx.at };
  if (e.type === "followUp") {
    checkOwner(ctx, e.ownerId);
    due(ctx, e.dueDate);
    return {
      ...d,
      ownerId: e.ownerId,
      dueDate: e.dueDate,
      status: e.status,
      postBind: { ...b, nextAction: e.nextAction },
    };
  }
  if (
    e.occurredOn > ctx.today ||
    e.occurredOn < (b.submitted?.occurredOn ?? b.request?.receivedOn ?? "")
  )
    return invalid("Record events in order through today.");
  const evidence = { occurredOn: e.occurredOn, reference: e.reference };
  if (e.type === "submit") {
    if (!b.request || b.submitted || !eligible(p, ctx.today))
      return conflict(
        "Choose an unsent endorsement request on an issued term.",
      );
    due(ctx, e.followUpOn);
    return {
      ...d,
      status: "waiting",
      dueDate: e.followUpOn,
      postBind: {
        ...b,
        nextAction: "Follow up with the carrier",
        submitted: {
          ...stamp,
          ...evidence,
          recipient: e.recipient,
          method: e.method,
        },
      },
    };
  }
  const closure = {
    ...stamp,
    ...evidence,
    policyVersion: p.version,
    policyRevision: p.revision,
  };
  // Require clearance even for an exemption so re-delivery cannot bypass a hold.
  for (const id of b.blockingIds || []) {
    const item = await ctx.tx.get("services", id);
    if (
      !item ||
      item.archivedAt ||
      item.data.policyId !== p.id ||
      item.data.postBind?.blocksId !== r.id ||
      !["satisfied", "waived"].includes(
        item.data.postBind.closure?.outcome || "",
      )
    )
      return conflict("Resolve the outstanding delivery requirements first.");
    if (item.data.postBind.closure!.occurredOn > e.occurredOn)
      return invalid("Delivery cannot precede clearance of a required item.");
  }
  if (e.type === "resolve") {
    const allowed =
      b.kind === "requirement"
        ? ["satisfied", "waived"]
        : b.kind === "delivery"
          ? ["not_required"]
          : b.issuance
            ? ["not_required"]
            : b.submitted
              ? ["declined", "withdrawn"]
              : ["withdrawn"];
    if (
      !allowed.includes(e.outcome) ||
      (b.issuance && !b.issuance.appliedRevision)
    )
      return conflict(
        "Choose an available resolution. Review any scheduled endorsement first.",
      );
    return {
      ...d,
      status: "completed",
      resolution: e.explanation,
      postBind: { ...b, closure: { ...closure, outcome: e.outcome } },
    };
  }
  if (
    b.kind === "requirement" ||
    (b.kind === "endorsement" && !b.issuance?.appliedRevision)
  )
    return conflict(
      "Record the issued endorsement before confirming delivery.",
    );
  const copy = e.copy;
  const documentIds: string[] = [];
  if (copy.source === "document") {
    const file = await ctx.tx.get("documents", copy.documentId);
    if (
      !file ||
      file.archivedAt ||
      file.data.sha256 !== copy.sha256 ||
      file.data.submissionOutput ||
      file.data.category !==
        (b.kind === "delivery" ? "policy" : "endorsement") ||
      (file.data.policyId && file.data.policyId !== p.id) ||
      !(await ctx.sameAccount(file.data.accountId, p.data.accountId))
    )
      return invalid(
        "Review the original policy or endorsement copy for this account and term.",
      );
    documentIds.push(file.id);
  }
  return {
    ...d,
    status: "completed",
    documentIds,
    resolution: "Delivery recorded from staff evidence.",
    postBind: {
      ...b,
      closure: {
        ...closure,
        outcome: "delivered",
        recipient: e.recipient,
        method: e.method,
        copy,
      },
    },
  };
}

// Only the existing, evidence-backed policy lifecycle can mark a request
// issued. Recording a request, a follow-up or delivery never changes coverage.
type LinkedChange = z.infer<typeof AmsLinkedEndorsementSchema>;
export async function checkEndorsement(
  ctx: Context,
  p: Policy,
  change: LinkedChange,
) {
  const link = change.serviceRequest;
  if (!link) return;
  const service = await linked(ctx, p, link);
  const work = openRequest(service, p);
  if (!work.request || !work.submitted || work.issuance)
    return conflict(
      "Record the submitted request first and check for an existing endorsement.",
    );
  if (work.request.effectiveDate !== change.effectiveDate && !link.discrepancy)
    return invalid("Document the reason for the effective date difference.");
  if (change.sourceDocumentId) {
    const doc = await ctx.tx.get("documents", change.sourceDocumentId);
    if (
      !doc ||
      doc.archivedAt ||
      doc.data.submissionOutput ||
      doc.data.category !== "endorsement" ||
      (doc.data.policyId && doc.data.policyId !== p.id) ||
      !(await ctx.sameAccount(doc.data.accountId, p.data.accountId))
    )
      return invalid("Choose endorsement evidence for this account and term.");
  }
  const issuance = {
    by: ctx.by,
    at: ctx.at,
    effectiveDate: change.effectiveDate,
    reference: change.sourceReference,
    premiumDeltaCents: change.premiumDeltaCents,
    discrepancy: link.discrepancy,
  };
  return { service, work, issuance };
}
export function awaitingDelivery(
  service: Service,
  b: AmsPostBind,
  issuance: NonNullable<AmsPostBind["issuance"]>,
  today: string,
) {
  return {
    ...service.data,
    status: "in_progress",
    dueDate: issuance.appliedRevision ? today : issuance.effectiveDate,
    postBind: {
      ...b,
      issuance,
      nextAction: issuance.appliedRevision
        ? "Review and deliver the endorsement"
        : "Review scheduled endorsement",
    },
  };
}
export async function scheduleResult(
  ctx: Context,
  p: Policy,
  s: Scheduled,
  appliedRevision?: number,
) {
  if (!s.data.serviceId) return;
  const service = await ctx.tx.get("services", s.data.serviceId);
  if (!service)
    return conflict("The linked endorsement request is unavailable.");
  const work = openRequest(service, p);
  const { issuance, ...rest } = work;
  if (!issuance || issuance.scheduledId !== s.id || issuance.appliedRevision)
    return conflict(
      "Review the linked request before changing this endorsement.",
    );
  const data = appliedRevision
    ? awaitingDelivery(
        service,
        work,
        { ...issuance, appliedRevision },
        ctx.today,
      )
    : {
        ...service.data,
        status: "waiting",
        dueDate: ctx.today,
        postBind: {
          ...rest,
          nextAction:
            "Scheduled change withdrawn. Review the carrier response.",
        },
      };
  return { service, data };
}
