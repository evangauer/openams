import {
  amsCalendarDate,
  amsCanWrite,
  carrierKey,
  DEFAULT_RENEWAL_INCREASE_BPS,
  DEFAULT_RENEWAL_LEAD_DAYS,
  isNextTerm,
  renewalOpensOn,
  sameLine,
  type AmsKind,
  type AmsMember,
  type AmsRecord,
} from "@openams/contracts";
import { byLink, nextTermLinks, type AccountRenewals } from "./account-renewals.js";
import {
  AmsError,
  digest,
  numberLink,
  onAccounts,
  type AmsRepository,
  type AmsTransaction,
} from "./repository.js";

type Policy = AmsRecord<"policies">;
type Renewal = AmsRecord<"renewals">;
type RenewalData = Renewal["data"];
type Finding = NonNullable<RenewalData["findings"]>[number];

const REVIEW = "Review the expiring policy with the client.";
/** Archived by OpenAMS, not by a person, so it can come back. */
const WITHDRAWN = "No policy on this renewal needs one now.";
const TITLE = "Renewal review · ";
const NOT_COMPARED = "Coverages were not compared.";
const MOST_POLICIES = 100;
const TEXT_MAX = 500;

/** As many of the sentences as fit, and how many were left out. */
function sentences(all: string[], room = TEXT_MAX) {
  let text = "";
  for (const [at, next] of all.entries()) {
    const joined = text ? `${text} ${next}` : next;
    const left = all.length - at - 1;
    if (joined.length + (left ? 20 : 0) > room)
      return `${text} And ${left + 1} more.`.trim();
    text = joined;
  }
  return text;
}
/** The next step OpenAMS sets by itself. Any other one is a person's plan. */
const automaticStep = ({ findings = [] }: Pick<RenewalData, "findings">) =>
  sentences(findings.filter((f) => f.review).map((f) => f.text)) || REVIEW;

/** Opened by itself, and nobody has planned anything on it yet. */
export const isUntouchedRenewal = ({ data }: Renewal) =>
  data.stage === "review" &&
  data.nextAction === automaticStep(data) &&
  !data.marketing &&
  !data.premiumReview &&
  !data.checkIn &&
  !data.waitingOn &&
  !data.notes;
const isWithdrawn = ({ archivedAt, data }: Renewal) =>
  Boolean(archivedAt) && data.nextAction === WITHDRAWN;
const isAutomatic = (renewal: Renewal) =>
  !renewal.archivedAt && isUntouchedRenewal(renewal);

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
export interface RenewalContext {
  tx: AmsTransaction;
  save: Save;
  today: string;
  now: string;
  members: AmsMember[];
  workspace: AmsRecord<"workspace"> | null;
  canonicalAccount: (id: string) => Promise<AmsRecord<"accounts">>;
  /** The renewals and next terms on the accounts this change is about. */
  around: AccountRenewals;
  /** Whether this change is what creates the record. */
  isNew: (record: AmsRecord) => boolean;
}

const renewalsOn = async (
  { tx, around, canonicalAccount }: RenewalContext,
  accountId: string,
) => around.renewals(tx, (await canonicalAccount(accountId)).id);

/** The renewals listing a policy, as they are now, also on an account it just left. */
async function listing(ctx: RenewalContext, policy: Policy) {
  const found: Renewal[] = [];
  for (const { id, data } of await renewalsOn(ctx, policy.data.accountId)) {
    if (!data.policyIds.includes(policy.id)) continue;
    const renewal = await ctx.tx.get("renewals", id);
    if (renewal?.data.policyIds.includes(policy.id)) found.push(renewal);
  }
  return found;
}

