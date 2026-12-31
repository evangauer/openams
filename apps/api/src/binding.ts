import {
  amsCalendarDate,
  bindingBlockers,
  bindingDraft,
  carrierIndex,
  monthsLong,
  relatedTerm,
  renewalPrice,
  sameCarrier,
  needsBindingResolution,
  outstandingRequirements,
  wholeMonths,
  type AmsBinding,
  type AmsBindingAction,
  type AmsData,
  type AmsRecord,
} from "@openams/contracts";
import { requireDownloadClearance } from "./download-reconciliation.js";
import { carriersOf } from "./change-matching.js";
import {
  accountScope,
  AmsError,
  digest,
  onAccounts,
  type AmsRepository,
  type AmsTransaction,
} from "./repository.js";

type Deal = AmsRecord<"opportunities">;
type Data = Deal["data"];
type Context = {
  tx: AmsTransaction;
  selectedPrice?: Awaited<ReturnType<typeof selectionPrice>>;
  today: string;
  timeZone: string;
  applicant: string;
  by: string;
  at: string;
  canonicalAccount: (id: string) => Promise<AmsRecord<"accounts">>;
  sameAccount: (a: string, b: string) => Promise<boolean>;
};

function blocked(message: string): never {
  throw new AmsError(409, "binding_state", message);
}
function invalid(message: string): never {
  throw new AmsError(422, "binding_details", message);
}

// Protect a client's selected quote even when another workflow edits the deal.
// Edits to the other markets and ordinary preparation still work.
export function guardBinding(
  data: Data,
  previous: Deal | undefined,
  command: string,
) {
  if (command === "opportunity.binding" || command === "opportunity.download")
    return;
  const before = previous?.data.binding;
  if (digest(before ?? null) !== digest(data.binding ?? null))
    blocked("Record the client's choice through Proposal to bind.");
  if (!before) return;
  if (data.stage === "won")
    blocked(
      "Review the issued term in Proposal to bind before recording a win.",
    );
  if (before.stopped) return;
  const chosen = (value: Data) =>
    value.markets.find((m) => m.id === before.marketId);
  if (
    !previous ||
    data.stage !== "presented" ||
    data.line !== previous.data.line ||
    data.targetYear !== previous.data.targetYear ||
    digest(chosen(previous.data) ?? null) !== digest(chosen(data) ?? null)
  )
    blocked(
      "A client choice is on file. End tracking with a reason before changing the chosen quote, line, year or outcome.",
    );
}

/** Read the same renewal evidence for a comparison and the client's later choice.
 * An issued term can supersede an offer without changing the opportunity or renewal. */
export async function selectionPrice(
  repository: AmsRepository,
  tenant: string,
  opportunity: Deal | string,
  scope?: string[],
) {
  const deal = typeof opportunity === "string"
    ? await repository.get(tenant, "opportunities", opportunity)
    : opportunity;
  if (!deal?.data.renewal) return;
  const accounts = scope ?? await accountScope(repository, tenant, deal.data.accountId);
  const accountId = accounts[0];
  const accountEpoch = await repository.transact(tenant, (tx) => tx.accountEpoch(accountId));
  const [renewal, policies, carriers] = await Promise.all([
    repository.get(tenant, "renewals", deal.data.renewal.caseId),
    onAccounts(repository, tenant, "policies", accounts),
    carriersOf(repository, tenant),
  ]);
  const policy = policies.find((p) => p.id === deal.data.renewal?.policyId);
  const index = carrierIndex(carriers);
  return {
    accountId, accountEpoch, renewal,
    price: renewalPrice(deal, renewal ? [renewal] : [], policies, carriers),
    incumbent: (name: string) => !!policy && sameCarrier(index, name, policy.data.carrier),
  };
}

