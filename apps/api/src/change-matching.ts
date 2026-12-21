import {
  amsPolicyStatusAt,
  type AmsRecord,
  type ChangeFact,
  type ChangeEvent,
  type ChangeResult,
} from "@openams/contracts";
import { AmsError, type AmsRepository } from "./repository.js";

type Policy = AmsRecord<"policies">;
type Scheduled = AmsRecord<"policychanges">;
const norm = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
export const eventKey = (fact: ChangeFact) =>
  JSON.stringify([fact.number, fact.kind, norm(fact.reference)]);

// Keep the search bounded, but never select a term from an incomplete book.
async function collect<K extends "policies" | "policychanges">(
  repository: AmsRepository,
  tenant: string,
  kind: K,
  keep: (r: AmsRecord<K>) => boolean,
) {
  const selected: AmsRecord<K>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await repository.list(tenant, kind, {
      limit: 100,
      cursor,
      includeArchived: "false",
    });
    for (const item of result.items)
      if (!item.archivedAt && keep(item)) selected.push(item);
    if (!result.nextCursor) return selected;
    cursor = result.nextCursor;
  }
  throw new AmsError(
    409,
    "incomplete_book",
    "The policy or schedule search is incomplete. No changes were reconciled.",
  );
}

export async function matchChanges(
  repository: AmsRepository,
  tenant: string,
  facts: ChangeFact[],
) {
  const endorsements = facts.some((f) => f.kind === "endorsement");
  const renewals = facts.some((f) => f.kind === "renewal");
  const numbers = new Set(
    facts.flatMap((f) => (f.priorNumber ? [f.number, f.priorNumber] : f.number)),
  );
  // Capture the audit boundary before reading other collections. Check it
  // again under the write lock so even a newly added competing term counts.
  let page = await repository.history(
    tenant,
    undefined,
    undefined,
    endorsements ? 100 : 1,
  );
  const sequence = page.items[0]?.sequence ?? 0;
  // A renewed term may carry a new number, so keep every linked successor too.
  const terms = await collect(
    repository,
    tenant,
    "policies",
    (p) =>
      numbers.has(p.data.number) || (renewals && !!p.data.previousPolicyId),
  );
  const ids = new Set(
    terms.filter((p) => numbers.has(p.data.number)).map((p) => p.id),
  );
  const schedules =
    endorsements && ids.size
      ? await collect(repository, tenant, "policychanges", (p) =>
          ids.has(p.data.policyId),
        )
      : [];
  const events = new Map<string, ChangeEvent[]>();
  const firstSeen = new Set<string>();
  const applied = new Map<string, number>();
  if (endorsements && ids.size) {
    for (let i = 0; i < 10; i++) {
      for (const row of page.items) {
        const term = row.records.find(
          (r) => r.kind === "policies" && ids.has(r.id),
        );
        if (!term) continue;
        if (term.revision === 1) firstSeen.add(term.id);
        if (row.action === "policyChange.apply") {
          const schedule = row.records.find((r) => r.kind === "policychanges");
          if (schedule) applied.set(schedule.id, term.revision);
        }
        // Scheduling creates a policychanges record only. Count an immediate
        // endorsement only when that command wrote the policy itself.
        if (row.action !== "policy.endorse") continue;
        const { sourceReference, effectiveDate, premiumDeltaCents } =
          row.details;
        if (
          typeof sourceReference !== "string" ||
          typeof effectiveDate !== "string" ||
          typeof premiumDeltaCents !== "number"
        )
          continue;
        const list = events.get(term.id) ?? [];
        list.push({
          kind: "endorsement",
          status: "applied",
          effectiveDate,
          reference: sourceReference,
          delta: premiumDeltaCents,
          revision: term.revision,
        });
        events.set(term.id, list);
      }
      if (!page.nextCursor || firstSeen.size === ids.size || i === 9) break;
      page = await repository.history(
        tenant,
        undefined,
        Number(page.nextCursor),
        100,
      );
    }
  }
  const keys = new Set<string>(),
    duplicates = new Set<string>();
  for (const fact of facts) {
    const key = eventKey(fact);
    if (keys.has(key)) duplicates.add(key);
    keys.add(key);
  }
  const results = facts.map((fact) => {
    const candidates = terms.filter((p) => p.data.number === fact.number);
    const result =
      fact.kind === "renewal"
        ? compareRenewal(fact, terms)
        : fact.kind === "new_business"
          ? compareNew(fact, candidates)
          : compare(
            fact,
            candidates,
            schedules,
            events,
            applied,
            !!page.nextCursor,
            firstSeen,
          );
    if (duplicates.has(eventKey(fact))) {
      result.status = "duplicate";
      result.issues.unshift(
        "Repeated reference in this file. Check each occurrence.",
      );
    }
    return result;
  });
  return { sequence, results };
}

