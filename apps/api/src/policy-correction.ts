import {
  amsBasisPoints,
  isRenewalClosed,
  POLICY_DETAIL_FIELDS,
  POLICY_MANAGED_FIELDS,
  withItems,
  withoutItems,
  type AmsActor,
  type AmsData,
  type AmsKind,
  type AmsRecord,
} from "@openams/contracts";
import {
  isAutomaticRenewal,
  withdrawPolicies,
  type RenewalContext,
} from "./renewal-opening.js";
import {
  accountScope,
  AmsError,
  digest,
  onAccounts,
  type AmsRepository,
  type AmsTransaction,
} from "./repository.js";

type Policy = AmsRecord<"policies">;
type Commission = AmsRecord<"commissions">;

/** Everything an account's records say about one policy, read before the change is saved. */
export interface PolicyDependents {
  /** The primary account and its epoch: any later save on the account changes it. */
  rootId: string;
  epoch: number;
  commissions: Commission[];
  draftInvoices: AmsRecord<"invoices">[];
  /** Renewals of this policy that OpenAMS looks after. */
  automaticRenewals: AmsRecord<"renewals">[];
  /** Terms that renew this one. */
  successors: Policy[];
  /** Open or settled work that would lose its policy, in words. */
  inUse: string[];
}

const many = (n: number, one: string, more = `${one}s`) =>
  n ? [`${n} ${n === 1 ? one : more}`] : [];

export async function policyDependents(
  repository: AmsRepository,
  tenant: string,
  policyId: string,
): Promise<PolicyDependents | undefined> {
  const policy = await repository.get(tenant, "policies", policyId);
  if (!policy) return;
  const scope = await accountScope(repository, tenant, policy.data.accountId);
  const [rootId] = scope;
  const epoch = await repository.transact(tenant, (tx) =>
    tx.accountEpoch(rootId),
  );
  const read = <K extends AmsKind>(kind: K) =>
    onAccounts(repository, tenant, kind, scope);
  const [
    successors,
    schedules,
    commissions,
    invoices,
    claims,
    certificates,
    services,
    renewals,
    opportunities,
    tasks,
  ] = await Promise.all([
    repository.linked(tenant, "policies", [`previous:${policyId}`]),
    repository.linked(tenant, "policychanges", [`policy:${policyId}`]),
    read("commissions"),
    read("invoices"),
    read("claims"),
    read("certificates"),
    read("services"),
    read("renewals"),
    read("opportunities"),
    read("tasks"),
  ]);
  const about = <R extends { data: { policyId?: string | null } }>(rows: R[]) =>
    rows.filter((row) => row.data.policyId === policyId);
  const live = successors.filter((term) => !term.archivedAt);
  const posted = about(invoices).filter((i) => i.data.status === "posted");
  const received = about(commissions).filter(settled);
  const automaticRenewals = renewals.filter(
    (renewal) =>
      renewal.data.policyIds.includes(policyId) && isAutomaticRenewal(renewal),
  );
  return {
    rootId,
    epoch,
    // Adjustments first: each points to the commission it adjusts.
    commissions: about(commissions).sort(
      (a, b) =>
        Number(!a.data.adjustsCommissionId) -
        Number(!b.data.adjustsCommissionId),
    ),
    draftInvoices: about(invoices).filter((i) => i.data.status === "draft"),
    automaticRenewals,
    successors: live,
    inUse: [
      ...live.map((term) => `the next term, ${term.data.number}`),
      ...posted.map((invoice) => `posted invoice ${invoice.data.number}`),
      ...many(received.length, "received commission"),
      ...many(about(claims).length, "claim"),
      ...many(
        certificates.filter(
          ({ data }) =>
            data.status !== "void" && data.policyIds.includes(policyId),
        ).length,
        "certificate",
      ),
      ...many(
        schedules.filter(
          (change) => !change.archivedAt && change.data.status === "scheduled",
        ).length,
        "scheduled endorsement",
      ),
      ...many(
        about(services).filter((s) => s.data.status !== "completed").length,
        "open service request",
      ),
      ...many(
        renewals.filter(
          (renewal) =>
            !automaticRenewals.includes(renewal) &&
            !isRenewalClosed(renewal.data.stage) &&
            [
              ...renewal.data.policyIds,
              ...renewal.data.replacementPolicyIds,
            ].includes(policyId),
        ).length,
        "open renewal",
      ),
      ...many(
        opportunities.filter(
          ({ data }) =>
            !data.closedAt && JSON.stringify(data).includes(`"${policyId}"`),
        ).length,
        "open opportunity",
        "open opportunities",
      ),
      ...many(
        about(tasks).filter((task) => task.data.status !== "done").length,
        "open task",
      ),
    ],
  };
}

