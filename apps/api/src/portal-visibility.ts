/**
 * What a client sees beyond single shared files: which of their policies, a coming end
 * of one, and the certificates they were given. The agency decides each per record.
 */
import {
  amsPolicyStatusAt,
  DEFAULT_RENEWAL_LEAD_DAYS,
  renewalOpensOn,
  type AmsData,
  type AmsRecord,
  type PortalIssuedCertificate,
  type PortalPolicyNotice,
  type PortalPolicyVisibility,
} from "@openams/contracts";
import type { PortalDependencies } from "./portal-routes.js";

/* Recorded beside shared documents. A policy is visible unless it was hidden. */
export const hiddenShare = (policyId: string) => `hidden_${policyId}`;
/** Shown by choice, although the term it renews is hidden. */
export const shownShare = (policyId: string) => `shown_${policyId}`;
/** One notice, so a later cancellation of the same policy is a new decision. */
export const noticeShare = (policyId: string, end: PortalPolicyNotice) =>
  `notice_${policyId}_${end.kind}_${end.date}`;

type Policy = AmsRecord<"policies">;
/** A cancellation or non-renewal on the agency's record that has not happened yet. */
export function upcomingEnd(
  policy: AmsData<"policies">,
  date: string,
): PortalPolicyNotice | undefined {
  if (!["active", "scheduled"].includes(amsPolicyStatusAt(policy, date)))
    return undefined;
  if (policy.cancellationDate)
    return { kind: "cancellation", date: policy.cancellationDate };
  return policy.nonrenewal
    ? { kind: "nonrenewal", date: policy.expirationDate }
    : undefined;
}
/**
 * The policies the agency keeps from the client. Until someone decides about a renewal,
 * it stays as the term before it was left: what was hidden doesn't come back by itself.
 */
export async function hiddenPolicies(
  { repository, store }: Pick<PortalDependencies, "repository" | "store">,
  tenant: string,
  policies: Policy[],
  /** What is recorded for their account, if it was read along with them. */
  shared?: Set<string>,
) {
  const listed = new Map(policies.map((policy) => [policy.id, policy]));
  const recorded = async (term: Policy, share: string) =>
    shared && listed.has(term.id)
      ? shared.has(share)
      : store.shared(tenant, share);
  const kept = async (policy: Policy) => {
    const terms = new Set<string>();
    let term: Policy | null = policy;
    while (term && !terms.has(term.id)) {
      terms.add(term.id);
      if (await recorded(term, hiddenShare(term.id))) return true;
      if (await recorded(term, shownShare(term.id))) return false;
      const before: string | null = term.data.previousPolicyId;
      term = before
        ? (listed.get(before) ??
          (await repository.get(tenant, "policies", before)))
        : null;
    }
    return false;
  };
  const hidden = await Promise.all(policies.map(kept));
  return new Set(policies.filter((_, index) => hidden[index]).map((p) => p.id));
}
export const clientSeesPolicy = (policy: Policy, hidden: Set<string>) =>
  policy.data.status !== "draft" && !hidden.has(policy.id);
/** The coming end of a policy, when the agency chose to show this one. */
export function clientNotice(policy: Policy, shared: Set<string>, date: string) {
  const end = upcomingEnd(policy.data, date);
  return end && shared.has(noticeShare(policy.id, end)) ? end : undefined;
}

/** Use the same 90-day horizon as the account page. Only a linked, visible
 * next term can displace a question. Don't infer a renewal from a number
 * or let a private notice or a hidden term change what a client sees. */
export function renewalPrompts(visible: Policy[], today: string) {
  const due = new Map<string, Policy>();
  for (const policy of visible) {
    const d = policy.data;
    if (amsPolicyStatusAt(d, today) !== "active") continue;
    const opens = renewalOpensOn(d.expirationDate, DEFAULT_RENEWAL_LEAD_DAYS);
    if (opens && opens <= today) due.set(policy.id, policy);
  }
  for (const { data: next } of visible) {
    if (!next.previousPolicyId) continue;
    const prior = due.get(next.previousPolicyId);
    if (
      prior &&
      prior.data.accountId === next.accountId &&
      prior.data.expirationDate === next.effectiveDate &&
      amsPolicyStatusAt(next, today) === "scheduled"
    )
      due.delete(prior.id);
  }
  return due;
}