/** Whether the next term of a policy is on file already. */
async function hasNextTerm(ctx: RenewalContext, policy: Policy) {
  const { id: accountId } = await ctx.canonicalAccount(policy.data.accountId);
  // Nothing on file can name a policy that this change creates.
  const links = ctx.isNew(policy)
    ? [numberLink(policy.data.number)]
    : nextTermLinks(policy);
  const found = await ctx.around.terms(ctx.tx, accountId, links);
  // One may have been a draft until this change.
  const terms = await Promise.all(
    found.map(({ id }) => ctx.tx.get("policies", id)),
  );
  return terms.some((term) => term && isNextTerm(term, policy));
}

const leadDays = ({ workspace }: RenewalContext) =>
  workspace?.data.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS;
const needsRenewal = ({ data, archivedAt }: Policy, today: string) =>
  !archivedAt &&
  data.status === "active" &&
  !data.cancellationDate &&
  data.expirationDate > today;

const titleOf = (policies: Policy[]) =>
  (policies.length === 1
    ? `${TITLE}${policies[0].data.number} · ${policies[0].data.line}`
    : `${TITLE}${policies.length} policies · ${[...new Set(policies.map((p) => p.data.line))].join(", ")}`
  ).slice(0, TEXT_MAX);

/**
 * Saves what OpenAMS knows about a renewal nobody has worked on: its title, its next
 * step and, once every policy on it was renewed plainly, its outcome.
 */
async function write(
  { tx, save }: RenewalContext,
  data: Partial<RenewalData> & Pick<RenewalData, "policyIds">,
  previous?: Renewal,
  id?: string,
) {
  const { policyIds } = data;
  const findings = (data.findings ?? []).filter((f) =>
    policyIds.includes(f.policyId),
  );
  const policies: Policy[] = [];
  for (const policyId of policyIds) {
    const policy = await tx.get("policies", policyId);
    if (policy) policies.push(policy);
  }
  const renewed = policyIds.flatMap(
    (policyId) =>
      findings.find((f) => f.policyId === policyId && f.nextPolicyId && !f.review) ??
      [],
  );
  const done = renewed.length === policyIds.length;
  const next = {
    ...data,
    findings,
    ...((!data.title || data.title.startsWith(TITLE)) && {
      title: titleOf(policies),
    }),
    nextAction: automaticStep({ findings }),
    ...(done && {
      stage: "renewed" as const,
      replacementPolicyIds: renewed.map((f) => f.nextPolicyId!),
      outcomeReason: `${sentences(
        renewed.map((f) => f.text),
        TEXT_MAX - NOT_COMPARED.length - 1,
      )} ${NOT_COMPARED}`,
      followUpDate: null,
      nextAction: "",
    }),
  };
  if (!previous) return save("renewals", next, undefined, { id });
  if (previous.archivedAt || digest(next) !== digest(previous.data))
    return save("renewals", next, previous, { archivedAt: null });
}

/** Takes policies off a renewal nobody has worked on, and what a next term said about it. */
export async function withdrawPolicies(
  ctx: RenewalContext,
  renewal: Renewal,
  gone: string[],
) {
  const { data } = renewal;
  const policyIds = data.policyIds.filter((id) => !gone.includes(id));
  if (!policyIds.length)
    return ctx.save(
      "renewals",
      { ...data, findings: [], nextAction: WITHDRAWN },
      renewal,
      { archivedAt: ctx.now },
    );
  return write(
    ctx,
    {
      ...data,
      policyIds,
      findings: data.findings?.filter(
        (f) => !f.nextPolicyId || !gone.includes(f.nextPolicyId),
      ),
    },
    renewal,
  );
}

const nonrenewalOf = ({ id, data }: Policy): Finding[] =>
  data.nonrenewal
    ? [
        {
          policyId: id,
          nextPolicyId: null,
          review: true,
          text: `The carrier is not renewing ${data.number}. Find a replacement.`.slice(
            0,
            TEXT_MAX,
          ),
        },
      ]
    : [];

