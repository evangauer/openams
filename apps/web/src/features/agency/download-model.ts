import {
  downloadCurrent,
  relatedTerm,
  type AmsBinding,
  type AmsDownloadFacts,
} from "@openams/contracts";
import type { AmsRecord, Book } from "./model";

export type Term = AmsRecord<"policies">;
export type Review = AmsRecord<"downloadreviews">;
export type Placement = {
  deal: AmsRecord<"opportunities">;
  binding: AmsBinding;
  account: AmsRecord<"accounts">;
  policy?: Term;
  review?: Review;
  state: "pending" | "held" | "stale" | "cleared" | "complete";
};
export const states = {
  pending: "Awaiting review",
  held: "On hold",
  stale: "Recheck required",
  cleared: "Cleared",
  complete: "Reconciled",
};
export function downloadPath(dealId?: string, sha256?: string) {
  return (
    "documents/reconcile" +
    (dealId ? "/" + dealId : sha256 ? "/file" : "") +
    (sha256 ? "/" + sha256 : "")
  );
}
export function downloadIndex(book: Book) {
  const accounts = new Map(
    (
      [
        ...(book.archivedAccounts || []),
        ...(book.accounts || []),
      ] as AmsRecord<"accounts">[]
    ).map((a) => [a.id, a]),
  );
  const root = (id: string) =>
    accounts.get(id)?.data.consolidation?.targetId || id;
  const terms = new Map<string, Term>(),
    numbers = new Map<string, Term[]>();
  const reviews = new Map(
    ((book.downloadreviews || []) as Review[]).map((r) => [r.id, r]),
  );
  for (const p of (book.policies || []) as Term[]) {
    if (p.archivedAt) continue;
    terms.set(p.id, p);
    if (p.data.status !== "draft" && p.data.status !== "active") continue;
    const candidates = numbers.get(p.data.number) || [];
    candidates.push(p);
    numbers.set(p.data.number, candidates);
  }
  const rows: Placement[] = [];
  const linked = new Map<string, string>();
  const byAccount = new Map<string, Placement[]>();
  for (const deal of (book.opportunities ||
    []) as AmsRecord<"opportunities">[]) {
    const d = deal.data,
      b = d.binding;
    const account = accounts.get(root(d.accountId));
    const link = b?.download;
    if (
      deal.archivedAt ||
      !account ||
      account.archivedAt ||
      !b?.confirmation ||
      b.stopped ||
      (d.closedAt && !link)
    )
      continue;
    const policy = link && terms.get(link.policyId);
    const review = link && reviews.get(link.reviewId);
    const state: Placement["state"] = b.reconciliation
      ? "complete"
      : !link
        ? "pending"
        : link.status === "held"
          ? "held"
          : b.applicant !== (account.data.legalName || account.data.name) ||
              !downloadCurrent(link, policy)
            ? "stale"
            : "cleared";
    const placement = { account, deal, binding: b, policy, review, state };
    rows.push(placement);
    if (link) linked.set(link.policyId, deal.id);
    if (state !== "complete") {
      const list = byAccount.get(account.id) || [];
      list.push(placement);
      byAccount.set(account.id, list);
    }
  }
  const priority = { held: 0, stale: 1, pending: 2, cleared: 3, complete: 4 };
  rows.sort(
    (a, b) =>
      priority[a.state] - priority[b.state] ||
      due(a).localeCompare(due(b)) ||
      a.account.data.name.localeCompare(b.account.data.name),
  );
  function options(number: string, selected?: Placement) {
    const choices: { placement: Placement; policy: Term }[] = [];
    for (const policy of numbers.get(number) || []) {
      const p = policy.data;
      const accountId = root(p.accountId);
      for (const placement of byAccount.get(accountId) || []) {
        if (selected && placement.deal.id !== selected.deal.id) continue;
        const { binding, deal } = placement;
        if (linked.has(policy.id) && linked.get(policy.id) !== deal.id)
          continue;
        if (binding.download && binding.download.policyId !== policy.id)
          continue;
        if (!relatedTerm(binding, p)) continue;
        if (
          deal.data.renewal
            ? p.previousPolicyId !== deal.data.renewal.policyId ||
              p.effectiveDate < deal.data.expirationDate!
            : !!p.previousPolicyId
        )
          continue;
        choices.push({ placement, policy });
      }
    }
    return choices;
  }
  return { rows, options };
}
export function due(row: Placement) {
  return (
    row.binding.download?.followUpOn ||
    row.binding.reviewOn ||
    row.binding.effectiveDate
  );
}
export type FactFields = Record<
  keyof Omit<AmsDownloadFacts, "coverage">,
  string
>;
export function initialFields(facts?: AmsDownloadFacts): FactFields {
  const dollars = (value?: number | null) =>
    value == null ? "" : (value / 100).toFixed(2);
  return {
    carrier: facts?.carrier || "",
    line: facts?.line || "",
    effectiveDate: facts?.effectiveDate || "",
    expirationDate: facts?.expirationDate || "",
    premiumCents: dollars(facts?.premiumCents),
    taxCents: dollars(facts?.taxCents),
    feeCents: dollars(facts?.feeCents),
  };
}
export function downloadFacts(
  values: FactFields,
  coverage: AmsDownloadFacts["coverage"],
): AmsDownloadFacts {
  const amount = (s: string) =>
    /^\d{1,10}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : null;
  return {
    carrier: values.carrier.trim(),
    line: values.line.trim(),
    effectiveDate: values.effectiveDate || null,
    expirationDate: values.expirationDate || null,
    premiumCents: amount(values.premiumCents),
    taxCents: amount(values.taxCents),
    feeCents: amount(values.feeCents),
    coverage,
  };
}