async function select(
  deal: Deal,
  input: Extract<AmsBindingAction, { type: "select" }>,
  ctx: Context,
): Promise<AmsBinding> {
  const d = deal.data;
  if (d.renewal && d.expirationDate && input.effectiveDate < d.expirationDate)
    invalid("The replacement cannot overlap the expiring term.");
  if (d.binding && !d.binding.stopped)
    blocked("This opportunity already has a client choice.");
  const market = d.markets.find((m) => m.id === input.marketId);
  if (!market || market.status !== "quoted" || market.premiumCents === null)
    invalid("Select a current quote with a premium.");
  if (
    input.decisionOn > ctx.today ||
    input.decisionOn < market.submittedOn! ||
    input.decisionOn < (market.tracking?.lastContactOn || market.submittedOn!)
  )
    invalid("Record the decision between the latest quote and today.");
  if (input.expirationDate <= input.effectiveDate)
    invalid("Expiration must follow the requested effective date.");
  const { proposal } = input;
  let terms: string;
  let proposalReference: string;
  let comparison: AmsBinding["comparison"];
  if (proposal.source === "external") {
    terms = proposal.terms;
    proposalReference = proposal.reference;
  } else {
    const file = await ctx.tx.get("documents", proposal.documentId);
    const output = file?.data.submissionOutput;
    const option = output?.comparison?.options.find(
      (o) => o.marketId === market.id,
    );
    if (
      !file ||
      file.archivedAt ||
      output?.type !== "comparison" ||
      output.opportunityId !== deal.id ||
      !output.marketIds.includes(market.id) ||
      !option ||
      output.comparison?.applicant !== ctx.applicant ||
      !(await ctx.sameAccount(file.data.accountId, d.accountId)) ||
      amsCalendarDate(new Date(file.createdAt), ctx.timeZone) > input.decisionOn
    )
      invalid(
        "Select the saved comparison for this applicant and market that the client reviewed before deciding.",
      );
    const source = (await ctx.tx.revision(
      "opportunities",
      deal.id,
      output.sourceRevision,
    )) as Deal | null;
    const original = source?.data.markets.find((m) => m.id === market.id);
    if (
      !source ||
      source.data.line !== d.line ||
      source.data.targetYear !== d.targetYear ||
      !original ||
      digest(original) !== digest(market)
    )
      blocked(
        "The quote has changed since this comparison. Review a current proposal with the client.",
      );
    const current = ctx.selectedPrice;
    if (option.offer || current?.incumbent(market.carrier)) {
      const price = current?.price;
      const linked = price?.quote?.marketId === market.id ? price : undefined;
      if (
        !current ||
        (await ctx.tx.accountEpoch(current.accountId)) !== current.accountEpoch ||
        price?.source.kind === "policies" ||
        linked?.stale ||
        linked?.source.version !== option.offer?.version
      )
        blocked("The renewal changed. Review a current comparison with the client.");
      if (
        (option.offer?.effectiveDate && option.offer.effectiveDate !== input.effectiveDate) ||
        (option.offer?.expirationDate && option.offer.expirationDate !== input.expirationDate)
      )
        invalid("Check the requested dates against the renewal offer in the comparison.");
    }
    if (
      option.months !== undefined &&
      wholeMonths(input.effectiveDate, input.expirationDate) !== option.months
    )
      invalid(
        `The selected quote covers ${monthsLong(option.months)}. Check the requested dates and the proposal the client reviewed.`,
      );
    comparison = {
      documentId: file.id,
      sha256: file.data.sha256,
      sourceRevision: output.sourceRevision,
    };
    terms = option.terms;
    proposalReference = file.data.name;
  }
  return {
    selected: { at: ctx.at, by: ctx.by },
    marketId: market.id,
    quoteRevision: deal.revision,
    chosenBy: input.chosenBy,
    decisionOn: input.decisionOn,
    authorization: input.authorization,
    effectiveDate: input.effectiveDate,
    expirationDate: input.expirationDate,
    applicant: ctx.applicant,
    line: d.line,
    carrier: market.carrier,
    premiumCents: market.premiumCents,
    quoteReference: market.reference,
    terms,
    proposalReference,
    ...(comparison && { comparison }),
    conditions: [],
    reviewOn: null,
    recipient: "",
    instructions: "",
  };
}

function requireReady(d: Data, b: AmsBinding, step: "request" | "issue") {
  if (
    d.missingInfo ||
    outstandingRequirements(d.preparation, b.marketId).length
  )
    blocked(
      "Resolve the missing information and shared or selected market requirements in submission preparation.",
    );
  if (bindingBlockers(b, step).length)
    blocked("Resolve the outstanding conditions for this step first.");
}

function savePlan(
  b: AmsBinding,
  input: Extract<AmsBindingAction, { type: "plan" }>,
) {
  if (
    b.request &&
    (b.recipient !== input.recipient || b.instructions !== input.instructions)
  )
    blocked("The recorded request and destination are preserved.");
  for (const old of b.conditions) {
    const next = input.conditions.find((c) => c.id === old.id);
    if (
      !next ||
      old.label !== next.label ||
      old.dueBefore !== next.dueBefore ||
      (old.status !== "open" && digest(old) !== digest(next))
    )
      blocked(
        "Keep saved conditions and their resolutions. Record a waiver with a reason if a condition no longer applies.",
      );
  }
  if (
    b.request &&
    input.conditions.some(
      (c) =>
        c.dueBefore === "request" &&
        !b.conditions.some((old) => old.id === c.id),
    )
  )
    blocked("Only conditions for issuance can be added after the request.");
  return {
    ...b,
    reviewOn: input.reviewOn,
    recipient: input.recipient,
    instructions: input.instructions,
    conditions: input.conditions,
  };
}

