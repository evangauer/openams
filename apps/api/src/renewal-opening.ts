import {
  amsCalendarDate,
  amsCanWrite,
  carrierKey,
  DEFAULT_RENEWAL_INCREASE_BPS,
  DEFAULT_RENEWAL_LEAD_DAYS,
  isContested,
  isNextTerm,
  isRenewed,
  nextTerms,
  renewalOpensOn,
  sameLine,
  takesOver,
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
  type RecordLink,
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
const LOST = " no longer has a next term. Check with the client.";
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
/** The outcome OpenAMS writes by itself. Any other one is a person's. */
const automaticOutcome = ({ findings = [] }: Pick<RenewalData, "findings">) =>
  `${sentences(
    findings.map((f) => f.text),
    TEXT_MAX - NOT_COMPARED.length - 1,
  )} ${NOT_COMPARED}`;

const isWithdrawn = ({ archivedAt, data }: Renewal) =>
  Boolean(archivedAt) && data.nextAction === WITHDRAWN;
/** Opened by itself, and nobody has planned anything on it yet. */
const isUntouched = ({ archivedAt, data }: Renewal) =>
  !archivedAt &&
  data.stage === "review" &&
  data.nextAction === automaticStep(data) &&
  !data.marketing &&
  !data.premiumReview &&
  !data.checkIn &&
  !data.waitingOn &&
  !data.notes;
/** Every policy on it was renewed plainly, which leaves nothing to review. */
const isDone = ({ policyIds, findings = [] }: Pick<RenewalData, "policyIds" | "findings">) =>
  findings.length === policyIds.length &&
  findings.every((f) => f.nextPolicyId && !f.review);
/** Marked renewed by OpenAMS. A person who closes one gives their own reason. */
const isFinished = ({ archivedAt, data }: Renewal) =>
  !archivedAt &&
  data.stage === "renewed" &&
  isDone(data) &&
  data.outcomeReason === automaticOutcome(data);
/** Kept in step with its policies by OpenAMS. Any other one is a person's. */
export const isAutomaticRenewal = (renewal: Renewal) =>
  isUntouched(renewal) || isFinished(renewal);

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
  /** The renewals and next terms on the accounts this change is about, as they were before it. */
  around: AccountRenewals;
  /** Everything this change has saved so far. */
  saved: readonly AmsRecord[];
}
const savedOf = <K extends AmsKind>({ saved }: RenewalContext, kind: K) =>
  saved.filter((record): record is AmsRecord<K> => record.kind === kind);

const renewalsOn = async (
  { tx, around, canonicalAccount }: RenewalContext,
  accountId: string,
) => around.renewals(tx, (await canonicalAccount(accountId)).id);

/** The renewals listing a policy on its account, as they are now. */
async function listing(ctx: RenewalContext, policy: Policy) {
  const { tx, canonicalAccount } = ctx;
  const { accountId } = policy.data;
  const client = (await canonicalAccount(accountId)).id;
  const lists = ({ data }: Renewal) => data.policyIds.includes(policy.id);
  const ids = new Set((await renewalsOn(ctx, accountId)).filter(lists).map(({ id }) => id));
  // One of them may have been opened a moment ago, for another policy of this change.
  for (const { id, data } of savedOf(ctx, "renewals").filter(lists))
    if ((await canonicalAccount(data.accountId)).id === client) ids.add(id);
  const found = await Promise.all([...ids].map((id) => tx.get("renewals", id)));
  return found.filter((one): one is Renewal => !!one && lists(one));
}

/**
 * The policies with the number of this one on its account, and those linked to it, as they
 * are in this change.
 */
