import {
  amsCalendarDate,
  amsCanWrite,
  amsPolicyStatusAt,
  carrierKey,
  DEFAULT_RENEWAL_INCREASE_BPS,
  DEFAULT_RENEWAL_LEAD_DAYS,
  renewalOpensOn,
  sameLine,
  type AmsKind,
  type AmsMember,
  type AmsRecord,
} from "@openams/contracts";
import {
  digest,
  type AmsRepository,
  type AmsTransaction,
} from "./repository.js";

type Policy = AmsRecord<"policies">;
type Renewal = AmsRecord<"renewals">;

/** The renewal of one policy term. Two people can't open two of them. */
export const reviewId = (policyId: string) => `review_${digest(policyId)}`;

const REVIEW = "Review the expiring policy with the client.";
const REPLACE = "The carrier is not renewing. Find a replacement.";
/** Next steps OpenAMS sets by itself. Any other one is a person's plan. */
const AUTOMATIC: ReadonlySet<string> = new Set([REVIEW, REPLACE]);

/** Opened by itself, and nobody has planned anything on it yet. */
export const isUntouchedRenewal = ({ data }: Renewal) =>
  data.stage === "review" &&
  AUTOMATIC.has(data.nextAction) &&
  data.policyIds.length === 1 &&
  !data.marketing &&
  !data.premiumReview &&
  !data.checkIn &&
  !data.waitingOn &&
  !data.notes;

const dayBefore = (date: string, days: number) =>
  amsCalendarDate(
    new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000),
    "UTC",
  );
const percent = (delta: number, base: number) =>
  `${Number(((Math.abs(delta) * 100) / base).toFixed(1))}%`;
const usd = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    cents / 100,
  );

type Save = <K extends AmsKind>(
  kind: K,
  value: unknown,
  previous?: AmsRecord<K>,
  options?: { id?: string; archivedAt?: string | null },
) => Promise<AmsRecord<K>>;
interface Context {
  tx: AmsTransaction;
  save: Save;
  today: string;
  now: string;
  members: AmsMember[];
  workspace: AmsRecord<"workspace"> | null;
  canonicalAccount: (id: string) => Promise<AmsRecord<"accounts">>;
}
const leadDays = ({ workspace }: Pick<Context, "workspace">) =>
  workspace?.data.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS;

/**
 * Keeps the renewal of an issued policy in step with it: opens one when the expiration
 * is close enough, follows a corrected date or account, and puts away one that no longer
 * applies. It never changes a renewal a person has started working on.
 */
export async function followRenewal(ctx: Context, policy: Policy) {
  const { tx, save, today, now, workspace } = ctx;
  const id = reviewId(policy.id);
  const prior = await tx.get("renewals", id);
  if (prior && !isUntouchedRenewal(prior)) return;
  const { data } = policy;
  const inForce = ["active", "scheduled"].includes(
    amsPolicyStatusAt(data, today),
  );
  const open = Boolean(prior && !prior.archivedAt);
  if (!inForce || data.cancellationDate) {
    if (prior && open)
      await save("renewals", prior.data, prior, { archivedAt: now });
    return;
  }
  const lead = leadDays(ctx);
  if (!open && !data.nonrenewal) {
    const opensOn = renewalOpensOn(data.expirationDate, lead);
    if (!opensOn || opensOn > today) return;
  }
  const account = await ctx.canonicalAccount(data.accountId);
  const owner = [
    account.data.serviceOwnerId,
    data.producerId,
    account.data.producerId,
    workspace?.data.defaultOwnerId,
  ].find((candidate) =>
    ctx.members.some(
      (m) => m.id === candidate && m.active && amsCanWrite(m.role, "renewals"),
    ),
  );
  // Two thirds of the lead time leaves room to market it. One opened later than that, such
  // as in a book just moved here, is due a third before, so they don't all land on one day.
  const review = [2, 1]
    .map((thirds) =>
      dayBefore(
        data.expirationDate,
        Math.round(((lead || DEFAULT_RENEWAL_LEAD_DAYS) * thirds) / 3),
      ),
    )
    .find((day) => day > today);
  const next = {
    accountId: data.accountId,
    title: `Renewal review · ${data.number} · ${data.line}`.slice(0, 500),
    policyIds: [policy.id],
    expirationDate: data.expirationDate,
    ownerId: owner ?? null,
    followUpDate: review ?? today,
    nextAction: data.nonrenewal ? REPLACE : REVIEW,
  };
  if (!prior) return save("renewals", next, undefined, { id });
  const merged = {
    ...prior.data,
    ...next,
    ownerId: prior.data.ownerId ?? next.ownerId,
    followUpDate:
      open && prior.data.expirationDate === next.expirationDate
        ? prior.data.followUpDate
        : next.followUpDate,
  };
  if (prior.archivedAt || digest(merged) !== digest(prior.data))
    return save("renewals", merged, prior, { archivedAt: null });
}

