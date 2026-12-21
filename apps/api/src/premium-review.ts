import {
  amsCanWrite,
  isRenewalClosed,
  type AmsData,
  type AmsMember,
  type AmsRecord,
  type PremiumReviewInput,
  type RenewalOffer,
} from "@openams/contracts";
import { AmsError, digest, type AmsTransaction } from "./repository.js";

type Renewal = AmsRecord<"renewals">;
type Review = NonNullable<Renewal["data"]["premiumReview"]>;
type Task = AmsRecord<"tasks">;
type SaveTask = (
  kind: "tasks",
  data: Partial<Task["data"]>,
  previous?: Task,
  options?: { id: string },
) => Promise<Task>;
type Context = {
  tx: AmsTransaction;
  members: AmsMember[];
  by: string;
  at: string;
  sameAccount: (a: string, b: string) => Promise<boolean>;
};

function conflict(message: string): never {
  throw new AmsError(409, "renewal_review", message);
}

export function guardPremiumReview(
  data: AmsData<"renewals">,
  before: Renewal | undefined,
  action: string,
) {
  const prior = before?.data.premiumReview;
  if (action === "renewal.review") return;
  if (digest(data.premiumReview ?? null) !== digest(prior ?? null))
    conflict("Record offers and handoffs in Renewal marketing.");
  if (!prior) return;
  if (
    action === "archive" ||
    prior.offers.some((o) => !data.policyIds.includes(o.policyId))
  )
    conflict("Keep the reviewed terms and close this renewal with an outcome.");
  if (
    prior.status !== "reviewed" &&
    !isRenewalClosed(data.stage) &&
    (data.ownerId !== before.data.ownerId ||
      data.nextAction !== before.data.nextAction ||
      data.followUpDate !== before.data.followUpDate ||
      data.waitingOn !== before.data.waitingOn)
  )
    conflict("Manage this handoff in Renewal marketing.");
}

async function validateSource(ctx: Context, r: Renewal, offer: RenewalOffer) {
  const p = await ctx.tx.get("policies", offer.policyId);
  if (
    !p ||
    p.archivedAt ||
    !r.data.policyIds.includes(p.id) ||
    !(await ctx.sameAccount(p.data.accountId, r.data.accountId)) ||
    p.version !== offer.policyVersion
  )
    conflict("Review the latest expiring policy and record the offer again.");
  if (offer.quote) {
    const link = r.data.marketing?.find((m) => m.policyId === p.id);
    const deal =
      link && (await ctx.tx.get("opportunities", link.opportunityId));
    const quote = deal?.data.markets.find(
      (m) => m.id === offer.quote?.marketId,
    );
    if (
      !deal ||
      deal.archivedAt ||
      deal.version !== offer.quote.version ||
      deal.data.renewal?.caseId !== r.id ||
      deal.data.renewal.policyId !== p.id ||
      deal.data.renewal.policyVersion !== p.version ||
      quote?.status !== "quoted" ||
      quote.premiumCents !== offer.premiumCents
    )
      conflict(
        "Check the latest market quote and expiring policy before continuing.",
      );
  }
  if (offer.document) {
    const file = await ctx.tx.get("documents", offer.document.id);
    if (
      !file ||
      file.archivedAt ||
      file.version !== offer.document.version ||
      (file.data.policyId && file.data.policyId !== p.id) ||
      !(await ctx.sameAccount(file.data.accountId, r.data.accountId))
    )
      conflict("Select a current document for this account and term.");
  }
}

async function loadTask(ctx: Context, r: Renewal, review: Review) {
  const task = await ctx.tx.get("tasks", review.taskId);
  if (
    !task?.data.renewalReview ||
    task.archivedAt ||
    task.data.renewalId !== r.id
  )
    conflict("The renewal follow-up is unavailable.");
  return task;
}