type Save = <K extends AmsKind>(
  kind: K,
  value: unknown,
  previous?: AmsRecord<K>,
  options?: { archivedAt?: string | null },
) => Promise<AmsRecord<K>>;
interface Context {
  tx: AmsTransaction;
  actor: AmsActor;
  now: string;
  save: Save;
  dependents: PolicyDependents | undefined;
  renewals: RenewalContext;
  canonicalAccount: (id: string) => Promise<AmsRecord<"accounts">>;
  expectedCommission: (
    policy: Policy,
    premiumCents: number,
    transactionDate: string,
    transaction: AmsData<"commissions">["transaction"],
  ) => Promise<void>;
}
const manager = (actor: AmsActor) =>
  actor.role === "admin" || actor.role === "manager";

/** Refuses when the account changed after its records were read for this change. */
async function current({ tx, dependents }: Context) {
  if (
    !dependents ||
    (await tx.accountEpoch(dependents.rootId)) !== dependents.epoch
  )
    throw new AmsError(
      409,
      "account_changed",
      "Something else on this account was saved at the same moment. Try again.",
    );
  return dependents;
}
function free(dependents: PolicyDependents, what: string) {
  if (dependents.inUse.length)
    throw new AmsError(
      409,
      "policy_in_use",
      `${what} First close, void, reverse or withdraw what depends on it: ${dependents.inUse.join(", ")}.`,
    );
}
const isBase = ({ data }: Commission) =>
  data.transaction === "new_business" || data.transaction === "renewal";

/**
 * Corrects what was entered on a policy. It is not a policy change: coverage, premium
 * and dates the carrier changed belong in an endorsement, a cancellation or a new term.
 */
export async function correctPolicy(
  ctx: Context,
  policy: Policy,
  patch: Record<string, unknown>,
) {
  const { save, actor } = ctx;
  const before = policy.data;
  const managed: readonly string[] = POLICY_MANAGED_FIELDS;
  const allowed: readonly string[] = [...POLICY_DETAIL_FIELDS, ...managed];
  const changed = Object.keys(patch).filter(
    (field) =>
      digest(patch[field] ?? null) !==
      digest(before[field as keyof typeof before] ?? null),
  );
  const unknown = changed.find((field) => !allowed.includes(field));
  if (unknown)
    throw new AmsError(
      422,
      "immutable_field",
      `${unknown} can't be corrected here. Use the policy's own actions.`,
    );
  if (!changed.length)
    throw new AmsError(422, "no_changes", "Change at least one detail first.");
  if (!manager(actor) && changed.some((field) => managed.includes(field)))
    throw new AmsError(
      403,
      "manager_required",
      "An agency administrator or manager corrects a policy's account, number, carrier, line, dates, premium, billing, commission or producer.",
    );
  const dependents = await current(ctx);
  const next = { ...before, ...patch } as typeof before;
  if (changed.includes("accountId")) {
    const target = await ctx.canonicalAccount(String(patch.accountId));
    next.accountId = target.id;
    if (target.id !== dependents.rootId) {
      if (before.previousPolicyId)
        throw new AmsError(
          409,
          "policy_in_use",
          "This term follows another one on its account. Void it here and add it to the right account.",
        );
      free(dependents, "The policy can't move to another account yet.");
      // A file belongs to the account it is on. So does an item, but the policy is
      // about it: it takes a copy along, and the coverages and interests follow.
      if (!("sourceDocumentId" in patch)) next.sourceDocumentId = null;
      const copies = new Map<string, string>();
      const gone = new Set<string>();
      for (const id of next.exposureIds) {
        const item = before.exposureIds.includes(id)
          ? await ctx.tx.get("exposures", id)
          : null;
        if (!item) continue;
        if (item.archivedAt) gone.add(id);
        else
          copies.set(
            id,
            (
              await save("exposures", {
                ...item.data,
                accountId: target.id,
                importOrigin: null,
              })
            ).id,
          );
      }
      Object.assign(next, withItems(withoutItems(next, gone), copies));
    }
  }
  const { effectiveDate, expirationDate, cancellationDate } = next;
  if (
    cancellationDate &&
    (cancellationDate < effectiveDate || cancellationDate > expirationDate)
  )
    throw new AmsError(
      422,
      "date_outside_term",
      "The recorded cancellation would fall outside these dates.",
    );
  const previous =
    changed.includes("effectiveDate") && before.previousPolicyId
      ? await ctx.tx.get("policies", before.previousPolicyId)
      : null;
  if (
    (previous &&
      !previous.archivedAt &&
      effectiveDate < previous.data.expirationDate) ||
    (changed.includes("expirationDate") &&
      dependents.successors.some(
        (term) => term.data.effectiveDate < expirationDate,
      ))
  )
    throw new AmsError(
      422,
      "overlapping_terms",
      "These dates would overlap the term before or after this one.",
    );
  if (changed.includes("billing") && next.billing === "direct") {
    const invoice = dependents.inUse.find((item) => item.includes("invoice"));
    if (invoice || dependents.draftInvoices.length)
      throw new AmsError(
        409,
        "policy_in_use",
        "The policy has invoices. Void them before changing it to direct bill.",
      );
  }
  // A renewal covers one account and expiration, so the policy looks for another one,
  // unless a term linked to it renewed it.
  if (changed.includes("accountId") || changed.includes("expirationDate"))
    for (const renewal of dependents.automaticRenewals)
      if (
        !renewal.data.findings?.some(
          (f) =>
            f.policyId === policy.id &&
            dependents.successors.some((term) => term.id === f.nextPolicyId),
        )
      )
        await withdrawPolicies(ctx.renewals, renewal, [policy.id]);
  const saved = await save("policies", next, policy);
  await correctCommission(ctx, dependents, before, saved);
  for (const invoice of dependents.draftInvoices) {
    const corrected = {
      ...invoice.data,
      accountId: next.accountId,
      ...(invoice.data.producerId === before.producerId && {
        producerId: next.producerId,
      }),
    };
    if (digest(corrected) !== digest(invoice.data))
      await save("invoices", corrected, invoice);
  }
  return saved;
}