async function onFile(ctx: RenewalContext, policy: Policy) {
  const { tx, around, canonicalAccount } = ctx;
  const { id } = await canonicalAccount(policy.data.accountId);
  const saved = savedOf(ctx, "policies");
  const isNew = saved.some((one) => one.id === policy.id && one.revision === 1);
  const found = await around.terms(
    tx,
    id,
    // Nothing on file can name a policy that this change creates.
    isNew ? [numberLink(policy.data.number)] : nextTermLinks(policy),
  );
  // One may have been a draft until now, or not on file under this number.
  const ids = new Set([...found, ...saved].map((one) => one.id));
  const terms = await Promise.all([...ids].map((id) => tx.get("policies", id)));
  return terms.filter(
    (one): one is Policy =>
      !!one &&
      // Other clients can have the same number, such as "TBD".
      (one.data.accountId === policy.data.accountId ||
        one.data.previousPolicyId === policy.id),
  );
}

const leadDays = ({ workspace }: RenewalContext) =>
  workspace?.data.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS;
/**
 * Whether a policy that isn't renewed should have an open renewal by today. One that ended
 * gets it only when it has just lost its renewal or its next term, and not long after.
 */
function isDue(ctx: RenewalContext, { data, archivedAt }: Policy, lost = false) {
  if (archivedAt || data.status !== "active" || data.cancellationDate)
    return false;
  const ended = data.expirationDate <= ctx.today;
  if (data.nonrenewal && !ended) return true;
  const lead = leadDays(ctx);
  const opensOn = renewalOpensOn(data.expirationDate, lead);
  if (!opensOn || opensOn > ctx.today) return false;
  return !ended || (lost && data.expirationDate > dayBefore(ctx.today, lead));
}

const titleOf = (policies: Policy[]) =>
  (policies.length === 1
    ? `${TITLE}${policies[0].data.number} · ${policies[0].data.line}`
    : `${TITLE}${policies.length} policies · ${[...new Set(policies.map((p) => p.data.line))].join(", ")}`
  ).slice(0, TEXT_MAX);

/** Who looks after a renewal: the first of these who works here and may. */
async function ownerOf(
  { members, workspace, canonicalAccount }: RenewalContext,
  accountId: string,
  policies: Policy[],
  assignedTo?: string | null,
) {
  const { data } = await canonicalAccount(accountId);
  const owner = [
    assignedTo,
    data.serviceOwnerId,
    ...policies.map((policy) => policy.data.producerId),
    data.producerId,
    workspace?.data.defaultOwnerId,
  ].find((candidate) =>
    members.some(
      (m) => m.id === candidate && m.active && amsCanWrite(m.role, "renewals"),
    ),
  );
  return owner ?? null;
}

type Automatic = Partial<RenewalData> &
  Pick<RenewalData, "accountId" | "policyIds">;

/**
 * Saves what OpenAMS knows about a renewal it looks after: its title, its next step and,
 * once every policy on it was renewed plainly, its outcome. Without policies it is put away.
 */
async function write(
  ctx: RenewalContext,
  data: Automatic,
  previous?: Renewal,
  id?: string,
) {
  const { tx, save, members, now } = ctx;
  const { accountId, policyIds, ownerId } = data;
  const policies: Policy[] = [];
  for (const policyId of policyIds) {
    const policy = await tx.get("policies", policyId);
    if (policy) policies.push(policy);
  }
  const kept = {
    ...data,
    // Whoever had it may have left since.
    ...(ownerId &&
      !members.some((m) => m.id === ownerId && m.active) && {
        ownerId: await ownerOf(ctx, accountId, policies),
      }),
  };
  if (previous && !policyIds.length)
    return save(
      "renewals",
      { ...kept, policyIds: previous.data.policyIds, findings: [], nextAction: WITHDRAWN },
      previous,
      { archivedAt: now },
    );
  // In the order of the policies, whichever changed last.
  const findings = policyIds.flatMap(
    (policyId) => data.findings?.filter((f) => f.policyId === policyId) ?? [],
  );
  const next = {
    ...kept,
    findings,
    ...((!data.title || data.title.startsWith(TITLE)) && {
      title: titleOf(policies),
    }),
    nextAction: automaticStep({ findings }),
    ...(isDone({ policyIds, findings }) && {
      stage: "renewed" as const,
      replacementPolicyIds: findings.map((f) => f.nextPolicyId!),
      outcomeReason: automaticOutcome({ findings }),
      followUpDate: null,
      nextAction: "",
    }),
  };
  if (!previous) return save("renewals", next, undefined, { id });
  if (previous.archivedAt || digest(next) !== digest(previous.data))
    return save("renewals", next, previous, { archivedAt: null });
}

