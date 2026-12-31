import {
  AMS_RENEWAL_ITEMS,
  amsCanWrite,
  AmsOpportunitySchema,
  bindingBlockers,
  FIRST_RENEWAL_STEP,
  isRenewalClosed,
  isRenewalItem,
  outstandingRequirements,
  type AmsData,
  type AmsMember,
  type AmsRecord,
  type AmsRenewalMarketing,
} from "@openams/contracts";
import { automaticStep } from "./renewal-opening.js";
import { AmsError, digest, type AmsTransaction } from "./repository.js";

type Renewal = AmsRecord<"renewals">;
type Deal = AmsRecord<"opportunities">;
type Policy = AmsRecord<"policies">;
type Data = Deal["data"];
type Context = {
  tx: AmsTransaction;
  by: string;
  at: string;
  today: string;
  members: AmsMember[];
  sameAccount: (a: string, b: string) => Promise<boolean>;
};
type Result = {
  renewal: Renewal["data"];
  deal?: { id: string; data: Data; previous?: Deal };
  draft?: { id: string; data: Partial<Policy["data"]> };
};

/** The steps marketing sets by itself as a placement moves. */
const STEPS = {
  collect: "Review exposures and collect loss runs",
  chase: "Follow up on renewal requirements",
  market: "Review markets and prepare the renewal submission",
  issue: "Review replacement details and record issuance",
};
/** The next step someone wrote for this renewal. Marketing leaves it and its date alone. */
const plannedStep = (d: Renewal["data"]) =>
  [automaticStep(d), FIRST_RENEWAL_STEP, ...Object.values(STEPS)].includes(
    d.nextAction,
  )
    ? ""
    : d.nextAction;
const earliest = (...dates: (string | null | undefined)[]) =>
  dates.filter((date) => !!date).sort()[0];

function conflict(message: string): never {
  throw new AmsError(409, "renewal_state", message);
}
function invalid(message: string): never {
  throw new AmsError(422, "invalid_renewal", message);
}
function version(row: Policy | Deal, expected: string | null) {
  if (row.version !== expected)
    throw new AmsError(
      409,
      "stale_record",
      "The term or its marketing record changed. Refresh and review the latest version.",
    );
}
function baseline(d: Data) {
  return [
    d.renewal,
    d.line,
    d.targetYear,
    d.expirationDate,
    d.currentCarrier,
    d.currentPremiumCents,
    d.preparation?.requirements.filter((item) => isRenewalItem(item.id)),
  ];
}

// Run on every save, including policy servicing, marketing, intake and closure.
// Never infer historical first assignments from the most recent 20 handoffs.
export function recordRenewalDates(
  data: Renewal["data"],
  before: Renewal | undefined,
  action: string,
  at: string,
  day: string,
) {
  const prior = before?.data;
  if (
    data.firstAssignedAt !== prior?.firstAssignedAt ||
    data.firstOverdueDate !== prior?.firstOverdueDate ||
    data.closedAt !== prior?.closedAt ||
    (action !== "renewal.checkIn" &&
      digest(data.checkIn ?? null) !== digest(prior?.checkIn ?? null))
  )
    conflict(
      "Renewal dates and team check-ins are managed by the renewal workflow.",
    );
  if (!prior) data.firstAssignedAt = data.ownerId ? at : null;
  else if (prior.firstAssignedAt === null && data.ownerId)
    data.firstAssignedAt = at;
  if (prior && !isRenewalClosed(prior.stage) && !before?.archivedAt) {
    if (
      !prior.firstOverdueDate &&
      prior.followUpDate &&
      prior.followUpDate < day
    )
      data.firstOverdueDate = prior.followUpDate;
    if (isRenewalClosed(data.stage)) data.closedAt = at;
  }
  if (!isRenewalClosed(data.stage)) delete data.closedAt;
}