/** The carrier paid it, or its producer was. */
const settled = ({ data }: AmsRecord<"commissions">) =>
  data.receivedCents !== 0 || !!data.producerPaidCents;
/** Brings commission still to be received in line with a corrected policy. */
async function correctCommission(
  { save, now, expectedCommission }: Context,
  { commissions }: PolicyDependents,
  before: AmsData<"policies">,
  policy: Policy,
) {
  const after = policy.data;
  const direct = after.billing === "direct";
  const rated =
    before.commissionBps !== after.commissionBps ||
    before.billing !== after.billing;
  const premium = after.premiumCents - before.premiumCents;
  for (const commission of commissions) {
    const { data } = commission;
    // Money already received stays as it was posted. Adjust it in Billing.
    if (settled(commission)) continue;
    const base = isBase(commission);
    const premiumCents = data.premiumCents + (base ? premium : 0);
    const next = {
      ...data,
      accountId: after.accountId,
      carrier: after.carrier,
      premiumCents,
      transactionDate:
        base && data.transactionDate === before.effectiveDate
          ? after.effectiveDate
          : data.transactionDate,
      // An adjustment is an amount the carrier confirmed, not a rate.
      expectedCents:
        data.transaction !== "adjustment" && (rated || (base && premium))
          ? amsBasisPoints(premiumCents, after.commissionBps)
          : data.expectedCents,
      producerId:
        data.producerId === before.producerId
          ? after.producerId
          : data.producerId,
    };
    if (digest(next) === digest(data)) continue;
    const gone =
      !direct ||
      (!next.expectedCents &&
        !commissions.some((c) => c.data.adjustsCommissionId === commission.id));
    await save("commissions", next, commission, {
      ...(gone && { archivedAt: now }),
    });
  }
  // A policy issued without a rate has no expected commission until it gets one.
  if (
    rated &&
    direct &&
    after.status === "active" &&
    !commissions.some(isBase)
  )
    await expectedCommission(
      policy,
      after.premiumCents -
        commissions.reduce((sum, { data }) => sum + data.premiumCents, 0),
      after.effectiveDate,
      after.previousPolicyId ? "renewal" : "new_business",
    );
}

/**
 * Takes a policy entered in error out of use. It keeps its history and frees its
 * number. It does not cancel anything with the carrier.
 */
export async function voidPolicy(ctx: Context, policy: Policy) {
  const { save, now, actor } = ctx;
  if (!manager(actor))
    throw new AmsError(
      403,
      "manager_required",
      "An agency administrator or manager voids a policy entered in error.",
    );
  const dependents = await current(ctx);
  free(dependents, "The policy can't be voided yet.");
  // Each record is checked against the ones it points to, so the policy goes last.
  for (const commission of dependents.commissions)
    await save("commissions", commission.data, commission, { archivedAt: now });
  for (const invoice of dependents.draftInvoices)
    await save("invoices", invoice.data, invoice, { archivedAt: now });
  for (const renewal of dependents.automaticRenewals)
    await withdrawPolicies(ctx.renewals, renewal, [policy.id]);
  return save("policies", policy.data, policy, { archivedAt: now });
}
