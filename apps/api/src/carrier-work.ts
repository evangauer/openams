import {
  canHandleCarrierWork,
  carrierAssignment,
  readyToRecord,
  type AmsActor,
  type AmsMember,
  type AmsRecord,
  type CarrierAssignment,
  type CarrierResponse,
  type CarrierWork,
  type ChangeResult,
} from "@openams/contracts";
import {
  AmsError,
  digest,
  type AmsRepository,
  type AmsTransaction,
} from "./repository.js";
import { calendarDays } from "./task-follow-up.js";

type Case = AmsRecord<"carrierwork">;
type Context = {
  tx: AmsTransaction;
  by: string;
  today: string;
  members: AmsMember[];
  defaultOwnerId: string | null | undefined;
};
type Save = (
  kind: "carrierwork",
  data: CarrierWork,
  previous?: Case,
  options?: { id: string },
) => Promise<Case>;
type Source = {
  category: CarrierWork["category"];
  holdDate: string | null;
  policyId?: string;
  producerId?: string;
  scheduledFor?: string;
  duplicate?: boolean;
  outcome?: CarrierWork["outcome"];
  /** Agrees with its policy and only waits to be recorded. */
  ready?: boolean;
};

function fromChange(row: ChangeResult): Source {
  return {
    category: row.fact.kind,
    holdDate: row.status === "held" ? (row.review?.followUpOn ?? null) : null,
    policyId:
      (row.matchedPolicyId && row.matchedPolicyId !== row.policyId) ||
      row.policyCarrier !== undefined ||
      row.policyLine !== undefined
        ? undefined
        : row.policyId,
    scheduledFor:
      row.recorded?.status === "scheduled"
        ? row.recorded.effectiveDate
        : undefined,
    duplicate: row.status === "duplicate" || row.duplicate,
    ready: readyToRecord(row),
    outcome:
      row.status === "matched" || row.status === "dismissed"
        ? row.status
        : undefined,
  };
}

// Whether coverage is in force is at stake, so these are due the same day.
const urgent = (source: Source) =>
  source.category === "cancellation" || source.category === "reinstatement";

async function routing(ctx: Context, source: Source) {
  const term =
    source.policyId && (await ctx.tx.get("policies", source.policyId));
  const policy = term && !term.archivedAt ? term : null;
  const original =
    policy && (await ctx.tx.get("accounts", policy.data.accountId));
  const primary = original?.data.consolidation
    ? await ctx.tx.get("accounts", original.data.consolidation.targetId)
    : original;
  const account =
    original &&
    primary &&
    !primary.archivedAt &&
    !primary.data.consolidation &&
    (primary.id === original.id ||
      primary.data.consolidatedAccountIds.includes(original.id))
      ? primary
      : null;
  const link =
    account && policy ? { accountId: account.id, policyId: policy.id } : null;
  const task: CarrierWork["task"] = source.duplicate
    ? "check_duplicate"
    : !link
      ? "check_identity"
      : urgent(source)
        ? "check_cancellation"
        : source.scheduledFor
          ? "check_schedule"
          : source.category === "endorsement"
            ? "check_endorsement"
            : "check_terms";
  const eligible = (id?: string | null) =>
    canHandleCarrierWork(
      ctx.members.find((m) => m.id === id),
      { link, task },
    );
  const managers = ctx.members
    .filter((m) => m.active && ["manager", "admin"].includes(m.role))
    .map((m) => m.id)
    .sort();
  const choices: [CarrierWork["route"], string | null | undefined][] = [
    ["service", account?.data.serviceOwnerId],
    ["producer", source.producerId],
    ["producer", policy?.data.producerId],
    ["producer", account?.data.producerId],
    ["default", ctx.defaultOwnerId],
    ["reviewer", ctx.by],
    ["manager", managers[0]],
  ];
  const [route, ownerId] = choices.find(([, id]) => eligible(id)) ?? [
    "unassigned" as const,
    null,
  ];
  return { link, task, eligible, route, ownerId: ownerId ?? null };
}