function compare(
  fact: ChangeFact,
  terms: Policy[],
  schedules: Scheduled[],
  events: Map<string, ChangeEvent[]>,
  applied: Map<string, number>,
  truncated: boolean,
  firstSeen: Set<string>,
): ChangeResult {
  const issues: string[] = [];
  const row: ChangeResult = { fact, status: "exception", issues };
  const exception = (issue: string) => {
    issues.push(issue);
    return row;
  };
  if (!terms.length) return exception("No policy with this exact number.");
  const identities = new Set(
    terms.map(({ data: p }) =>
      JSON.stringify([
        p.accountId,
        norm(p.line),
        norm(p.carrier),
        p.carrierId,
        p.carrierNaic,
      ]),
    ),
  );
  if (identities.size !== 1)
    return exception(
      "Number shared across accounts, lines or carriers. Verify the insured.",
    );
  const date = fact.effectiveDate;
  const possible = terms.filter(
    ({ data: p }) =>
      p.effectiveDate <= date &&
      (date < p.expirationDate ||
        (fact.kind === "cancellation" && date === p.expirationDate)),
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
  if (norm(p.carrier) !== norm(fact.carrier)) {
    row.policyCarrier = p.carrier;
    issues.push("Carrier differs from the policy.");
  }
  if (norm(p.line) !== norm(fact.line)) {
    row.policyLine = p.line;
    issues.push("Line differs from the policy.");
  }
  const same = !issues.length;
  let candidates: ChangeEvent[] = [];
  if (fact.kind === "cancellation") {
    if (p.status === "cancelled" && p.cancellationDate)
      candidates.push({
        kind: fact.kind,
        status: "cancelled",
        reference: p.sourceReference,
        effectiveDate: p.cancellationDate,
        delta: null,
      });
    for (const r of p.reinstatements)
      candidates.push({
        kind: fact.kind,
        status: "reinstated",
        reference: r.cancellationReference,
        effectiveDate: r.cancellationDate,
        delta: null,
        reinstatedOn: r.effectiveDate,
      });
    if (fact.delta !== null && fact.delta !== 0)
      issues.push(
        "Check the cancellation premium separately. The cancellation record has no premium adjustment.",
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
    if (truncated && !firstSeen.has(policy.id))
      issues.push(
        "Endorsement history is incomplete. Check the original policy history.",
      );
    candidates = [...(events.get(policy.id) ?? [])];
    for (const { id, data } of schedules) {
      if (data.policyId !== policy.id) continue;
      candidates.push({
        kind: fact.kind,
        status: data.status,
        reference: data.change.sourceReference,
        effectiveDate: data.change.effectiveDate,
        delta: data.change.premiumDeltaCents,
        scheduleId: id,
        revision: applied.get(id),
      });
    }
  }
  const references = candidates.filter(
    (c) => norm(c.reference) === norm(fact.reference),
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

const identity = ({ data: p }: Policy) =>
  JSON.stringify([
    p.accountId,
    norm(p.line),
    norm(p.carrier),
    p.carrierId,
    p.carrierNaic,
  ]);

// A renewal is recorded as the term that follows the expiring one. The file
// supplies the new term's dates and premium; the expiring term supplies the
// insured. A number or date alone never chooses between insureds.
function compareRenewal(fact: ChangeFact, terms: Policy[]): ChangeResult {
  const issues: string[] = [];
  const row: ChangeResult = { fact, status: "exception", issues };
  const exception = (issue: string) => {
    issues.push(issue);
    return row;
  };
  const date = fact.effectiveDate;
  if (!fact.expirationDate || fact.premium === undefined)
    return exception("The renewal has no expiration date or term premium.");
  const family = terms.filter(
    (p) => p.data.number === (fact.priorNumber ?? fact.number),
  );
  if (!family.length)
    return exception(
      fact.priorNumber
        ? "No policy with the prior number."
        : "No policy with this exact number.",
    );
  if (new Set(family.map(identity)).size !== 1)
    return exception(
      "Number shared across accounts, lines or carriers. Verify the insured.",
    );
  const priors = family.filter(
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
  if (norm(p.carrier) !== norm(fact.carrier)) {
    row.policyCarrier = p.carrier;
    issues.push("Carrier differs from the policy.");
  }
  if (norm(p.line) !== norm(fact.line)) {
    row.policyLine = p.line;
    issues.push("Line differs from the policy.");
  }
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
        (t.data.number === fact.number &&
          t.data.effectiveDate === date &&
          identity(t) === identity(prior))),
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
          t.data.number === fact.number &&
          t.data.effectiveDate < fact.expirationDate! &&
          t.data.expirationDate > date,
      )
    )
      return exception(
        "Another term with this number overlaps the renewal dates. Check the policy history.",
      );
    if (!issues.length) row.recordable = true;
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
  if (term.number !== fact.number) issues.push("Policy number differs.");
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
function compareNew(fact: ChangeFact, family: Policy[]): ChangeResult {
  const issues: string[] = [];
  const row: ChangeResult = { fact, status: "exception", issues };
  const exception = (issue: string) => {
    issues.push(issue);
    return row;
  };
  if (!fact.expirationDate || fact.premium === undefined)
    return exception("The new policy has no expiration date or term premium.");
  if (!family.length) {
    row.creatable = true;
    return exception(
      "No policy with this number yet. Add it to the insured's account.",
    );
  }
  if (new Set(family.map(identity)).size !== 1)
    return exception(
      "Number shared across accounts, lines or carriers. Verify the insured.",
    );
  const starts = family.filter(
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
  if (norm(p.carrier) !== norm(fact.carrier)) {
    row.policyCarrier = p.carrier;
    issues.push("Carrier differs from the policy.");
  }
  if (norm(p.line) !== norm(fact.line)) {
    row.policyLine = p.line;
    issues.push("Line differs from the policy.");
  }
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