// These links and the two shared requirements have one writer. Ordinary edits,
// including application preparation, may still add market-specific items.
export function guardRenewal(
  record: AmsData<"renewals">,
  before: Renewal | undefined,
  action: string,
) {
  if (action === "renewal.market") return;
  if (
    digest(record.marketing ?? null) !== digest(before?.data.marketing ?? null)
  )
    conflict("Start each placement in Renewal marketing.");
  if (!record.marketing) return;
  if (action === "archive" || action === "renewal.close")
    conflict(
      "Keep the case with its marketing history. Finish it in Renewal marketing.",
    );
  if (
    record.marketing.some((m) => !record.policyIds.includes(m.policyId)) ||
    new Set(record.policyIds).size !== record.policyIds.length
  )
    invalid("Keep each marketed term on this renewal exactly once.");
}
export async function guardPlacement(
  ctx: Pick<Context, "tx">,
  d: Data,
  previous: Deal | undefined,
  action: string,
) {
  if (action === "renewal.market" || (!d.renewal && !previous?.data.renewal))
    return;
  if (
    !previous ||
    !d.renewal ||
    digest(baseline(d)) !== digest(baseline(previous.data))
  )
    conflict("Change the expiring term and review items in Renewal marketing.");
  if (action === "opportunity.close" && d.stage === "won")
    conflict("Review the issued replacement through Proposal to bind.");
  if (action === "update") {
    if (
      d.preparation?.effectiveDate &&
      d.expirationDate &&
      d.preparation.effectiveDate < d.expirationDate
    )
      invalid("The requested replacement cannot overlap the expiring term.");
    const old = previous.data.markets;
    const changed = d.markets.some(
      (m) =>
        m.submittedOn &&
        digest(m) !== digest(old.find((x) => x.id === m.id) ?? null),
    );
    if (changed) await requireRenewalReview(ctx.tx, d);
  }
}

export function checkReviewedSource(d: Data, policy: Policy | null) {
  if (!d.renewal) return;
  if (
    !policy ||
    policy.archivedAt ||
    policy.id !== d.renewal.policyId ||
    policy.version !== d.renewal.policyVersion
  )
    conflict(
      "The expiring term changed. Review its latest revision in Renewal marketing.",
    );
  if (outstandingRequirements(d.preparation).some((r) => isRenewalItem(r.id)))
    conflict(
      "Complete the exposure and loss run review in Renewal marketing first.",
    );
}
export async function requireRenewalReview(tx: AmsTransaction, d: Data) {
  if (d.renewal)
    checkReviewedSource(d, await tx.get("policies", d.renewal.policyId));
}

async function placement(
  ctx: Context,
  r: Renewal,
  policyId: string,
  expected: string,
) {
  const link = r.data.marketing?.find((m) => m.policyId === policyId);
  if (!link) return conflict("Start marketing this term first.");
  const deal = await ctx.tx.get("opportunities", link.opportunityId);
  if (
    !deal ||
    deal.archivedAt ||
    deal.data.renewal?.caseId !== r.id ||
    deal.data.renewal.policyId !== policyId ||
    deal.data.accountId !== r.data.accountId
  )
    return conflict("The linked renewal submission is unavailable.");
  version(deal, expected);
  return { deal, link };
}