// One durable case per source position. The source transaction also owns
// reopening and closing. A staff handoff alone can never clear a discrepancy.
export async function syncCarrierWork(
  ctx: Context,
  save: Save,
  record: AmsRecord<"carrierchanges"> | AmsRecord<"downloadreviews">,
  placement?: { producerId?: string; policyId?: string; replaced: boolean },
) {
  const sources: Source[] =
    record.kind === "carrierchanges"
      ? record.data.rows.map(fromChange)
      : [
          {
            category: record.data.kind,
            policyId: placement?.policyId,
            producerId: placement?.producerId,
            holdDate: record.data.followUpOn,
            outcome:
              record.data.status === "held" ? undefined : record.data.status,
          },
        ];
  const cases = await Promise.all(
    sources.map(async (source, row) => {
      const id = "cw_" + digest([record.kind, record.id, row]);
      const previous = await ctx.tx.get("carrierwork", id);
      const prior =
        previous && previous.data.status !== "closed" ? previous.data : null;
      if (source.outcome) {
        if (!prior) return;
        return {
          id,
          previous,
          data: {
            ...prior,
            status: "closed" as const,
            outcome: source.outcome,
          },
        };
      }
      // Nothing is in doubt, so nobody has to look into it. A manager records it with
      // the others. A change in coverage still reaches the client's own people that day.
      if (source.ready && !prior && !urgent(source)) return;
      const next = await routing(ctx, source);
      // A reply applies only to the transaction and facts behind that check.
      const same =
        prior &&
        !placement?.replaced &&
        prior.link?.policyId === next.link?.policyId &&
        prior.link?.accountId === next.link?.accountId;
      const keep =
        same && next.eligible(prior.ownerId) && prior.task === next.task
          ? prior
          : null;
      // Never move the deadline simply because someone rechecked the file.
      const dueDate =
        prior && prior.holdDate === source.holdDate && prior.task === next.task
          ? prior.dueDate
          : (source.holdDate ??
            (urgent(source)
              ? ctx.today
              : source.scheduledFor
                ? source.scheduledFor > ctx.today
                  ? source.scheduledFor
                  : ctx.today
                : calendarDays(ctx.today, 1)));
      const data: CarrierWork = {
        source: record.kind,
        sourceId: record.id,
        row,
        category: source.category,
        openedOn: prior?.openedOn ?? ctx.today,
        dueDate,
        holdDate: source.holdDate,
        link: next.link,
        task: next.task,
        ownerId: keep?.ownerId ?? next.ownerId,
        route: keep?.route ?? next.route,
        status: keep?.status ?? "open",
        instruction: keep?.instruction ?? "",
        ...(keep?.response && { response: keep.response }),
      };
      if (prior && digest(prior) === digest(data)) return;
      return { id, previous, data };
    }),
  );
  for (const item of cases)
    if (item)
      await save("carrierwork", item.data, item.previous ?? undefined, {
        id: item.id,
      });
}

export function assignCarrierWork(
  ctx: Context,
  work: CarrierWork,
  input: { ownerId: string; dueDate: string; note: string },
): CarrierWork {
  if (work.status === "closed")
    throw new AmsError(
      409,
      "closed_work",
      "Reopen the original exception before assigning work.",
    );
  if (
    !canHandleCarrierWork(
      ctx.members.find((m) => m.id === input.ownerId),
      work,
    )
  )
    throw new AmsError(
      422,
      "invalid_owner",
      "Choose an active, eligible staff member from this agency.",
    );
  if (input.dueDate < ctx.today && input.dueDate !== work.dueDate)
    throw new AmsError(
      422,
      "invalid_due",
      "Keep the existing deadline or choose today or later.",
    );
  if (work.holdDate && input.dueDate > work.holdDate)
    throw new AmsError(
      422,
      "hold_deadline",
      "Move the follow-up in the original review before extending this deadline.",
    );
  const { response: _, ...unchanged } = work;
  return {
    ...unchanged,
    route: "manual",
    ownerId: input.ownerId,
    dueDate: input.dueDate,
    instruction: input.note,
    status: "open",
  };
}

function assigned(
  record: Case,
  member: AmsMember | undefined,
): CarrierAssignment | null {
  const work = record.data;
  if (
    !member ||
    member.role !== "member" ||
    !work.link ||
    work.ownerId !== member.id ||
    !canHandleCarrierWork(member, work) ||
    !["open", "working"].includes(work.status)
  )
    return null;
  return carrierAssignment.parse({
    id: record.id,
    version: record.version,
    status: work.status,
    task: work.task,
    accountId: work.link.accountId,
    policyId: work.link.policyId,
    dueDate: work.dueDate,
  });
}

export function respondCarrierWork(
  ctx: Context,
  record: Case,
  input: CarrierResponse,
  at: string,
): CarrierWork {
  const work = record.data;
  if (
    !assigned(
      record,
      ctx.members.find((m) => m.id === ctx.by),
    )
  )
    throw new AmsError(
      403,
      "permission_denied",
      "This assignment is no longer available to you.",
    );
  if (input.type === "start") {
    if (work.status !== "open")
      throw new AmsError(
        409,
        "in_progress",
        "This follow-up is already in progress.",
      );
    return { ...work, status: "working" };
  }
  return { ...work, status: "review", response: { ...input, by: ctx.by, at } };
}

// Only the actor's own open tasks are projected. The generic list, revision
// history and carrier originals remain inaccessible to the assignee.
export async function myCarrierWork(
  repo: AmsRepository,
  actor: AmsActor,
  members: AmsMember[],
) {
  const member = members.find((m) => m.id === actor.userId);
  if (actor.role !== "member" || !member?.active || member.role !== "member")
    throw new AmsError(
      403,
      "permission_denied",
      "An active staff assignment is required.",
    );
  const items: CarrierAssignment[] = [];
  let cursor: string | undefined;
  do {
    const page = await repo.list(actor.tenantId, "carrierwork", {
      ownerId: actor.userId,
      limit: 100,
      cursor,
      includeArchived: "false",
    });
    for (const row of page.items) {
      const item = assigned(row, member);
      if (item) items.push(item);
    }
    if (items.length > 10_000)
      throw new AmsError(
        413,
        "too_many_assignments",
        "The assignment list exceeds the interactive limit.",
      );
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { items };
}
