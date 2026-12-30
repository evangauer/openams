import {
  amsCalendarDate,
  amsCanWrite,
  carrierKey,
  DEFAULT_RENEWAL_INCREASE_BPS,
  DEFAULT_RENEWAL_LEAD_DAYS,
  isContested,
  isNextTerm,
  isRenewalClosed,
  isRenewalOf,
  isRenewed,
  nextTerms,
  renewalOpensOn,
  sameLine,
  takesOver,
  type AmsKind,
  type AmsMember,
  type AmsRecord,
} from "@openams/contracts";
import {
  byLink,
  nextTermLinks,
  type AccountRenewals,
  type Wanted,
} from "./account-renewals.js";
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
export const automaticStep = ({ findings = [] }: Pick<RenewalData, "findings">) =>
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
/** Neither closed nor put away. */
const isOpen = ({ archivedAt, data }: Renewal) =>
  !archivedAt && !isRenewalClosed(data.stage);
/** A person closed it or put it away. */
const isSettled = (renewal: Renewal) =>
  !isOpen(renewal) && !isWithdrawn(renewal) && !isFinished(renewal);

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

/** The client a policy is on, also when its account was merged into another. */
const clientId = async (ctx: RenewalContext, { data }: Policy) =>
  (await ctx.canonicalAccount(data.accountId)).id;
const renewalsOn = async (
  { tx, around, canonicalAccount }: RenewalContext,
  accountId: string,
) => around.renewals(tx, (await canonicalAccount(accountId)).id);

/** The renewals of a policy on its account, as they are now. */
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
  // What a person closed or put away was about the end date the policy had then.
  return found.filter(
    (one): one is Renewal =>
      !!one && (isSettled(one) ? isRenewalOf(one, policy) : lists(one)),
  );
}

/** Where the terms around a policy are found. Nothing on file can name one this change creates. */
const linksAround = (ctx: RenewalContext, policy: Policy) =>
  savedOf(ctx, "policies").some(({ id, revision }) => id === policy.id && revision === 1)
    ? [numberLink(policy.data.number)]
    : nextTermLinks(policy);
/** Other clients can have the same number, such as "TBD". */
const isAround = (policy: Policy) => (one: Policy | null): one is Policy =>
  !!one &&
  (one.data.accountId === policy.data.accountId || one.data.previousPolicyId === policy.id);
/**
 * The policies with the number of this one on its account, and those linked to it, as they
 * were before this change.
 */
async function onFileBefore(ctx: RenewalContext, policy: Policy) {
  const id = await clientId(ctx, policy);
  const found = await ctx.around.terms(ctx.tx, id, linksAround(ctx, policy));
  return found.filter(isAround(policy));
}
/** The same, as this change leaves them. */
async function onFile(ctx: RenewalContext, policy: Policy) {
  const id = await clientId(ctx, policy);
  const found = await ctx.around.terms(ctx.tx, id, linksAround(ctx, policy));
  // One may have been a draft until now, or not on file under this number.
  const ids = new Set([...found, ...savedOf(ctx, "policies")].map((one) => one.id));
  const terms = await Promise.all([...ids].map((one) => ctx.tx.get("policies", one)));
  return terms.filter(isAround(policy));
}
/** Asks for the terms around all of these at once. */
async function readAround(ctx: RenewalContext, policies: Policy[]) {
  const wanted: Wanted[] = [];
  for (const policy of policies) {
    wanted.push({ accountId: await clientId(ctx, policy), links: linksAround(ctx, policy) });
  }
  await ctx.around.ready(ctx.tx, wanted);
}
/** The next terms of each of these policies, by the same rule its own renewal goes by. */
export async function nextTermsOf(ctx: RenewalContext, policies: Policy[]) {
  await readAround(ctx, policies);
  return Promise.all(
    policies.map(async (policy) => {
      const terms = await onFile(ctx, policy);
      return {
        policy,
        next: nextTerms(policy, terms),
        contested: isContested(policy, terms),
      };
    }),
  );
}