/** What an automatic renewal says while it is open, also one that was finished. */
const openAgain = (renewal: Renewal, today: string): RenewalData =>
  isFinished(renewal)
    ? {
        ...renewal.data,
        stage: "review",
        replacementPolicyIds: [],
        outcomeReason: "",
        followUpDate: today,
      }
    : renewal.data;

/** Takes policies off an automatic renewal. */
export function withdrawPolicies(
  ctx: RenewalContext,
  renewal: Renewal,
  gone: string[],
) {
  const data = openAgain(renewal, ctx.today);
  return write(
    ctx,
    { ...data, policyIds: data.policyIds.filter((id) => !gone.includes(id)) },
    renewal,
  );
}

const notRenewing = ({ data }: Policy) =>
  `The carrier is not renewing ${data.number}. Find a replacement.`.slice(0, TEXT_MAX);

/** What the next terms of a policy, or the loss of one, say about its renewal. */
function findingOf(
  ctx: RenewalContext,
  policy: Policy,
  terms: Policy[],
  lost = false,
): Finding | undefined {
  const next = nextTerms(policy, terms);
  if (next.length === 1) return compared(ctx, policy, next[0]);
  const { number, nonrenewal } = policy.data;
  const text = next.length
    ? `${number} has ${next.length} next terms. Review them with the client.`
    : isContested(policy, terms)
      ? `${number}: the next term on file could follow more than one policy. Check whether one was entered twice.`
      : nonrenewal
        ? notRenewing(policy)
        : lost
          ? `${number.slice(0, TEXT_MAX - LOST.length)}${LOST}`
          : "";
  return text
    ? {
        policyId: policy.id,
        nextPolicyId: null,
        review: true,
        text: text.slice(0, TEXT_MAX),
      }
    : undefined;
}
/** About a next term, not about a notice that there will be none. */
const isAboutNext = (finding: Finding | undefined, policy: Policy) =>
  !!finding && finding.text !== notRenewing(policy);
/** A question about a next term can't wait until the usual day. */
const isUrgent = (finding: Finding | undefined, policy: Policy) =>
  !!finding?.review && isAboutNext(finding, policy);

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
  due: { policy: Policy; finding?: Finding }[],
  assignedTo: string | null = null,
) {
  const { today } = ctx;
  const policies = due.map(({ policy }) => policy);
  const { expirationDate } = policies[0].data;
  const { id: accountId } = await ctx.canonicalAccount(
    policies[0].data.accountId,
  );
  const { id, prior } = await slot(
    ctx,
    accountId,
    expirationDate,
    (open) =>
      isUntouched(open) &&
      open.data.expirationDate === expirationDate &&
      open.data.policyIds.length + policies.length <= MOST_POLICIES,
  );
  const open = prior && !prior.archivedAt ? prior.data : undefined;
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
      accountId,
      policyIds: [
        ...(open?.policyIds ?? []),
        ...policies.map((policy) => policy.id),
      ],
      findings: [
        ...(open?.findings ?? []),
        ...due.flatMap(({ finding }) => finding ?? []),
      ],
      expirationDate,
      ownerId:
        open?.ownerId ?? (await ownerOf(ctx, accountId, policies, assignedTo)),
      followUpDate: due.some(({ policy, finding }) => isUrgent(finding, policy))
        ? today
        : open
          ? open.followUpDate
          : (review ?? today),
    },
    prior ?? undefined,
    id,
  );
}

/** Opens the renewal of policies expiring together, leaving out those that need none. */
export async function openRenewal(ctx: RenewalContext, policies: Policy[]) {
  const due: Parameters<typeof join>[1] = [];
  for (const policy of policies) {
    if (!isDue(ctx, policy) || !(await listing(ctx, policy)).every(isWithdrawn))
      continue;
    const terms = await onFile(ctx, policy);
    if (!isRenewed(policy, terms))
      due.push({ policy, finding: findingOf(ctx, policy, terms) });
  }
  if (due.length) return join(ctx, due.slice(0, MOST_POLICIES));
}