/**
 * The next term was issued. A renewal nobody had to work on is finished; one with a
 * premium increase or another change stays open for a person.
 */
export async function settleRenewal(ctx: Context, next: Policy) {
  const { tx, save, today, workspace } = ctx;
  if (!next.data.previousPolicyId) return;
  const previous = await tx.get("policies", next.data.previousPolicyId);
  const renewal = await tx.get(
    "renewals",
    reviewId(next.data.previousPolicyId),
  );
  if (
    !previous ||
    previous.archivedAt ||
    !renewal ||
    renewal.archivedAt ||
    !isUntouchedRenewal(renewal)
  )
    return;
  const [before, after] = [previous.data, next.data];
  const delta = after.premiumCents - before.premiumCents;
  const threshold =
    workspace?.data.renewalIncreaseBps ?? DEFAULT_RENEWAL_INCREASE_BPS;
  const attention = !before.premiumCents
    ? "The expiring premium is not on file. Check the renewal terms."
    : delta > 0 && delta * 10_000 >= threshold * before.premiumCents
      ? `Premium up ${percent(delta, before.premiumCents)} to ${usd(after.premiumCents)}. Review it with the client.`
      : carrierKey(before.carrier) !== carrierKey(after.carrier) ||
          !sameLine(before.line, after.line)
        ? "The carrier or line changed at renewal. Review the new terms with the client."
        : after.effectiveDate !== before.expirationDate
          ? "The new term does not start when this one ends. Check the dates."
          : "";
  await save(
    "renewals",
    attention
      ? { ...renewal.data, nextAction: attention, followUpDate: today }
      : {
          ...renewal.data,
          stage: "renewed",
          replacementPolicyIds: [next.id],
          outcomeReason: `Renewed with ${after.carrier} as ${after.number} at ${usd(after.premiumCents)}${
            delta
              ? `, ${delta > 0 ? "up" : "down"} ${percent(delta, before.premiumCents)}`
              : ", the same premium"
          }. Coverages were not compared.`.slice(0, 500),
          followUpDate: null,
          nextAction: "",
        },
    renewal,
  );
}

/** The last expiration date whose renewals were opened, kept as this key's owner. */
export const RENEWALS_OPENED = "renewals:opened-through";
const ACCOUNTS_AT_ONCE = 30;

/** Issued policies expiring on these days that no renewal and no next term covers. */
export async function policiesToRenew(
  repository: AmsRepository,
  tenant: string,
  from: string,
  through: string,
) {
  const days: `expires:${string}`[] = [];
  for (let day = from; day <= through; day = dayBefore(day, -1))
    days.push(`expires:${day}`);
  if (!days.length) return [];
  const expiring = (await repository.linked(tenant, "policies", days)).filter(
    (policy) => !policy.archivedAt && policy.data.status === "active",
  );
  if (!expiring.length) return [];
  const covered = new Set<string>();
  for (const next of await repository.linked(
    tenant,
    "policies",
    expiring.map((policy) => `previous:${policy.id}` as const),
  ))
    if (!next.archivedAt && next.data.status !== "draft")
      covered.add(next.data.previousPolicyId!);
  const accounts = [...new Set(expiring.map((p) => p.data.accountId))];
  for (let at = 0; at < accounts.length; at += ACCOUNTS_AT_ONCE)
    for (let cursor: string | undefined; ; ) {
      const page = await repository.list(tenant, "renewals", {
        accountIds: accounts.slice(at, at + ACCOUNTS_AT_ONCE),
        // A renewal someone put away was looked at too.
        includeArchived: "true",
        limit: 500,
        cursor,
      });
      for (const { data } of page.items)
        for (const id of data.policyIds) covered.add(id);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
  return expiring
    .filter((policy) => !covered.has(policy.id))
    .sort((a, b) => a.data.expirationDate.localeCompare(b.data.expirationDate));
}

/** Days still to look at, or null when today's are done. */
export async function renewalWindow(
  repository: AmsRepository,
  tenant: string,
  today: string,
  lead: number,
) {
  const through = dayBefore(today, -lead);
  const done = await repository.transact(tenant, (tx) =>
    tx.keyOwner(RENEWALS_OPENED),
  );
  if (!lead || (done && done >= through)) return null;
  const tomorrow = dayBefore(today, -1);
  const next = done && dayBefore(done, -1);
  return { from: next && next > tomorrow ? next : tomorrow, through, done };
}
export const finishWindow = (
  repository: AmsRepository,
  tenant: string,
  { through, done }: { through: string; done: string | null },
) =>
  repository.transact(tenant, async (tx) => {
    if (done) await tx.release(RENEWALS_OPENED, done);
    await tx.unique(RENEWALS_OPENED, through);
  });
