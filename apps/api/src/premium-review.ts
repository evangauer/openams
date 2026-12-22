import {
  amsCanWrite,
  isRenewalClosed,
  type AmsData,
  type AmsMember,
  type AmsRecord,
  type PremiumReviewInput,
  type RenewalOffer,
  type RenewalIntakeLink,
  AmsRenewalSchema,
} from "@openams/contracts";
import { startService } from "./policy-servicing.js";
import type { RenewalContext } from "./renewal-opening.js";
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
  renewals: RenewalContext;
  today: string;
  portalEnabled: boolean;
  members: AmsMember[];
  by: string;
  at: string;
  role: string;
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
    prior.intake?.some((i) => !data.policyIds.includes(i.policyId)) ||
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

type Case = Pick<Renewal, "id" | "data">;

async function portalSource(
  ctx: Context,
  r: Case,
  id: string,
  policyId: string,
) {
  if (!ctx.portalEnabled || !ctx.tx.portalRequest)
    throw new AmsError(
      403,
      "permission_denied",
      "Portal access is required to review this request.",
    );
  const request = await ctx.tx.portalRequest(id);
  // Match the portal's active-account boundary. Consolidated accounts cannot
  // inherit a former account's private portal conversation.
  const account = request && (await ctx.tx.get("accounts", request.accountId));
  if (
    !request ||
    !account ||
    account.archivedAt ||
    account.data.consolidation ||
    account.data.status === "archived" ||
    !(await ctx.sameAccount(account.id, r.data.accountId)) ||
    (request.policyId && request.policyId !== policyId)
  )
    throw new AmsError(
      404,
      "not_found",
      "This request is unavailable for this term.",
    );
  const client = request.messages
    .slice()
    .reverse()
    .find((m) => m.audience === "client");
  if (!client) conflict("This request has no client message to review.");
  return { version: request.version, clientMessageId: client.id };
}

type Unavailable = "portal" | "account" | "missing";

/**
 * Compare the latest client message without opening the conversation. Staff may
 * be unable to read it (portal off, account consolidated or archived), yet an
 * unreviewed reply must still hold the renewal open.
 */
async function portalState(ctx: Context, r: Case, link: RenewalIntakeLink) {
  const request = (await ctx.tx.portalRequest?.(link.source.id)) ?? null;
  const account = request && (await ctx.tx.get("accounts", request.accountId));
  const related =
    request &&
    account &&
    (!request.policyId || request.policyId === link.policyId) &&
    (account.id === r.data.accountId ||
      (await ctx.sameAccount(account.id, r.data.accountId).catch(() => false)));
  if (!request || !account || !related)
    return { unavailable: "missing" as Unavailable, latest: null };
  const latest =
    request.messages
      .slice()
      .reverse()
      .find((m) => m.audience === "client")?.id ?? null;
  const unavailable: Unavailable | null =
    account.archivedAt ||
    account.data.consolidation ||
    account.data.status === "archived"
      ? "account"
      : ctx.portalEnabled
        ? null
        : "portal";
  return { unavailable, latest };
}

/** A reply staff have not linked, or a conversation that can no longer be checked. */
const unreviewed = (
  state: Awaited<ReturnType<typeof portalState>>,
  link: RenewalIntakeLink,
) =>
  state.unavailable === "missing" ||
  state.latest !== (link.clientMessageId ?? null);

function blocked(ctx: Context, cause: Unavailable): never {
  const names = ctx.members
    .filter((m) => m.active && (m.role === "admin" || m.role === "manager"))
    .map((m) => m.name);
  const who =
    "An administrator or manager" +
    (names.length
      ? " (" +
        names.slice(0, 3).join(", ") +
        (names.length > 3 ? " and others" : "") +
        ")"
      : "");
  throw new AmsError(
    409,
    "renewal_source_unavailable",
    (cause === "portal"
      ? "A client replied in the portal after the last review, and the client portal is not available to you. " +
        who +
        " can restore portal access so the reply can be reviewed, or record how it was handled."
      : cause === "account"
        ? "A client replied in the portal before this account was consolidated or archived. The conversation stays with the original account. " +
          who +
          " can restore that account to review the reply, or record how it was handled."
        : "The linked portal conversation can no longer be checked for a newer client reply. " +
          who +
          " can record how it was handled.") +
      " This renewal stays open until then.",
  );
}

async function linkSource(
  ctx: Context,
  r: Case,
  input: Extract<PremiumReviewInput, { type: "intake" }>,
): Promise<RenewalIntakeLink> {
  const { source, policyId } = input;
  const policy = await ctx.tx.get("policies", policyId);
  if (
    !r.data.policyIds.includes(policyId) ||
    !policy ||
    policy.archivedAt ||
    policy.data.status === "draft" ||
    policy.version !== input.policyVersion ||
    !(await ctx.sameAccount(policy.data.accountId, r.data.accountId))
  )
    conflict("Refresh the policy and choose a term on this renewal.");
  const link: RenewalIntakeLink = { source, policyId };
  if (source.kind === "mail") {
    const email = await ctx.tx.get("correspondence", source.id);
    if (
      !email ||
      email.archivedAt ||
      !(await ctx.sameAccount(email.data.accountId, r.data.accountId)) ||
      (email.data.policyId && email.data.policyId !== policyId)
    )
      throw new AmsError(
        404,
        "not_found",
        "This email is unavailable for this term.",
      );
    if (email.version !== source.version)
      conflict("Refresh the filed email before routing it.");
  } else {
    const current = await portalSource(ctx, r, source.id, policyId);
    if (current.version !== source.version)
      conflict("The conversation changed. Review the latest reply first.");
    link.clientMessageId = current.clientMessageId;
  }
  // A general message can cover multiple terms. For each term, every
  // delivery of the same thread belongs to a single case.
  const key = "renewal-intake:" + digest([source.kind, source.id, policyId]);
  const owner = await ctx.tx.keyOwner(key);
  if (owner && owner !== r.id)
    conflict("This source is already linked to another renewal for this term.");
  await ctx.tx.unique(key, r.id);
  return link;
}