/** One renewal for a client's policies expiring the same day; another if that one is taken. */
async function slot(
  { tx }: RenewalContext,
  accountId: string,
  expirationDate: string,
  joins: (open: Renewal) => boolean,
) {
  for (let turn = 0; ; turn++) {
    const id = `renewal_${digest([accountId, expirationDate, turn])}`;
    const prior = await tx.get("renewals", id);
    if (!prior || isWithdrawn(prior) || joins(prior)) return { id, prior };
  }
}

async function join(
  ctx: RenewalContext,
  policies: Policy[],
  assignedTo: string | null = null,
) {
  const { today, workspace, members } = ctx;
  const { accountId, expirationDate } = policies[0].data;
  const account = await ctx.canonicalAccount(accountId);
  const { id, prior } = await slot(
    ctx,
    account.id,
    expirationDate,
    (open) =>
      isAutomatic(open) &&
      open.data.expirationDate === expirationDate &&
      open.data.policyIds.length + policies.length <= MOST_POLICIES,
  );
  const open = prior && !prior.archivedAt ? prior.data : undefined;
  const owner = [
    assignedTo,
    account.data.serviceOwnerId,
    ...policies.map((policy) => policy.data.producerId),
    account.data.producerId,
    workspace?.data.defaultOwnerId,
  ].find((candidate) =>
    members.some(
      (m) => m.id === candidate && m.active && amsCanWrite(m.role, "renewals"),
    ),
  );
  // Two thirds of the lead time leaves room to market it. One opened later than that, such
  // as in a book just moved here, is due a third before, so they don't all land on one day.
  const review = [2, 1]
    .map((thirds) =>
      dayBefore(
        expirationDate,
        Math.round(
          ((leadDays(ctx) || DEFAULT_RENEWAL_LEAD_DAYS) * thirds) / 3,
        ),
      ),
    )
    .find((day) => day > today);
  return write(
    ctx,
    {
      ...prior?.data,
      title: open?.title,
      accountId: account.id,
      policyIds: [
        ...(open?.policyIds ?? []),
        ...policies.map((policy) => policy.id),
      ],
      findings: [...(open?.findings ?? []), ...policies.flatMap(nonrenewalOf)],
      expirationDate,
      ownerId: open?.ownerId ?? owner ?? null,
      followUpDate: open ? open.followUpDate : (review ?? today),
    },
    prior ?? undefined,
    id,
  );
}

/** Whether the renewal of a policy should be open by today. */
const isDue = (ctx: RenewalContext, policy: Policy) => {
  if (!needsRenewal(policy, ctx.today)) return false;
  if (policy.data.nonrenewal) return true;
  const opensOn = renewalOpensOn(policy.data.expirationDate, leadDays(ctx));
  return Boolean(opensOn && opensOn <= ctx.today);
};

/** Opens the renewal of policies expiring together, leaving out those that need none. */
export async function openRenewal(ctx: RenewalContext, policies: Policy[]) {
  const due: Policy[] = [];
  for (const policy of policies)
    if (
      isDue(ctx, policy) &&
      (await listing(ctx, policy)).every(isWithdrawn) &&
      !(await hasNextTerm(ctx, policy))
    )
      due.push(policy);
  if (due.length) return join(ctx, due.slice(0, MOST_POLICIES));
}

/**
 * Keeps the renewal of an issued policy in step with it: opens one when the expiration
 * is close enough, notes a nonrenewal and takes a cancelled policy off. It never changes
 * a renewal a person has started working on, finished or put away.
 */
export async function followRenewal(ctx: RenewalContext, policy: Policy) {
  const listed = await listing(ctx, policy);
  const open = listed.find(isAutomatic);
  if (!open) {
    if (
      !listed.every(isWithdrawn) ||
      !isDue(ctx, policy) ||
      (await hasNextTerm(ctx, policy))
    )
      return;
    // It may come back from another date or account with the owner it had.
    return join(ctx, [policy], listed[0]?.data.ownerId);
  }
  const { findings = [] } = open.data;
  if (findings.some((f) => f.policyId === policy.id && f.nextPolicyId)) return;
  if (policy.data.cancellationDate || policy.data.status === "cancelled")
    return withdrawPolicies(ctx, open, [policy.id]);
  return write(
    ctx,
    {
      ...open.data,
      findings: [
        ...findings.filter((f) => f.policyId !== policy.id),
        ...nonrenewalOf(policy),
      ],
    },
    open,
  );
}