/** Every policy a client could see, with what the agency decided about it. */
export const policyVisibility = (
  policies: Policy[],
  { shared, hidden }: { shared: Set<string>; hidden: Set<string> },
  date: string,
): PortalPolicyVisibility[] =>
  policies
    .filter((policy) => policy.data.status !== "draft")
    .sort((a, b) => b.data.expirationDate.localeCompare(a.data.expirationDate))
    .map((policy) => {
      const end = upcomingEnd(policy.data, date);
      return {
        policyId: policy.id,
        accountId: policy.data.accountId,
        line: policy.data.line,
        number: policy.data.number,
        carrier: policy.data.carrier,
        effectiveDate: policy.data.effectiveDate,
        expirationDate: policy.data.expirationDate,
        status: amsPolicyStatusAt(policy.data, date),
        visible: clientSeesPolicy(policy, hidden),
        ...(end
          ? {
              notice: {
                ...end,
                shown: shared.has(noticeShare(policy.id, end)),
              },
            }
          : {}),
      };
    });

/** What a certificate prints about a policy. Other edits leave it as true as it was. */
const printed = (policy: AmsData<"policies">) =>
  JSON.stringify([
    policy.number,
    policy.line,
    policy.carrier,
    policy.effectiveDate,
    policy.expirationDate,
    policy.coverages.map((row) => [row.name, row.limit, row.deductible]),
  ]);
/**
 * The certificates whose file this client can open, newest first, each with the reason
 * not to send it again when it no longer matches the agency's records.
 */
export function issuedCertificates(
  {
    certificates,
    policies,
    documents,
  }: {
    certificates: AmsRecord<"certificates">[];
    policies: Policy[];
    documents: AmsRecord<"documents">[];
  },
  shared: Set<string>,
  date: string,
): PortalIssuedCertificate[] {
  const files = new Map(
    documents
      .filter((document) => shared.has(document.id))
      .map((document) => [document.id, document.data.name]),
  );
  const outdated = ({ data }: AmsRecord<"certificates">) => {
    if (data.status === "void")
      return "Your agency withdrew this certificate. Do not send it.";
    const current = data.policySnapshots.map(({ id, data: issued }) => ({
      issued,
      policy: policies.find((policy) => policy.id === id),
    }));
    if (
      current.some(
        ({ policy }) =>
          policy && amsPolicyStatusAt(policy.data, date) !== "active",
      )
    )
      return "Coverage shown on it has ended. Get a new one before you send it again.";
    if (
      current.some(
        ({ policy, issued }) =>
          !policy || printed(policy.data) !== printed(issued),
      )
    )
      return "Your policy changed after this was issued. Get a new one before you send it again.";
    // Only what the agency chose to tell the client about.
    return current.some(
      ({ policy }) =>
        policy && clientNotice(policy, shared, date)?.kind === "cancellation",
    )
      ? "A policy on it is set to cancel. Ask your agency before you send it again."
      : "";
  };
  return certificates
    .flatMap((certificate) => {
      const { data } = certificate;
      const name = data.documentId && files.get(data.documentId);
      if (!["issued", "void"].includes(data.status) || !data.issuedAt || !name)
        return [];
      const { line1, line2, city, state, postalCode } = data.holderAddress;
      return [
        {
          id: certificate.id,
          accountId: data.accountId,
          documentId: data.documentId!,
          name,
          holderName: data.holderName,
          holderAddress: { line1, line2, city, state, postalCode },
          coverage: data.policySnapshots
            .map((policy) => policy.data.line)
            .join(", "),
          issuedAt: data.issuedAt,
          coverageEnds: data.policySnapshots
            .map((policy) => policy.data.expirationDate)
            .sort()[0],
          outdated: outdated(certificate),
        },
      ];
    })
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))
    .slice(0, 200);
}