const leadDays = ({ workspace }: RenewalContext) =>
  workspace?.data.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS;
/**
 * Whether a policy that isn't renewed should have an open renewal by today, or earlier if it
 * had one already. One that ended gets it only when it has just lost its renewal or its next
 * term, and not long after.
 */
function isDue(
  ctx: RenewalContext,
  { data, archivedAt }: Policy,
  { lost = false, early = false } = {},
) {
  if (archivedAt || data.status !== "active" || data.cancellationDate)
    return false;
  const ended = data.expirationDate <= ctx.today;
  if (data.nonrenewal && !ended) return true;
  const lead = leadDays(ctx);
  const opensOn = renewalOpensOn(data.expirationDate, lead);
  if (!opensOn || (opensOn > ctx.today && !early)) return false;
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
  before: (string | null | undefined)[] = [],
) {
  const { data } = await canonicalAccount(accountId);
  const owner = [
    ...before,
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

/** Two policies on file could have the same next term, so it counts for neither. */
export const unclearNext = ({ data }: Policy) =>
  `${data.number}: the next term on file could follow more than one policy. Check whether one was entered twice.`.slice(0, TEXT_MAX);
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
      ? unclearNext(policy)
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

/**
 * One renewal for a client's policies expiring the same day; another if that one is taken.
 * One that was put away comes back for its own policies only: what is on it is about them.
 */
async function slot(
  { tx }: RenewalContext,
  accountId: string,
  expirationDate: string,
  policies: Policy[],
  joins: (open: Renewal) => boolean = () => false,
) {
  let own: { id: string; prior: Renewal } | undefined;
  for (let turn = 0; ; turn++) {
    const id = `renewal_${digest([accountId, expirationDate, turn])}`;
    const prior = await tx.get("renewals", id);
    if (!prior) return own ?? { id, prior };
    if (joins(prior)) return { id, prior };
    if (isWithdrawn(prior) && policies.every((one) => prior.data.policyIds.includes(one.id)))
      own ??= { id, prior };
  }
}

/** A policy that needs a renewal, and what to say about it there. */
interface Due {
  policy: Policy;
  finding?: Finding;
  /** Who had it on its last renewal. */
  ownerId?: string | null;
  /** The renewal a person took it off, which it doesn't go back to. */
  takenOff?: Renewal;
}
async function join(ctx: RenewalContext, due: Due[]) {
  const { today } = ctx;
  const policies = due.map(({ policy }) => policy);
  const { expirationDate } = policies[0].data;
  const accountId = await clientId(ctx, policies[0]);
  const { id, prior } = await slot(
    ctx,
    accountId,
    expirationDate,
    policies,
    (open) =>
      isUntouched(open) &&
      !due.some(({ takenOff }) => takenOff?.id === open.id) &&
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
        open?.ownerId ??
        (await ownerOf(ctx, accountId, policies, due.map((one) => one.ownerId))),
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
  const due: Due[] = [];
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

/** An issued policy as a change leaves it, and as it was if the change is about the policy. */
export interface PolicyChange {
  policy: Policy;
  before?: Policy;
  /** The renewal it came off, for another client or day, or because a person took it off. */
  left?: Renewal;
  /** The renewal a person has just chosen it for. */
  chosen?: string;
}
/** What a change means for one policy: something about the renewal it is on, or it needs one. */
interface Step extends Due {
  own?: Renewal;
  /** It comes off that renewal. */
  off?: boolean;
  /** There is something new to look at. */
  urgent?: boolean;
}
/** What someone goes by when they close the renewal of a policy or put it away. */
async function situation(ctx: RenewalContext, policy: Policy, terms: Policy[]) {
  const { status, expirationDate, nonrenewal } = policy.data;
  return {
    client: await clientId(ctx, policy),
    status,
    expirationDate,
    notice: Boolean(nonrenewal),
    next: nextTerms(policy, terms).map(({ id }) => id).sort(),
    contested: isContested(policy, terms),
    renewed: status !== "draft" && isRenewed(policy, terms),
  };
}

/**
 * What keeps the renewal of an issued policy in step with it and with its next term. One
 * opens when the expiration is close enough, a cancelled policy comes off, and a nonrenewal
 * or a next term is noted. It is finished once every policy on it was renewed plainly, and
 * open again when a policy is no longer renewed. A renewal a person has started working on,
 * closed or put away is never changed. When they were done with it and something they went by
 * changes, the policy gets another one if it still needs a renewal.
 */
async function stepsFor(
  ctx: RenewalContext,
  policy: Policy,
  change?: PolicyChange,
): Promise<Step[]> {
  const { before, left, chosen }: Partial<PolicyChange> = change ?? { before: policy };
  const listed = await listing(ctx, policy);
  const settled = listed.some(isSettled);
  const own = listed.filter(isAutomaticRenewal);
  let open = listed.some(isOpen);
  if (open && !own.length) return [];
  const terms = await onFile(ctx, policy);
  const is = await situation(ctx, policy, terms);
  const { renewed } = is;
  const noted = (one: Renewal) => one.data.findings?.find((f) => f.policyId === policy.id);
  const asked = (left ? [...own, left] : own).some((one) => isAboutNext(noted(one), policy));
  if (!own.length) {
    const was = before && (await situation(ctx, before, await onFileBefore(ctx, before)));
    if (settled && !left && (!was || digest(was) === digest(is))) return [];
    const gone = was?.next.some((id) => !is.next.includes(id));
    const lost = !renewed && (asked || !!(was?.renewed || gone));
    // A cancelled policy came off its renewal. In force again, it goes back.
    const again = lost || !!left || was?.status === "cancelled";
    const takenOff = before ? undefined : left;
    // What its renewal says about a next term goes along with it. A person has seen that.
    if (renewed ? !left || takenOff : !isDue(ctx, policy, { lost: again, early: settled })) return [];
    return [
      {
        policy,
        takenOff,
        finding: findingOf(ctx, policy, terms, lost),
        ownerId: (left ?? listed[0])?.data.ownerId,
      },
    ];
  }
  const next = nextTerms(policy, terms);
  // The next term a person had closed a renewal with is back, and they reviewed it then.
  const reviewed =
    renewed &&
    listed.some((one) => isSettled(one) && one.data.replacementPolicyIds.includes(next[0].id));
  const cancelled = policy.data.cancellationDate || policy.data.status === "cancelled";
  const finding = findingOf(ctx, policy, terms, asked);
  return own.flatMap((one): Step[] => {
    const says = noted(one);
    const same = next.length === 1 && next[0].id === says?.nextPolicyId;
    // What changed about the next term since is not a question about the renewal.
    if (same && renewed && isFinished(one)) return [];
    // It was marked renewed, and another renewal is open for the policy by now.
    const followed = open && isFinished(one);
    // A person who has just put it there wants it there.
    if (one.id !== chosen && (reviewed || followed || (cancelled && !same)))
      return [{ policy, own: one, off: true }];
    open = true;
    return [
      {
        policy,
        own: one,
        finding,
        urgent: finding?.text !== says?.text && isUrgent(finding, policy),
      },
    ];
  });
}

/** Saves all that a change means for the policies on one automatic renewal. */
async function update(ctx: RenewalContext, own: Renewal, steps: Step[]) {
  const data = openAgain(own, ctx.today);
  const changed = new Map(steps.map((step) => [step.policy.id, step]));
  let policyIds = data.policyIds.filter((id) => !changed.get(id)?.off);
  const findings = [
    ...(data.findings ?? []).filter((f) => !changed.has(f.policyId)),
    ...steps.flatMap(({ finding }) => finding ?? []),
  ];
  // It opens again without those that are on another open renewal by now.
  if (isFinished(own) && !isDone({ policyIds, findings }))
    for (const id of policyIds) {
      const policy = await ctx.tx.get("policies", id);
      if (policy && (await listing(ctx, policy)).some(isOpen))
        policyIds = policyIds.filter((one) => one !== id);
    }
  return write(
    ctx,
    {
      ...data,
      policyIds,
      findings,
      ...(steps.some(({ urgent }) => urgent) && { followUpDate: ctx.today }),
    },
    own,
  );
}

/**
 * Issued policies were recorded or changed, and all of them are saved. Their renewals follow
 * them. So do those of the policies they could be the next term of, now or before the
 * change, and of any that they share a possible next term with. All of it is worked out
 * before a renewal is saved, from what is on file once the whole change is in.
 */
export async function followRenewals(ctx: RenewalContext, changes: PolicyChange[]) {
  const touched = new Map(changes.map(({ policy }) => [policy.id, policy]));
  const terms = changes.flatMap(({ policy, before }) => before ? [policy, before] : [policy]);
  await readAround(ctx, terms);
  for (const term of terms) {
    const { previousPolicyId } = term.data;
    const file = await onFile(ctx, term);
    const earlier = previousPolicyId
      ? [await ctx.tx.get("policies", previousPolicyId)]
      : file;
    const following = file.filter((one) => isNextTerm(one, term));
    for (const one of [
      ...earlier.filter((one) => one && isNextTerm(term, one)),
      ...file.filter((one) => following.some((next) => isNextTerm(next, one))),
    ])
      if (one) touched.set(one.id, one);
  }
  const policies = [...touched.values()].filter(({ archivedAt }) => !archivedAt);
  await readAround(ctx, policies);
  const on = new Map<string, Step[]>();
  const off = new Map<string, Step[]>();
  for (const policy of policies) {
    const change = changes.find((one) => one.policy.id === policy.id);
    for (const step of await stepsFor(ctx, policy, change)) {
      const [groups, key] = step.own
        ? [on, step.own.id]
        : [off, `${await clientId(ctx, policy)}/${policy.data.expirationDate}`];
      groups.set(key, [...(groups.get(key) ?? []), step]);
    }
  }
  // One that is open again is where the others can join.
  for (const steps of on.values()) await update(ctx, steps[0].own!, steps);
  for (const due of off.values())
    for (let at = 0; at < due.length; at += MOST_POLICIES)
      await join(ctx, due.slice(at, at + MOST_POLICIES));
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
    const listed = await listing(ctx, one);
    const open = listed.some(isUntouched);
    const taken = listed.find(
      (r) => !isWithdrawn(r) && !isUntouched(r) && !(open && isSettled(r)),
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
  const accountId = await clientId(ctx, policy);
  const { id, prior } = own
    ? { id: own.id, prior: own }
    : await slot(ctx, accountId, policy.data.expirationDate, chosen);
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

/**
 * A person chose other policies for a renewal. Those they added leave the ones that opened by
 * themselves. Those they took off get one of their own when they still need it.
 */
export async function regroup(ctx: RenewalContext, renewal: Renewal, before: Renewal) {
  const { accountId, policyIds } = renewal.data;
  const without = (a: string[], b: string[]) => a.filter((id) => !b.includes(id));
  const added = without(policyIds, before.data.policyIds);
  const gone = without(before.data.policyIds, policyIds);
  if (!added.length && !gone.length) return;
  await takeOver(ctx, accountId, added, renewal.id);
  const changes: PolicyChange[] = [];
  for (const id of [...policyIds, ...gone]) {
    const policy = await ctx.tx.get("policies", id);
    if (policy)
      changes.push({
        policy,
        ...(gone.includes(id) ? { left: before } : { chosen: renewal.id }),
      });
  }
  await followRenewals(ctx, changes);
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
  const byId = new Map(expiring.map((policy) => [policy.id, policy]));
  const listed = new Set(
    renewals.flatMap((renewal) =>
      renewal.data.policyIds.flatMap((id) => {
        const policy = byId.get(id);
        return policy && !isWithdrawn(renewal) && isRenewalOf(renewal, policy)
          ? `${clientOf(renewal.data.accountId)}/${id}`
          : [];
      }),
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