/** The policy this term renews and the renewal that opened by itself for it, if any. */
async function renewedBy(ctx: RenewalContext, next: Policy) {
  const { accountId, previousPolicyId, effectiveDate } = next.data;
  for (const { id, data } of await renewalsOn(ctx, accountId)) {
    // Without a link, its policy ends the day this term begins.
    if (
      previousPolicyId
        ? !data.policyIds.includes(previousPolicyId)
        : data.expirationDate !== effectiveDate
    )
      continue;
    const renewal = await ctx.tx.get("renewals", id);
    if (!renewal || !isAutomatic(renewal)) continue;
    for (const policyId of renewal.data.policyIds) {
      if (previousPolicyId && policyId !== previousPolicyId) continue;
      const previous = await ctx.tx.get("policies", policyId);
      if (previous && !previous.archivedAt && isNextTerm(next, previous))
        return { previous, renewal };
    }
  }
}

/**
 * The next term was issued. A renewal nobody had to work on is finished once all its
 * policies are renewed; one with a premium increase or another change waits for a person.
 */
export async function settleRenewal(ctx: RenewalContext, next: Policy) {
  const { today, workspace } = ctx;
  const found = await renewedBy(ctx, next);
  if (!found) return;
  const { previous, renewal } = found;
  const [before, after] = [previous.data, next.data];
  const delta = after.premiumCents - before.premiumCents;
  const threshold =
    workspace?.data.renewalIncreaseBps ?? DEFAULT_RENEWAL_INCREASE_BPS;
  const attention = !before.premiumCents
    ? `The expiring premium of ${before.number} is not on file. Check the renewal terms.`
    : delta > 0 && delta * 10_000 >= threshold * before.premiumCents
      ? `${before.number}: premium up ${percent(delta, before.premiumCents)} to ${usd(after.premiumCents)}. Review it with the client.`
      : carrierKey(before.carrier) !== carrierKey(after.carrier) ||
          !sameLine(before.line, after.line)
        ? `${before.number}: the carrier or line changed at renewal. Review the new terms with the client.`
        : after.effectiveDate !== before.expirationDate
          ? `${before.number}: the new term does not start when this one ends. Check the dates.`
          : "";
  const finding: Finding = {
    policyId: previous.id,
    nextPolicyId: next.id,
    review: Boolean(attention),
    text: (
      attention ||
      `${before.number} renewed with ${after.carrier}${after.number === before.number ? "" : ` as ${after.number}`} at ${usd(after.premiumCents)}${
        delta
          ? `, ${delta > 0 ? "up" : "down"} ${percent(delta, before.premiumCents)}`
          : ", the same premium"
      }.`
    ).slice(0, TEXT_MAX),
  };
  return write(
    ctx,
    {
      ...renewal.data,
      findings: [
        ...(renewal.data.findings ?? []).filter(
          (f) => f.policyId !== previous.id,
        ),
        finding,
      ],
      ...(attention && { followUpDate: today }),
    },
    renewal,
  );
}

/**
 * A person plans the renewal of a policy. They take over one that only opened by itself,
 * with every policy on it, or start one with the policies they chose.
 */