/** What the next term of a policy says about its renewal. */
function compared(
  { workspace }: RenewalContext,
  previous: Policy,
  next: Policy,
): Finding {
  const [before, after] = [previous.data, next.data];
  const delta = after.premiumCents - before.premiumCents;
  const threshold =
    workspace?.data.renewalIncreaseBps ?? DEFAULT_RENEWAL_INCREASE_BPS;
  const attention =
    after.effectiveDate !== before.expirationDate
      ? `${before.number}: the new term does not start when this one ends. Check the dates.`
      : !takesOver(next, previous)
        ? `${before.number}: the new term was not in force when this one ended. Check the dates.`
        : !before.premiumCents
          ? `The expiring premium of ${before.number} is not on file. Check the renewal terms.`
          : delta > 0 && delta * 10_000 >= threshold * before.premiumCents
            ? `${before.number}: premium up ${percent(delta, before.premiumCents)} to ${usd(after.premiumCents)}. Review it with the client.`
            : carrierKey(before.carrier) !== carrierKey(after.carrier) ||
                !sameLine(before.line, after.line)
              ? `${before.number}: the carrier or line changed at renewal. Review the new terms with the client.`
              : "";
  return {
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
}

/** An issued policy as this change leaves it, and as it was before if it was on file. */
interface Change {
  policy: Policy;
  before?: Policy;
}
/** Whether a policy was renewed until this change. */
async function wasRenewed(ctx: RenewalContext, { id }: Policy, change: Change) {
  const { policy, before } = change;
  const then = id === policy.id ? before : await ctx.tx.get("policies", id);
  if (!then) return false;
  const others = (await onFile(ctx, then)).filter((one) => one.id !== policy.id);
  return isRenewed(then, before ? [...others, before] : others);
}

/**
 * Keeps the renewal of an issued policy in step with it and with its next term: opens one
 * when the expiration is close enough, takes a cancelled policy off, and notes a
 * nonrenewal or a next term. It is finished once every policy on it was renewed plainly,
 * and open again when a policy is no longer renewed. A renewal a person has started working
 * on, finished or put away is never changed. `left` is the renewal the policy was on until
 * its correction, for another client or day.
 */
async function followPolicy(
  ctx: RenewalContext,
  policy: Policy,
  change: Change,
  left?: Renewal,
) {
  const listed = await listing(ctx, policy);
  const [own, other] = listed.filter((renewal) => !isWithdrawn(renewal));
  if (own && (other || !isAutomaticRenewal(own))) return;
  const terms = await onFile(ctx, policy);
  const renewed = isRenewed(policy, terms);
  const { findings = [] } = (own ?? left)?.data ?? {};
  const noted = findings.find((f) => f.policyId === policy.id);
  const asked = isAboutNext(noted, policy);
  if (!own) {
    const lost = !renewed && (asked || (await wasRenewed(ctx, policy, change)));
    // A cancelled policy came off its renewal. In force again, it goes back.
    const back =
      policy.id === change.policy.id &&
      change.before?.data.status === "cancelled";
    if (renewed ? !left : !isDue(ctx, policy, lost || !!left || back)) return;
    // It comes back with the owner it had.
    return join(
      ctx,
      [{ policy, finding: findingOf(ctx, policy, terms, lost) }],
      (left ?? listed[0])?.data.ownerId,
    );
  }
  const next = nextTerms(policy, terms);
  const same = next.length === 1 && next[0].id === noted?.nextPolicyId;
  // What changed about the next term since is not a question about the renewal.
  if (same && renewed && isFinished(own)) return;
  if (!same && (policy.data.cancellationDate || policy.data.status === "cancelled"))
    return withdrawPolicies(ctx, own, [policy.id]);
  const finding = findingOf(ctx, policy, terms, asked);
  return write(
    ctx,
    {
      ...openAgain(own, ctx.today),
      findings: [
        ...findings.filter((f) => f !== noted),
        ...(finding ? [finding] : []),
      ],
      ...(finding?.text !== noted?.text &&
        isUrgent(finding, policy) && { followUpDate: ctx.today }),
    },
    own,
  );
}

/**
 * An issued policy was recorded or changed. Its own renewal follows it. So do those of the
 * policies it could be the next term of, now or before the change, and of any that it
 * shares a possible next term with. `left` is the renewal the change took it off.
 */
export async function followRenewals(
  ctx: RenewalContext,
  policy: Policy,
  before?: Policy,
  left?: Renewal,
) {
  const others = new Map<string, Policy>();
  for (const term of before ? [policy, before] : [policy]) {
    const { previousPolicyId } = term.data;
    const file = await onFile(ctx, term);
    const earlier = previousPolicyId
      ? [await ctx.tx.get("policies", previousPolicyId)]
      : file;
    const shared = file.filter((one) => isNextTerm(one, term));
    for (const one of [
      ...earlier.filter((one) => one && isNextTerm(term, one)),
      ...file.filter((one) => shared.some((next) => isNextTerm(next, one))),
    ])
      if (one && !one.archivedAt) others.set(one.id, one);
  }
  others.delete(policy.id);
  const change = { policy, before };
  for (const one of others.values()) await followPolicy(ctx, one, change);
  if (!policy.archivedAt) await followPolicy(ctx, policy, change, left);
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
      (r) => !isWithdrawn(r) && !isUntouched(r),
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
  const own = (await listing(ctx, policy)).find(isUntouched);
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
      isUntouched(other) &&
      other.data.policyIds.some((p) => policyIds.includes(p))
    )
      await withdrawPolicies(ctx, other, policyIds);
  }
}

