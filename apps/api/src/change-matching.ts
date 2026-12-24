import {
  amsPolicyStatusAt,
  carrierIndex,
  carrierKey,
  findCarrier,
  policyNumberKey,
  repeatedChanges,
  termDuration,
  sameLine,
  samePolicyNumber,
  sharedNumber,
  type AmsRecord,
  type ChangeFact,
  type ChangeEvent,
  type ChangeResult,
} from "@openams/contracts";
import {
  numberLink,
  type AmsRepository,
  type RecordLink,
} from "./repository.js";

type Policy = AmsRecord<"policies">;
type Scheduled = AmsRecord<"policychanges">;
const norm = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
/** What a recorded event is reserved under. Saved reservations depend on it. */
export const eventKey = (fact: ChangeFact) =>
  JSON.stringify([fact.number, fact.kind, norm(fact.reference)]);
/** Premium given back, as a change. null: none was recorded. */
const returned = (cents: number | undefined) =>
  cents === undefined ? null : -cents;
/** Two references agree however a carrier or a person spaced and punctuated them. */
const sameReference = (a: string, b: string) =>
  norm(a) === norm(b) || samePolicyNumber(a, b);

/** The agency's own names for things: its carrier directory and merged accounts. */
interface Names {
  carrier: (name: string) => string;
  account: (id: string) => string;
}
/** The agency's whole carrier directory. */
export async function carriersOf(repository: AmsRepository, tenant: string) {
  const carriers: AmsRecord<"carriers">[] = [];
  let cursor: string | undefined;
  do {
    const page = await repository.list(tenant, "carriers", {
      limit: 500,
      cursor,
      includeArchived: "false",
    });
    carriers.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return carriers;
}
async function carrierNamesFor(repository: AmsRepository, tenant: string) {
  const index = carrierIndex(await carriersOf(repository, tenant));
  return (name: string) =>
    findCarrier(index, name)?.id ?? `name:${carrierKey(name)}`;
}
/** Only terms that share a number across accounts need to know about merged ones. */
async function mergedAccounts(
  repository: AmsRepository,
  tenant: string,
  terms: Policy[],
) {
  const accounts = new Map<string, Set<string>>();
  for (const { data } of terms) {
    const key = policyNumberKey(data.number);
    accounts.set(key, (accounts.get(key) ?? new Set()).add(data.accountId));
  }
  const ids = new Set(
    [...accounts.values()].filter((set) => set.size > 1).flatMap((set) => [...set]),
  );
  const targets = new Map(
    await Promise.all(
      [...ids].map(async (id): Promise<[string, string]> => {
        const account = await repository.get(tenant, "accounts", id);
        return [id, account?.data.consolidation?.targetId ?? id];
      }),
    ),
  );
  return (id: string) => targets.get(id) ?? id;
}
/** Policies whose own history is read at the same time. */
const HISTORY_READS = 8;

interface Endorsements {
  events: ChangeEvent[];
  /** The policy revision each scheduled endorsement was applied in. */
  applied: Map<string, number>;
  complete: boolean;
}
/** The endorsements recorded on one policy, from every save it ever had. */
async function endorsementsOf(
  repository: AmsRepository,
  tenant: string,
  policy: Policy,
): Promise<Endorsements> {
  const found: Endorsements = { events: [], applied: new Map(), complete: false };
  for (const row of await repository.recordHistory(
    tenant,
    "policies",
    policy.id,
  )) {
    const term = row.records.find(
      (r) => r.kind === "policies" && r.id === policy.id,
    );
    if (!term) continue;
    if (term.revision === 1) found.complete = true;
    if (row.action === "policyChange.apply") {
      const schedule = row.records.find((r) => r.kind === "policychanges");
      if (schedule) found.applied.set(schedule.id, term.revision);
    }
    // Scheduling creates a policychanges record only. Count an immediate
    // endorsement only when that command wrote the policy itself.
    if (row.action !== "policy.endorse") continue;
    const { sourceReference, effectiveDate, premiumDeltaCents } = row.details;
    if (
      typeof sourceReference === "string" &&
      typeof effectiveDate === "string" &&
      typeof premiumDeltaCents === "number"
    )
      found.events.push({
        kind: "endorsement",
        status: "applied",
        effectiveDate,
        reference: sourceReference,
        delta: premiumDeltaCents,
        revision: term.revision,
      });
  }
  return found;
}

/**
 * Compares each change with the policies, schedules and history it is about. Every
 * lookup is complete whatever the size of the book, so a missing record is missing.
 */
export async function matchChanges(
  repository: AmsRepository,
  tenant: string,
  facts: ChangeFact[],
) {
  // Capture the audit boundary before reading other collections. Check it
  // again under the write lock so even a newly added competing term counts.
  const sequence =
    (await repository.history(tenant, undefined, undefined, 1)).items[0]
      ?.sequence ?? 0;
  const inUse = async (links: RecordLink[]) =>
    links.length
      ? (await repository.linked(tenant, "policies", links)).filter(
          (p) => !p.archivedAt,
        )
      : [];
  const numbered = await inUse(
    facts.flatMap((f) =>
      (f.priorNumber ? [f.number, f.priorNumber] : [f.number]).map(numberLink),
    ),
  );
  // A renewed term may carry a new number, so read every linked successor too.
  const successors = facts.some((f) => f.kind === "renewal")
    ? await inUse(numbered.map((p) => `previous:${p.id}` as const))
    : [];
  const terms = [
    ...new Map([...numbered, ...successors].map((p) => [p.id, p])).values(),
  ];
  const names: Names = {
    carrier: await carrierNamesFor(repository, tenant),
    account: await mergedAccounts(repository, tenant, numbered),
  };
  // Endorsements are matched in the history of the terms that include their date.
  const endorsed = numbered.filter((p) =>
    facts.some(
      (f) =>
        f.kind === "endorsement" &&
        samePolicyNumber(f.number, p.data.number) &&
        includesDate(p, f.effectiveDate),
    ),
  );
  const schedules = endorsed.length
    ? (
        await repository.linked(
          tenant,
          "policychanges",
          endorsed.map((p) => `policy:${p.id}` as const),
        )
      ).filter((change) => !change.archivedAt)
    : [];
  const endorsements = new Map<string, Endorsements>();
  for (let at = 0; at < endorsed.length; at += HISTORY_READS)
    await Promise.all(
      endorsed.slice(at, at + HISTORY_READS).map(async (policy) => {
        endorsements.set(
          policy.id,
          await endorsementsOf(repository, tenant, policy),
        );
      }),
    );
  const duplicates = repeatedChanges(facts);
  const results = facts.map((fact) => {
    const candidates = family(terms, fact.number, fact.effectiveDate, names);
    const result =
      fact.kind === "renewal"
        ? compareRenewal(fact, terms, names)
        : fact.kind === "new_business"
          ? compareNew(fact, candidates, names)
          : compare(fact, candidates, schedules, endorsements, names);
    if (fact.source?.incomplete) {
      result.status = "exception";
      delete result.recordable;
      delete result.creatable;
      result.issues.unshift("The original transaction is incomplete. Check a complete copy before recording.");
    }
    if (duplicates.has(fact)) {
      result.status = "duplicate";
      delete result.recordable;
      delete result.creatable;
      result.issues.unshift(
        "Repeated reference or source transaction in this file. Check each occurrence.",
      );
    }
    return result;
  });
  return { sequence, results };
}

const includesDate = ({ data: p }: Policy, date: string) =>
  p.effectiveDate <= date && date < p.expirationDate;
/**
 * The terms a number refers to. Numbers agree without regard to case, spaces and
 * separators. An exact spelling can distinguish unrelated historical numbers, but
 * cannot identify the insured when another spelling also covers the date. Include
 * expiration day because a cancellation or renewal can fall on that boundary.
 */
function family(terms: Policy[], number: string, date: string, names: Names) {
  const all = terms.filter((p) => samePolicyNumber(p.data.number, number));
  if (!shared(all, names)) return all;
  if (all.some(({ data: p }) =>
    p.number !== number && p.effectiveDate <= date && date <= p.expirationDate
  )) return all;
  const exact = all.filter((p) => p.data.number === number);
  return exact.length ? exact : all;
}
const shared = (terms: Policy[], names: Names) =>
  sharedNumber(terms, names.carrier, names.account);
/** Notes where the file and the policy name a different carrier or line. */
function checkNames(
  row: ChangeResult,
  { data: p }: Policy,
  fact: ChangeFact,
  names: Names,
) {
  if (names.carrier(p.carrier) !== names.carrier(fact.carrier)) {
    row.policyCarrier = p.carrier;
    row.issues.push("Carrier differs from the policy.");
  }
  if (!sameLine(p.line, fact.line)) {
    row.policyLine = p.line;
    row.issues.push("Line differs from the policy.");
  }
}

function compare(
  fact: ChangeFact,
  terms: Policy[],
  schedules: Scheduled[],
  endorsements: Map<string, Endorsements>,
  names: Names,
): ChangeResult {
  const issues: string[] = [];
  const row: ChangeResult = { fact, status: "exception", issues };
  const exception = (issue: string) => {
    issues.push(issue);
    return row;
  };
  if (!terms.length) return exception("No policy with this number.");
  if (shared(terms, names))
    return exception(
      "Number shared across accounts, lines or carriers. Verify the insured.",
    );
  const date = fact.effectiveDate;
  const possible = terms.filter(
    (p) =>
      includesDate(p, date) ||
      (fact.kind === "cancellation" && date === p.data.expirationDate),
  );
  if (!possible.length)
    return exception("Effective date falls outside the policy terms.");
  if (possible.length !== 1)
    return exception(
      "Multiple terms include this date. Check the term boundary.",
    );
  const policy = possible[0],
    p = policy.data;
  if (p.status === "draft")
    return exception("Only a draft exists. Verify issuance first.");
  row.policyId = policy.id;
  row.policyVersion = policy.version;
  row.accountId = p.accountId;
  checkNames(row, policy, fact, names);
  const same = !issues.length;
  let candidates: ChangeEvent[] = [];
  if (fact.kind === "cancellation") {
    if (p.status === "cancelled" && p.cancellationDate)
      candidates.push({
        kind: fact.kind,
        status: "cancelled",
        reference: p.sourceReference,
        effectiveDate: p.cancellationDate,
        delta: returned(p.returnPremiumCents),
      });
    for (const r of p.reinstatements)
      candidates.push({
        kind: fact.kind,
        status: "reinstated",
        reference: r.cancellationReference,
        effectiveDate: r.cancellationDate,
        delta: returned(r.returnPremiumCents),
        reinstatedOn: r.effectiveDate,
      });
    if (fact.delta !== null && (fact.delta > 0 || -fact.delta > p.premiumCents))
      issues.push(
        "Check the cancellation premium separately. It is not a return within the term premium.",
      );
    if (!candidates.length) {
      // The amount note above is advice. It does not block recording.
      if (p.status === "active" && same) row.recordable = true;
      return exception(
        "No recorded cancellation. Verify the notice and carrier confirmation.",
      );
    }
  } else if (fact.kind === "reinstatement") {
    for (const r of p.reinstatements)
      candidates.push({
        kind: fact.kind,
        status: "reinstated",
        reference: r.sourceReference,
        effectiveDate: r.effectiveDate,
        delta: null,
      });
    if (fact.delta !== null && fact.delta !== 0)
      issues.push(
        "Check the reinstatement premium separately. The reinstatement record has no premium adjustment.",
      );
  } else {
    if (amsPolicyStatusAt(p, date) === "cancelled")
      issues.push("The effective date is in a recorded cancellation interval.");
    const history = endorsements.get(policy.id);
    if (!history?.complete)
      issues.push(
        "Endorsement history is incomplete. Check the original policy history.",
      );
    candidates = [...(history?.events ?? [])];
    for (const { id, data } of schedules) {
      if (data.policyId !== policy.id) continue;
      candidates.push({
        kind: fact.kind,
        status: data.status,
        reference: data.change.sourceReference,
        effectiveDate: data.change.effectiveDate,
        delta: data.change.premiumDeltaCents,
        scheduleId: id,
        revision: history?.applied.get(id),
      });
    }
  }
  const references = candidates.filter((c) =>
    sameReference(c.reference, fact.reference),
  );
  const dated = candidates.filter((c) => c.effectiveDate === date);
  const choices = references.length ? references : dated;
  if (choices.length > 1)
    return exception("Multiple recorded changes share this reference or date.");
  const event =
    choices[0] ??
    (fact.kind === "cancellation" && candidates.length === 1
      ? candidates[0]
      : undefined);
  if (!event && fact.kind === "reinstatement") {
    // Only the open cancellation can be reinstated, and only with its evidence.
    if (p.status !== "cancelled")
      return exception(
        "The policy is not cancelled, and no reinstatement is recorded with this reference or effective date.",
      );
    if (!p.cancellationDate || date < p.cancellationDate)
      return exception(
        "The reinstatement date is before the recorded cancellation.",
      );
    if (same && p.cancellationReason && p.sourceReference)
      row.recordable = true;
    return exception(
      "No reinstatement recorded with this reference or effective date.",
    );
  }
  if (!event) {
    // Offer to record an endorsement only when nothing else is in doubt.
    if (
      fact.kind === "endorsement" &&
      !issues.length &&
      p.status === "active" &&
      fact.delta !== null &&
      p.premiumCents + fact.delta >= 0
    )
      row.recordable = true;
    return exception(
      fact.kind === "cancellation"
        ? "No cancellation recorded with this reference or effective date."
        : "No endorsement recorded with this reference or effective date.",
    );
  }
  row.recorded = event;
  if (!references.length) issues.push("Carrier reference differs.");
  if (event.effectiveDate !== date) issues.push("Effective date differs.");
  if (
    fact.kind === "cancellation" &&
    fact.delta &&
    -fact.delta <= p.premiumCents &&
    fact.delta !== event.delta
  )
    issues.push(
      event.delta === null
        ? "The return premium is not on the recorded cancellation yet."
        : "Return premium differs.",
    );
  if (fact.kind === "cancellation" && event.status === "reinstated")
    issues.push(
      "Coverage was recorded as reinstated. Check the timeline before acting.",
    );
  if (
    fact.kind === "reinstatement" &&
    p.status === "cancelled" &&
    (p.cancellationDate ?? "") >= event.effectiveDate
  )
    issues.push(
      "Coverage was cancelled again after this reinstatement. Check the timeline before acting.",
    );
  if (fact.kind === "endorsement") {
    if (event.delta !== fact.delta) issues.push("Premium change differs.");
    if (event.status === "withdrawn")
      issues.push("This scheduled endorsement was withdrawn.");
    if (event.status === "scheduled") {
      if (
        schedules.find((s) => s.id === event.scheduleId)?.data.baseVersion !==
        policy.version
      )
        issues.push("The policy changed after scheduling.");
      if (!issues.length) row.status = "scheduled";
      return exception(
        "Scheduled endorsement awaits application. Recheck after it is applied.",
      );
    }
  }
  if (!issues.length) row.status = "matched";
  return row;
}

// A renewal is recorded as the term that follows the expiring one. The file
// supplies the new term's dates and premium; the expiring term supplies the
// insured. A number or date alone never chooses between insureds.
function compareRenewal(
  fact: ChangeFact,
  terms: Policy[],
  names: Names,
): ChangeResult {
  const issues: string[] = [];
  const row: ChangeResult = { fact, status: "exception", issues };
  const exception = (issue: string) => {
    issues.push(issue);
    return row;
  };
  const date = fact.effectiveDate;
  if (!fact.expirationDate || fact.premium === undefined)
    return exception("The renewal has no expiration date or term premium.");
  const known = family(terms, fact.priorNumber ?? fact.number, date, names);
  if (!known.length)
    return exception(
      fact.priorNumber
        ? "No policy with the prior number."
        : "No policy with this number.",
    );
  if (shared(known, names))
    return exception(
      "Number shared across accounts, lines or carriers. Verify the insured.",
    );
  const priors = known.filter(
    ({ data: p }) => p.expirationDate === date && p.status !== "draft",
  );
  if (priors.length !== 1)
    return exception(
      "No single issued term ends on the renewal date. Check for a gap or overlap.",
    );
  const prior = priors[0],
    p = prior.data;
  row.policyId = prior.id;
  row.policyVersion = prior.version;
  row.accountId = p.accountId;
  checkNames(row, prior, fact, names);
  if (!["active", "expired"].includes(p.status))
    issues.push(
      `The expiring term is ${p.status}. Check its history before relying on a renewal.`,
    );
  if (p.nonrenewal)
    issues.push("A nonrenewal notice is recorded on the expiring term.");
  // Linked successors, plus any term of the same insured that starts that day.
  const next = terms.filter(
    (t) =>
      t.id !== prior.id &&
      (t.data.previousPolicyId === prior.id ||
        (samePolicyNumber(t.data.number, fact.number) &&
          t.data.effectiveDate === date &&
          !shared([prior, t], names))),
  );
  if (next.length > 1)
    return exception(
      "More than one term follows the expiring term. Check for a duplicate renewal.",
    );
  if (!next.length) {
    if (
      terms.some(
        (t) =>
          t.id !== prior.id &&
          samePolicyNumber(t.data.number, fact.number) &&
          t.data.effectiveDate < fact.expirationDate! &&
          t.data.expirationDate > date,
      )
    )
      return exception(
        "Another term with this number overlaps the renewal dates. Check the policy history.",
      );
    if (!p.premiumCents || !fact.premium)
      issues.push("A term premium is missing or zero. Verify both premiums before renewing the policy.");
    if (termDuration(p.effectiveDate, p.expirationDate) !== termDuration(date, fact.expirationDate))
      issues.push("The term length changed. Review the dates and renew the policy individually.");
    if (!issues.length) {
      row.recordable = true;
      // The file supplies a premium but cannot verify copied limits or deductibles.
      if (p.coverages.length)
        issues.push("Check the expiring coverages and deductibles against the renewal declarations before recording this term.");
    }
    return exception("No renewal term is recorded for these dates.");
  }
  const term = next[0].data;
  row.recorded = {
    kind: "renewal",
    status: term.status === "draft" ? "draft" : "issued",
    effectiveDate: term.effectiveDate,
    reference: term.sourceReference,
    delta: null,
    termId: next[0].id,
    number: term.number,
    expirationDate: term.expirationDate,
    premium: term.premiumCents,
  };
  if (term.previousPolicyId !== prior.id)
    issues.push("The term starting that day is not linked to the expiring term.");
  if (!samePolicyNumber(term.number, fact.number))
    issues.push("Policy number differs.");
  if (term.effectiveDate !== date) issues.push("Effective date differs.");
  if (term.expirationDate !== fact.expirationDate)
    issues.push("Expiration date differs.");
  if (term.premiumCents !== fact.premium)
    issues.push(
      "Term premium differs from the recorded term. Check for a later endorsement.",
    );
  if (term.status === "draft")
    issues.push(
      "The renewal term is still a draft. Check it and record issuance on the policy.",
    );
  else if (term.status !== "active" && term.status !== "expired")
    issues.push(`The renewal term is ${term.status}.`);
  if (!issues.length) row.status = "matched";
  return row;
}

// New business is the first term under its number. The file names no insured,
// so a policy is found by its number alone and is never created by the check.
function compareNew(
  fact: ChangeFact,
  known: Policy[],
  names: Names,
): ChangeResult {
  const issues: string[] = [];
  const row: ChangeResult = { fact, status: "exception", issues };
  const exception = (issue: string) => {
    issues.push(issue);
    return row;
  };
  if (!fact.expirationDate || fact.premium === undefined)
    return exception("The new policy has no expiration date or term premium.");
  if (!known.length) {
    row.creatable = true;
    return exception(
      "No policy with this number yet. Add it to the insured's account.",
    );
  }
  if (shared(known, names))
    return exception(
      "Number shared across accounts, lines or carriers. Verify the insured.",
    );
  const starts = known.filter(
    (p) => p.data.effectiveDate === fact.effectiveDate,
  );
  if (starts.length !== 1)
    return exception(
      starts.length
        ? "More than one term starts on this date. Check for a duplicate."
        : "This number is recorded with other dates. Check whether this is a renewal or a rewrite.",
    );
  const policy = starts[0],
    p = policy.data;
  row.policyId = policy.id;
  row.policyVersion = policy.version;
  row.accountId = p.accountId;
  checkNames(row, policy, fact, names);
  const draft = p.status === "draft";
  row.recorded = {
    kind: "new_business",
    status: draft ? "draft" : "issued",
    effectiveDate: p.effectiveDate,
    reference: p.sourceReference,
    delta: null,
    termId: policy.id,
    number: p.number,
    expirationDate: p.expirationDate,
    premium: p.premiumCents,
  };
  if (p.previousPolicyId)
    issues.push("The recorded term renews an earlier term. It is not new business.");
  if (p.expirationDate !== fact.expirationDate)
    issues.push("Expiration date differs.");
  if (p.premiumCents !== fact.premium)
    issues.push(
      draft
        ? "Term premium differs from the draft."
        : "Term premium differs from the recorded term. Check for a later endorsement.",
    );
  if (draft) {
    // A draft that agrees in every checked field can be recorded as issued.
    if (!issues.length) row.recordable = true;
    return exception(
      "The policy is still a draft. Check it and record issuance.",
    );
  }
  if (p.status !== "active" && p.status !== "expired")
    issues.push(`The policy is ${p.status}.`);
  if (!issues.length) row.status = "matched";
  return row;
}