async function validateSource(ctx: Context, r: Case, offer: RenewalOffer) {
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

async function loadTask(ctx: Context, r: Case, review: Review) {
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
  r: Case,
) {
  const review = r.data.premiumReview;
  for (const link of review?.intake ?? []) {
    if (link.source.kind !== "portal") continue;
    const state = await portalState(ctx, r, link);
    if (!unreviewed(state, link)) continue;
    if (!state.unavailable)
      conflict(
        "A client replied. Review and link the new portal message before completing the review.",
      );
    if (link.reconciled?.clientMessageId !== state.latest)
      blocked(ctx, state.unavailable);
  }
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

/**
 * An administrator or manager records how a reply was handled when the
 * conversation cannot be opened. Assignment, status and the follow-up stay as
 * they are; the note joins the handoff history.
 */
async function reconcileSources(
  ctx: Context,
  save: (
    kind: "renewals",
    data: Renewal["data"],
    previous?: Renewal,
  ) => Promise<Renewal>,
  r: Renewal,
  reason: string,
) {
  if (ctx.role !== "admin" && ctx.role !== "manager")
    throw new AmsError(
      403,
      "manager_required",
      "An administrator or manager must record how an unavailable conversation was handled.",
    );
  const d = r.data;
  const prior = d.premiumReview;
  const intake = [...(prior?.intake ?? [])];
  let changed = false;
  for (const [i, link] of intake.entries()) {
    if (link.source.kind !== "portal") continue;
    const state = await portalState(ctx, r, link);
    if (!unreviewed(state, link)) continue;
    if (!state.unavailable)
      conflict("A client replied. Review and link the new portal message.");
    if (link.reconciled?.clientMessageId === state.latest) continue;
    intake[i] = {
      ...link,
      reconciled: { at: ctx.at, by: ctx.by, clientMessageId: state.latest },
    };
    changed = true;
  }
  if (!prior || !changed)
    conflict(
      "No linked conversation needs this. Record the renewal outcome as usual.",
    );
  await save(
    "renewals",
    {
      ...d,
      premiumReview: {
        ...prior,
        intake,
        history: [
          ...prior.history,
          {
            type: "reconcile" as const,
            at: ctx.at,
            by: ctx.by,
            ownerId: d.ownerId ?? ctx.by,
            reason,
            dueDate: d.followUpDate ?? ctx.today,
            nextAction: d.nextAction || "Record the renewal outcome",
          },
        ].slice(-20),
      },
    },
    r,
  );
}

export async function reviewPremium(
  ctx: Context,
  save: SaveTask &
    ((
      kind: "renewals",
      data: Renewal["data"],
      previous?: Renewal,
      options?: { id: string; archivedAt?: null },
    ) => Promise<Renewal>),
  target: Renewal | AmsRecord<"policies">,
  input: PremiumReviewInput,
  reason: string,
  createId: () => string,
) {
  let r: Case;
  let previous = target.kind === "renewals" ? target : undefined;
  if (target.kind === "policies") {
    if (input.type !== "intake" || target.id !== input.policyId)
      conflict("Select a renewal case for this action.");
    const creation = await startService(ctx, target, {
      type: "renewal",
      alsoPolicyIds: [],
      ownerId: input.ownerId,
      dueDate: input.dueDate,
      nextAction: input.nextAction,
      notes: "",
    });
    if (creation.kind !== "renewals") conflict("Choose an issued term.");
    previous = creation.previous;
    r = { id: creation.id, data: AmsRenewalSchema.parse(creation.data) };
  } else r = target;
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
  if (input.type === "reconcile") {
    if (target.kind !== "renewals")
      conflict("Select a renewal case for this action.");
    await reconcileSources(ctx, save, target, reason);
    return;
  }
  const offers = [...(prior?.offers ?? [])];
  const intake = [...(prior?.intake ?? [])];
  let duplicate = false;
  if (input.type === "intake") {
    const link = await linkSource(ctx, r, input);
    const index = intake.findIndex(
      (i) =>
        i.policyId === link.policyId &&
        i.source.kind === link.source.kind &&
        i.source.id === link.source.id,
    );
    if (index < 0) intake.push(link);
    else {
      // Staff notes, assignment changes and status edits are not client replies.
      duplicate = intake[index].clientMessageId === link.clientMessageId;
      intake[index] = link;
    }
  } else if (input.type === "receive") {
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
    if (input.type === "resolve") {
      for (const offer of offers) await validateSource(ctx, r, offer);
    }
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
    ...(input.type === "intake" && { source: input.source }),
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
    ...(intake.length && { intake }),
    status,
    // All earlier events remain in revisions and the account audit.
    history: [...(prior?.history ?? []), event].slice(-20),
  };
  await save(
    "renewals",
    {
      ...d,
      premiumReview,
      ...(!duplicate && {
        ownerId,
        followUpDate: dueDate,
        nextAction,
        waitingOn: status === "waiting" ? reason : "",
      }),
    },
    previous,
    { id: r.id, archivedAt: null },
  );
  if (duplicate) return;
  const policies = new Set([...offers, ...intake].map((item) => item.policyId));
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
        policyId: policies.size === 1 ? [...policies][0] : null,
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
}