export async function applyBinding(
  deal: Deal,
  input: AmsBindingAction,
  ctx: Context,
): Promise<Data> {
  const d = deal.data;
  if (d.closedAt) blocked("A closed opportunity retains its decision history.");
  if (input.type === "select")
    return {
      ...d,
      stage: "presented",
      binding: await select(deal, input, ctx),
    };
  const b = d.binding;
  if (!b || b.stopped || b.reconciliation)
    blocked("Record the client's choice first.");
  const stamp = { by: ctx.by, at: ctx.at };
  if (input.type === "stop") {
    if (b.download)
      blocked(
        "Withdraw the download review with a reason before ending tracking.",
      );
    if (b.request && !input.reference)
      invalid(
        "Record the external resolution of the request before ending tracking.",
      );
    return {
      ...d,
      binding: {
        ...b,
        stopped: { ...stamp, reason: input.reason, reference: input.reference },
      },
    };
  }
  if (input.type === "plan") {
    if (
      (b.request && !input.reviewOn) ||
      (input.reviewOn &&
        input.reviewOn !== b.reviewOn &&
        input.reviewOn < ctx.today)
    )
      invalid("Choose today or a later date for the next review.");
    return { ...d, binding: savePlan(b, input) };
  }
  if (input.type === "request" || input.type === "confirm") {
    if (
      input.occurredOn > ctx.today ||
      input.occurredOn < (b.request?.occurredOn ?? b.decisionOn) ||
      input.followUpOn < ctx.today
    )
      invalid(
        "Check the order of events. Record past activity through today and set a follow-up for today or later.",
      );
    const event = {
      ...stamp,
      occurredOn: input.occurredOn,
      reference: input.reference,
      followUpOn: input.followUpOn,
    };
    if (input.type === "request") {
      if (b.request) blocked("A request is already on file.");
      if (!b.recipient) invalid("Save a request destination first.");
      if (b.applicant !== ctx.applicant)
        blocked("The applicant changed. Review the client's choice again.");
      requireReady(d, b, "request");
      return {
        ...d,
        binding: {
          ...b,
          reviewOn: input.followUpOn,
          request: { ...event, text: bindingDraft(b) },
        },
      };
    }
    if (!b.request || b.confirmation)
      blocked("Record one carrier confirmation after a request.");
    return {
      ...d,
      binding: {
        ...b,
        reviewOn: input.followUpOn,
        confirmation: { ...event, assessment: input.assessment },
      },
    };
  }
  if (!b.confirmation)
    blocked(
      "Record the carrier's written confirmation before reviewing issuance.",
    );
  requireReady(d, b, "issue");
  const policy = input.policyId
    ? await ctx.tx.get("policies", input.policyId)
    : null;
  if (
    !policy ||
    policy.archivedAt ||
    policy.data.status !== "active" ||
    !(await ctx.sameAccount(policy.data.accountId, d.accountId))
  )
    invalid("Select an active, issued term on this account.");
  if (policy.version !== input.policyVersion)
    throw new AmsError(
      409,
      "stale_record",
      "The issued term changed. Compare the current version.",
    );
  await requireDownloadClearance(ctx, policy, deal);
  const p = policy.data;
  if (
    d.renewal &&
    (p.previousPolicyId !== d.renewal.policyId ||
      p.effectiveDate < d.expirationDate!)
  )
    invalid(
      "Choose an issued replacement linked to the expiring policy without overlap.",
    );
  if (!relatedTerm(b, p))
    invalid("Neither the carrier nor the line matches. Check the issued term.");
  if (needsBindingResolution(b, p) && !input.resolution)
    invalid(
      "Explain how the differences were resolved before recording a win.",
    );
  return {
    ...d,
    stage: "won",
    policyId: policy.id,
    closedAt: ctx.at,
    outcomeReason: input.review,
    binding: {
      ...b,
      reconciliation: {
        ...stamp,
        policyId: policy.id,
        policyVersion: policy.version,
        policyRevision: policy.revision,
        number: p.number,
        carrier: p.carrier,
        line: p.line,
        effectiveDate: p.effectiveDate,
        expirationDate: p.expirationDate,
        premiumCents: p.premiumCents,
        taxCents: p.taxCents,
        feeCents: p.feeCents,
        review: input.review,
        resolution: input.resolution,
      },
    },
  };
}