/** The last daily look for policies without a renewal, kept as this key's owner. */
export const RENEWALS_CHECKED = "renewals:checked";

/**
 * Issued policies ending within these many days that are neither renewed nor on a renewal,
 * by client and day. It looks at all of them every time, so one that was missed on a day,
 * or whose client was put away then, gets its renewal on the next.
 */
export async function policiesToRenew(
  repository: AmsRepository,
  tenant: string,
  today: string,
  lead: number,
) {
  const expiring = (
    await repository.linked(
      tenant,
      "policies",
      Array.from(
        { length: lead },
        (_, at): RecordLink => `expires:${dayBefore(today, -at - 1)}`,
      ),
    )
  ).filter((policy) => !policy.archivedAt && policy.data.status === "active");
  const accounts = [...new Set(expiring.map(({ data }) => data.accountId))];
  const clients = new Map(
    (await onAccounts(repository, tenant, "accounts", accounts, "true")).map(
      (client) => [client.id, client],
    ),
  );
  // One merged into another client goes on there.
  const clientOf = (accountId: string) =>
    clients.get(accountId)?.data.consolidation?.targetId ?? accountId;
  const renewals = await onAccounts(
    repository,
    tenant,
    "renewals",
    [...new Set([...accounts, ...accounts.map(clientOf)])],
    "true",
  );
  // One that someone put away was looked at too. One on another client, which the policy
  // was on before, has no say.
  const listed = new Set(
    renewals.flatMap((renewal) =>
      isWithdrawn(renewal)
        ? []
        : renewal.data.policyIds.map((id) => `${clientOf(renewal.data.accountId)}/${id}`),
    ),
  );
  const open = expiring.filter(
    ({ id, data: { accountId } }) =>
      !clients.get(accountId)?.archivedAt &&
      !listed.has(`${clientOf(accountId)}/${id}`),
  );
  if (!open.length) return [];
  const terms = byLink(
    await repository.linked(tenant, "policies", open.flatMap(nextTermLinks)),
  );
  const together = new Map<string, Policy[]>();
  for (const policy of open) {
    const { accountId, expirationDate } = policy.data;
    const onFile = new Set(
      nextTermLinks(policy).flatMap((link) => terms.get(link) ?? []),
    );
    if (isRenewed(policy, [...onFile])) continue;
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