export async function completeReviewTask(
  ctx: Context,
  save: SaveTask,
  r: Renewal,
) {
  const review = r.data.premiumReview;
  if (!review || review.status === "reviewed") return;
  const task = await loadTask(ctx, r, review);
  await save(
    "tasks",
    {
      ...task.data,
      status: "done",
      completedAt: ctx.at,
      completedBy: ctx.by,
    },
    task,
  );
}

export async function reviewPremium(
  ctx: Context,
  save: SaveTask,
  r: Renewal,
  input: PremiumReviewInput,
  reason: string,
  createId: () => string,
): Promise<Renewal["data"]> {
  const d = r.data;
  const prior = d.premiumReview;
  if (isRenewalClosed(d.stage))
    conflict("This renewal already has an outcome.");
  if (reason.length > 500)
    throw new AmsError(
      422,
      "reason_too_long",
      "Use at most 500 characters for the handoff note.",
    );
  const offers = [...(prior?.offers ?? [])];
  let duplicate = false;
  if (input.type === "receive") {
    const offer = input.offer;
    await validateSource(ctx, r, offer);
    const i = offers.findIndex((o) => o.policyId === offer.policyId);
    duplicate = i >= 0 && digest(offers[i]) === digest(offer);
    if (i < 0) offers.push(offer);
    else offers[i] = offer;
  } else {
    if (!prior || prior.status === "reviewed")
      conflict("Record a new offer before handing off this review.");
    if (input.type !== "assign" && ctx.by !== d.ownerId)
      throw new AmsError(
        403,
        "permission_denied",
        "Only the current owner can respond to this review.",
      );
    if (input.type === "resolve")
      for (const offer of offers) await validateSource(ctx, r, offer);
  }
  const ownerId = !duplicate && "ownerId" in input ? input.ownerId : d.ownerId;
  const dueDate =
    !duplicate && "dueDate" in input ? input.dueDate : d.followUpDate;
  const nextAction =
    !duplicate && "nextAction" in input ? input.nextAction : d.nextAction;
  if (
    !ownerId ||
    !dueDate ||
    !nextAction ||
    !ctx.members.some(
      (m) => m.active && m.id === ownerId && amsCanWrite(m.role, "renewals"),
    )
  )
    throw new AmsError(
      422,
      "invalid_owner",
      "Choose an active renewal owner, due date and next action.",
    );

  // Duplicate receipts are auditable without undoing an acceptance or disposition.
  const status = duplicate
    ? prior!.status
    : input.type === "resolve"
      ? "reviewed"
      : input.type === "wait"
        ? "waiting"
        : input.type === "accept"
          ? "accepted"
          : "assigned";
  const event = {
    type: duplicate ? ("duplicate" as const) : input.type,
    at: ctx.at,
    by: ctx.by,
    ownerId,
    reason,
    dueDate,
    nextAction,
  };
  const taskId = prior?.taskId ?? createId();
  const premiumReview: Review = {
    taskId,
    offers,
    status,
    // All earlier events remain in revisions and the account audit.
    history: [...(prior?.history ?? []), event].slice(-20),
  };
  if (duplicate) return { ...d, premiumReview };
  if (status === "reviewed") await completeReviewTask(ctx, save, r);
  else {
    const task = prior ? await loadTask(ctx, r, prior) : undefined;
    await save(
      "tasks",
      {
        ...task?.data,
        renewalReview: true,
        renewalId: r.id,
        accountId: d.accountId,
        policyId: offers.length === 1 ? offers[0].policyId : null,
        title: ("Review renewal · " + d.title).slice(0, 500),
        description: nextAction + "\n" + reason,
        ownerId,
        dueDate,
        status: status === "waiting" ? "waiting" : "open",
        completedAt: null,
        completedBy: null,
        followUp: {
          reminderDaysBefore: 0,
          escalationOwnerId: null,
          escalationAfterDays: null,
          repeatEveryDays: null,
          repeatUntil: null,
        },
      },
      task,
      { id: taskId },
    );
  }
  return {
    ...d,
    premiumReview,
    ownerId,
    followUpDate: dueDate,
    nextAction,
    waitingOn: status === "waiting" ? reason : "",
  };
}