async function finish(
  ctx: Context,
  r: Renewal,
  input: Extract<AmsRenewalMarketing, { type: "finish" }>,
  reason: string,
): Promise<Result> {
  if (!reason.trim()) invalid("Record the reason for this renewal outcome.");
  const ids = r.data.policyIds;
  const terms = new Map(input.terms.map((t) => [t.policyId, t]));
  if (
    !r.data.marketing ||
    terms.size !== ids.length ||
    input.terms.length !== ids.length ||
    ids.some((id) => !terms.has(id))
  )
    invalid("Review every expiring term once.");
  const replacements: string[] = [];
  // Derive the result from each reviewed placement, never a client-supplied win count.
  for (const id of ids) {
    const t = terms.get(id)!;
    const expiring = await ctx.tx.get("policies", id);
    // Its end date or its status may have changed since the person looked at it.
    if (expiring && t.policyVersion) version(expiring, t.policyVersion);
    const { deal } = await placement(ctx, r, id, t.opportunityVersion);
    if (deal.data.stage === "lost" && !t.replacementVersion) continue;
    if (
      deal.data.stage !== "won" ||
      !deal.data.policyId ||
      deal.data.binding?.reconciliation?.policyId !== deal.data.policyId
    )
      return conflict(
        "Record the outcome of every term before finishing the renewal.",
      );
    const p = await ctx.tx.get("policies", deal.data.policyId);
    if (
      !p ||
      p.archivedAt ||
      p.data.status !== "active" ||
      p.data.previousPolicyId !== id ||
      !(await ctx.sameAccount(p.data.accountId, r.data.accountId))
    )
      return conflict(
        "Each retained term needs its own active issued replacement.",
      );
    version(p, t.replacementVersion);
    replacements.push(p.id);
  }
  return {
    renewal: {
      ...r.data,
      stage: !replacements.length
        ? "lost"
        : replacements.length === ids.length
          ? "renewed"
          : "partial",
      replacementPolicyIds: replacements,
      outcomeReason: reason,
      followUpDate: null,
      nextAction: "",
      waitingOn: "",
    },
  };
}
export async function marketRenewal(
  ctx: Context,
  r: Renewal,
  input: AmsRenewalMarketing,
  reason: string,
  createId: () => string,
): Promise<Result> {
  const d = r.data;
  if (isRenewalClosed(d.stage))
    conflict("This renewal already has an outcome.");
  if (input.type === "finish") return finish(ctx, r, input, reason);
  if (
    !d.policyIds.includes(input.policyId) ||
    new Set(d.policyIds).size !== d.policyIds.length
  )
    invalid("Choose a unique expiring policy on this case.");
  const p = await ctx.tx.get("policies", input.policyId);
  if (
    !p ||
    p.archivedAt ||
    !["active", "expired", "nonrenewed"].includes(p.data.status) ||
    !(await ctx.sameAccount(p.data.accountId, d.accountId))
  )
    return invalid("Choose an issued, uncancelled term on this account.");
  version(p, input.policyVersion);
  const source = {
    caseId: r.id,
    policyId: p.id,
    policyRevision: p.revision,
    policyVersion: p.version,
    at: ctx.at,
    by: ctx.by,
    lossDocumentId: null,
  };
  const links = d.marketing || [];
  const baselineFields = {
    line: p.data.line,
    currentCarrier: p.data.carrier,
    currentPremiumCents: p.data.premiumCents,
    expirationDate: p.data.expirationDate,
    targetYear: Number(p.data.expirationDate.slice(0, 4)),
  };
  if (input.type === "start") {
    if (links.some((l) => l.policyId === p.id))
      conflict("This term already has a linked submission.");
    if (input.dueDate < ctx.today)
      invalid("Set the review for today or later.");
    if (
      !ctx.members.some(
        (m) =>
          m.active &&
          amsCanWrite(m.role, "opportunities") &&
          m.id === input.producerId,
      )
    )
      invalid("Choose an active producer for this placement.");
    if (
      new Set(input.markets.map((m) => m.toLowerCase())).size !==
      input.markets.length
    )
      invalid("List each planned market once.");
    const id = createId();
    const planned = plannedStep(d);
    const data = AmsOpportunitySchema.parse({
      ...baselineFields,
      accountId: d.accountId,
      renewal: source,
      producerId: input.producerId,
      title: `Renewal · ${p.data.line} · ${p.data.number}`.slice(0, 500),
      source: "Renewal",
      stage: "gathering",
      markets: input.markets.map((carrier) => ({
        id: createId(),
        carrier,
        status: "planned",
      })),
      preparation: {
        effectiveDate: p.data.expirationDate,
        requirements: Object.entries(AMS_RENEWAL_ITEMS).map(([id, label]) => ({
          id,
          label,
          dueDate: input.dueDate,
        })),
      },
    });
    return {
      deal: { id, data },
      renewal: {
        ...d,
        marketing: [
          ...links,
          { policyId: p.id, opportunityId: id, draftId: null },
        ],
        stage: "collecting",
        ownerId: d.ownerId || input.producerId,
        nextAction: planned || STEPS.collect,
        followUpDate:
          (planned && d.followUpDate) ||
          earliest(links.length ? d.followUpDate : null, input.dueDate)!,
      },
    };
  }
  const { deal, link } = await placement(
    ctx,
    r,
    p.id,
    input.opportunityVersion,
  );
  if (deal.data.closedAt) conflict("This placement already has an outcome.");
  if (input.type === "review") {
    if (input.lossDocumentId) {
      const file = await ctx.tx.get("documents", input.lossDocumentId);
      if (
        input.losses.status !== "received" ||
        !file ||
        file.archivedAt ||
        file.data.submissionOutput ||
        file.data.category !== "claims" ||
        (file.data.policyId && file.data.policyId !== p.id) ||
        !(await ctx.sameAccount(file.data.accountId, d.accountId))
      )
        invalid(
          "Select a filed claims document for this term when loss runs are received.",
        );
    }
    const prep = deal.data.preparation!;
    const requirements = prep.requirements.map((item) => {
      if (!isRenewalItem(item.id)) return item;
      const updated =
        item.id === "renewal_exposures" ? input.exposures : input.losses;
      return { ...item, ...updated };
    });
    const data = {
      ...deal.data,
      ...baselineFields,
      renewal: { ...source, lossDocumentId: input.lossDocumentId },
      preparation: { ...prep, requirements },
    };
    const planned = plannedStep(d);
    // A review on one policy must not hide work due on another.
    const others = await Promise.all(
      links
        .filter((l) => l !== link)
        .map((l) => ctx.tx.get("opportunities", l.opportunityId)),
    );
    const outstanding = [
      data,
      ...others.flatMap((other) =>
        other &&
        !other.archivedAt &&
        !other.data.closedAt &&
        other.data.renewal?.caseId === r.id
          ? [other.data]
          : [],
      ),
    ].flatMap((placement) =>
      outstandingRequirements(placement.preparation).filter((item) =>
        isRenewalItem(item.id),
      ),
    );
    return {
      deal: { id: deal.id, previous: deal, data },
      renewal: {
        ...d,
        stage: outstanding.length ? "collecting" : "marketing",
        nextAction:
          planned || (outstanding.length ? STEPS.chase : STEPS.market),
        followUpDate:
          (planned && d.followUpDate) ||
          (earliest(...outstanding.map((item) => item.dueDate)) ?? ctx.today),
      },
    };
  }
  const b = deal.data.binding;
  checkReviewedSource(deal.data, p);
  if (
    !b?.confirmation ||
    b.stopped ||
    bindingBlockers(b, "issue").length ||
    deal.data.missingInfo ||
    outstandingRequirements(deal.data.preparation, b.marketId).length
  )
    return conflict(
      "Check the written confirmation and clear the remaining conditions first.",
    );
  if (link.draftId) conflict("Open the existing replacement draft.");
  if (b.effectiveDate < p.data.expirationDate)
    invalid("The replacement cannot overlap the expiring term.");
  const id = createId();
  // Do not roll expiring limits, attachments, fees or commission arrangements
  // into a different carrier's policy. Staff review the actual issued wording.
  return {
    draft: {
      id,
      data: {
        accountId: d.accountId,
        number: input.number,
        previousPolicyId: p.id,
        billing: input.billing,
        producerId: deal.data.producerId,
        line: b.line,
        carrier: b.carrier,
        effectiveDate: b.effectiveDate,
        expirationDate: b.expirationDate,
        premiumCents: b.premiumCents,
      },
    },
    renewal: {
      ...d,
      stage: "waiting",
      marketing: links.map((m) => (m === link ? { ...m, draftId: id } : m)),
      nextAction: STEPS.issue,
      followUpDate: ctx.today,
    },
  };
}