export async function planRenewal(
  ctx: RenewalContext,
  policy: Policy,
  also: Policy[],
) {
  const chosen = [policy, ...also];
  if (new Set(chosen.map((p) => p.id)).size !== chosen.length)
    throw new AmsError(422, "invalid_servicing", "List each policy once.");
  for (const one of chosen) {
    const taken = (await listing(ctx, one)).find(
      (r) => !isWithdrawn(r) && !isAutomatic(r),
    );
    if (taken)
      throw new AmsError(
        409,
        "servicing_state",
        taken.archivedAt
          ? `The renewal review of ${one.data.number} is archived. Ask a manager to restore it.`
          : `A renewal review has already been started for ${one.data.number}. Open it in Renewals.`,
      );
  }
  const own = (await listing(ctx, policy)).find(isAutomatic);
  const accountId = (await ctx.canonicalAccount(policy.data.accountId)).id;
  const { id, prior } = own
    ? { id: own.id, prior: own }
    : await slot(ctx, accountId, policy.data.expirationDate, () => false);
  const kept: Policy[] = [];
  for (const policyId of own?.data.policyIds ?? []) {
    const listed =
      chosen.find((p) => p.id === policyId) ??
      (await ctx.tx.get("policies", policyId));
    if (listed) kept.push(listed);
  }
  const policies = [
    ...kept,
    ...chosen.filter((p) => !kept.some((k) => k.id === p.id)),
  ];
  await takeOver(ctx, accountId, policies.map((p) => p.id), id);
  return {
    id,
    previous: prior ?? undefined,
    data: {
      ...prior?.data,
      accountId,
      title: titleOf(policies),
      policyIds: policies.map((p) => p.id),
      findings: own?.data.findings ?? [],
      expirationDate: policy.data.expirationDate,
    },
  };
}

/** Policies on a renewal a person planned leave the ones that opened by themselves. */
export async function takeOver(
  ctx: RenewalContext,
  accountId: string,
  policyIds: string[],
  renewalId: string,
) {
  if (!policyIds.length) return;
  for (const { id, data } of await renewalsOn(ctx, accountId)) {
    if (id === renewalId || !data.policyIds.some((p) => policyIds.includes(p)))
      continue;
    const other = await ctx.tx.get("renewals", id);
    if (
      other &&
      isAutomatic(other) &&
      other.data.policyIds.some((p) => policyIds.includes(p))
    )
      await withdrawPolicies(ctx, other, policyIds);
  }
}

/** The last expiration date whose renewals were opened, kept as this key's owner. */
export const RENEWALS_OPENED = "renewals:opened-through";
const ACCOUNTS_AT_ONCE = 30;

/** Issued policies expiring on these days that no renewal and no next term covers, by client and day. */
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
  const accounts = [...new Set(expiring.map((p) => p.data.accountId))];
  for (let at = 0; at < accounts.length; at += ACCOUNTS_AT_ONCE)
    for (const renewal of await onAccounts(
      repository,
      tenant,
      "renewals",
      accounts.slice(at, at + ACCOUNTS_AT_ONCE),
      // A renewal someone put away was looked at too.
      "true",
    ))
      if (!isWithdrawn(renewal))
        for (const id of renewal.data.policyIds) covered.add(id);
  const open = expiring.filter((policy) => !covered.has(policy.id));
  if (!open.length) return [];
  const terms = byLink(
    await repository.linked(tenant, "policies", open.flatMap(nextTermLinks)),
  );
  const together = new Map<string, Policy[]>();
  for (const policy of open) {
    if (
      nextTermLinks(policy).some((link) =>
        terms.get(link)?.some((next) => isNextTerm(next, policy)),
      )
    )
      continue;
    const { accountId, expirationDate } = policy.data;
    const key = `${expirationDate}/${accountId}`;
    const same = together.get(key);
    if (same) same.push(policy);
    else together.set(key, [policy]);
  }
  return [...together]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([, policies]) => {
      policies.sort((a, b) => a.data.number.localeCompare(b.data.number));
      const groups: Policy[][] = [];
      for (let at = 0; at < policies.length; at += MOST_POLICIES)
        groups.push(policies.slice(at, at + MOST_POLICIES));
      return groups;
    });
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
