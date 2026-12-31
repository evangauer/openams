import {
  carrierIndex,
  isContested,
  isRenewalClosed,
  isRenewalItem,
  nextTerms,
  outstandingRequirements,
  sameCarrier,
  takesOver,
  type AmsMember,
  type AmsRenewalMarketing,
  type RenewalOffer,
} from "@openams/contracts";
import { dateLabel, money, type AmsRecord, type Book } from "./model";
import {
  comparePremium,
  increaseThreshold,
  manual,
  replacementEvidence,
  type Comparison,
} from "./premium-comparison";
import { exceptionRows, type ExceptionRow } from "./exception-model";
import { bindingDue, currentBinding } from "./binding-model";
import { quotedMarkets, type Opportunity } from "./opportunity-model";
import { addMonths, termMonths } from "./sale-model";

export type Renewal = AmsRecord<"renewals">;
export type Policy = AmsRecord<"policies">;
export type Line = {
  id: string;
  policy?: Policy;
  deal?: Opportunity;
  draft?: Policy;
  replacement?: Policy;
  issued: Policy[];
  comparison?: Comparison;
  offer?: RenewalOffer;
  comparedPolicy?: Policy;
  downloadIssue?: ExceptionRow;
  /** What OpenAMS noted about this policy by itself. */
  finding?: NonNullable<Renewal["data"]["findings"]>[number];
};
export type Case = {
  record: Renewal;
  account: AmsRecord<"accounts">;
  lines: Line[];
  due: string;
  quotes: number;
  premium: number;
  closed: boolean;
  attention?: Line;
  download?: Line;
  /** What is still to come from the client or a carrier, and is due first. */
  request?: { label: string; due: string };
  outcome?: "renewed" | "lost" | "partial";
  /** How many of its policies a closed one kept. */
  retained: number;
};
/** The terms that follow a policy, a draft included. */
export function followingTerms(book: Book, policy: Policy): Policy[] {
  const policies = (book.policies || []) as Policy[];
  return [
    ...nextTerms(policy, policies).filter((p) => p.data.status !== "cancelled"),
    ...policies.filter(
      ({ archivedAt, data }) =>
        !archivedAt &&
        data.status === "draft" &&
        data.previousPolicyId === policy.id,
    ),
  ];
}
/** True when one of those covers the day the policy ends. Without it, another is still needed. */
export const isFollowed = (policy: Policy, following: readonly Policy[]) =>
  following.some((next) =>
    next.data.status === "draft"
      ? next.data.effectiveDate <= policy.data.expirationDate &&
        policy.data.expirationDate < next.data.expirationDate
      : takesOver(next, policy),
  );
/** Open renewals that rely on a portal conversation held by this account. */
export function portalRenewals(book: Book, accountId: string): Renewal[] {
  return ((book.renewals || []) as Renewal[]).filter(
    (r) =>
      !r.archivedAt &&
      r.data.accountId === accountId &&
      !isRenewalClosed(r.data.stage) &&
      r.data.premiumReview?.intake?.some((i) => i.source.kind === "portal"),
  );
}

/** Why staff cannot open a renewal's linked portal conversation, if they cannot. */
export function portalLinkBlock(
  portalEnabled: boolean | undefined,
  holder?: AmsRecord<"accounts">,
): "account" | "portal" | null {
  if (
    !holder ||
    holder.archivedAt ||
    holder.data.consolidation ||
    holder.data.status === "archived"
  )
    return "account";
  return portalEnabled ? null : "portal";
}

/** Active administrators and managers, named for staff who need one of them. */
export function managerNames(members: AmsMember[]) {
  const names = members
    .filter((m) => m.active && (m.role === "admin" || m.role === "manager"))
    .map((m) => m.name);
  return (
    "An administrator or manager" +
    (names.length
      ? " (" +
        names.slice(0, 3).join(", ") +
        (names.length > 3 ? " and others" : "") +
        ")"
      : "")
  );
}

export const marketingPath = (caseId?: string, policyId?: string) =>
  "renewals/marketing" +
  (caseId ? "/" + caseId : "") +
  (caseId && policyId ? "/" + policyId : "");

export function outcomeLabel(value: string) {
  return value === "partial"
    ? "Partially renewed"
    : value === "renewed"
      ? "Renewed"
      : "Lost";
}

/** A revised quote can keep its price but change its dates or coverage. */
function sourceChanged(
  { quote, document }: RenewalOffer,
  deal: Opportunity | undefined,
  file: AmsRecord | undefined,
) {
  return (
    (!!quote && (deal?.version !== quote.version || !!deal.archivedAt)) ||
    (!!document && (file?.version !== document.version || !!file.archivedAt))
  );
}

/** The current carrier's offer for a policy's next term, and whether it still stands. */
function carrierOffer(book: Book, policy: Policy) {
  for (const { archivedAt, data } of (book.renewals || []) as Renewal[]) {
    if (archivedAt || isRenewalClosed(data.stage)) continue;
    const offer = data.premiumReview?.offers.find(
      (o) => o.policyId === policy.id,
    );
    if (!offer?.premiumCents) continue;
    const { quote, document } = offer;
    const file = document
      ? book.documents?.find((f) => f.id === document.id)
      : undefined;
    let deal: Opportunity | undefined;
    let stands = offer.policyVersion === policy.version;
    if (quote) {
      // One taken from a market's quote counts when that market is the current carrier.
      const placed = data.marketing?.find((m) => m.policyId === policy.id);
      deal = ((book.opportunities || []) as Opportunity[]).find(
        (one) => one.id === placed?.opportunityId,
      );
      const market = deal?.data.markets.find((m) => m.id === quote.marketId);
      const carriers = (book.carriers || []) as AmsRecord<"carriers">[];
      if (
        !market ||
        !sameCarrier(
          carrierIndex(carriers),
          market.carrier,
          policy.data.carrier,
        )
      )
        continue;
      stands &&=
        market.status === "quoted" && market.premiumCents === offer.premiumCents;
    }
    return { offer, stands: stands && !sourceChanged(offer, deal, file) };
  }
}
/** What a policy's next term starts from, and where its premium comes from. */
export function nextTermStart(book: Book, policy: Policy) {
  const { number, effectiveDate, expirationDate, premiumCents } = policy.data;
  const { taxCents, feeCents } = policy.data;
  const found = carrierOffer(book, policy);
  const offer = found?.stands ? found.offer : undefined;
  // A term can't begin before the one it follows ends, so an offer that does lends no dates.
  const early = !!offer?.effectiveDate && offer.effectiveDate < expirationDate;
  const dates = offer?.effectiveDate && !early ? offer : undefined;
  const begins = dates?.effectiveDate ?? expirationDate;
  return {
    values: {
      number,
      effectiveDate: begins,
      // The next term is as long as this one, unless the offer says otherwise.
      expirationDate:
        dates?.expirationDate && dates.expirationDate > begins
          ? dates.expirationDate
          : addMonths(begins, termMonths(effectiveDate, expirationDate)),
      premiumCents: offer?.premiumCents ?? premiumCents,
      taxCents,
      feeCents,
    },
    note:
      (offer
        ? `The premium is the renewal offer on file (${offer.reference}).`
        : `The premium is this term’s${found ? `, because the renewal offer on file (${found.offer.reference}) is out of date` : ""}. Change it to what the carrier charges for the next one.`) +
      (early ? " It starts before this term ends, so check the dates." : "") +
      (taxCents || feeCents
        ? " Taxes and fees are this term’s, so check them too."
        : ""),
  };
}

/** The book without a renewal's expiring policies, which can't replace themselves. */
export const withoutExpiring = (book: Book, { data }: Renewal): Book => ({
  ...book,
  policies: book.policies?.filter((p) => !data.policyIds.includes(p.id)),
});
/** The next terms on file of each policy on a renewal, and why a person has to decide about it. */
function outcomes({ policies = [] }: Book, { data }: Renewal) {
  const onFile = policies as Policy[];
  return data.policyIds.flatMap((id) => {
    const policy = onFile.find((one) => one.id === id);
    if (!policy) return [];
    const { number, expirationDate, cancellationDate } = policy.data;
    const all = nextTerms(policy, onFile);
    const next = all.filter((p) => p.data.status === "active");
    const unless = "Choose it only if you count the policy as renewed.";
    return {
      next: next.map((p) => p.id),
      note: isContested(policy, onFile)
        ? `The next term of ${number} could follow more than one policy. Check whether one was entered twice before you close this as renewed.`
        : all.length > 1
          ? `${number} has ${all.length} next terms on file. Choose what renewed it, and void a term that was entered by mistake.`
          : next.some((p) => !takesOver(p, policy))
            ? `The next term of ${number} was not in force on ${dateLabel(expirationDate)}, the day the policy ended. ${unless}`
            : next.length && cancellationDate && cancellationDate < expirationDate
              ? `${number} was cancelled on ${dateLabel(cancellationDate)}, before its next term began. ${unless}`
              : "",
    };
  });
}
/** How a renewal ended, if the issued next terms on file say so without a doubt. */
export function renewalResult(book: Book, renewal: Renewal) {
  const found = outcomes(book, renewal);
  const renewed = found.filter(({ next, note }) => next.length && !note);
  return {
    stage:
      !renewed.length || found.some(({ note }) => note)
        ? ""
        : renewed.length === renewal.data.policyIds.length
          ? "renewed"
          : "partial",
    replacementPolicyIds: renewed.flatMap(({ next }) => next),
  };
}
/** What a person should know before they say how a renewal ended. */
export const closingNotes = (book: Book, renewal: Renewal) =>
  outcomes(book, renewal).flatMap(({ note }) => note || []);
/** The policies a person decides about, as they have them on screen. */
export const policiesSeen = ({ policies = [] }: Book, ids: readonly string[]) =>
  policies.flatMap(({ id, version }) => ids.includes(id) ? { id, version } : []);

export function sourceWarning(d: Opportunity["data"], policy?: Policy) {
  if (!d.renewal || d.closedAt) return "";
  if (policy?.version !== d.renewal.policyVersion)
    return "The expiring policy has changed. Review the new revision before proceeding.";
  return outstandingRequirements(d.preparation).some((r) => isRenewalItem(r.id))
    ? "Complete the exposure and loss run review before marketing."
    : "";
}

export function premiumChange(quote: number, current: number) {
  const delta = quote - current;
  if (!delta) return "Unchanged";
  const direction = delta < 0 ? "−" : "+";
  const percent =
    current > 0
      ? " (" + direction + ((100 * Math.abs(delta)) / current).toFixed(1) + "%)"
      : "";
  return direction + money(Math.abs(delta)) + percent;
}

/** How many of its policies a closed renewal kept. One with two next terms was kept once. */
function retained(
  { stage, replacementPolicyIds }: Renewal["data"],
  lines: Line[],
  policies: Map<string, Policy>,
) {
  if (stage !== "partial") return stage === "renewed" ? lines.length : 0;
  // One that was voided since is no longer on file.
  const chosen = replacementPolicyIds.flatMap((id) => policies.get(id) ?? []);
  const onFile = [...lines.flatMap(({ policy }) => policy ?? []), ...chosen];
  const kept = lines.filter(
    ({ policy }) =>
      policy && nextTerms(policy, onFile).some((next) => chosen.includes(next)),
  );
  return Math.max(kept.length, 1);
}

export function renewalCases(
  book: Book,
  carrier?: { members: AmsMember[]; day: string },
) {
  // Use the same assignments and stale-clearance rules as Download exceptions.
  // An orphaned assignment has no verified route back to a renewal.
  const downloads = new Map(
    (carrier && book.downloadreviews?.length
      ? exceptionRows(book, carrier.members, carrier.day)
      : []
    )
      .filter((row) => row.category === "renewal" && row.open && !row.closed)
      .map((row) => [row.key, row]),
  );
  const threshold = increaseThreshold(book);
  const files = new Map((book.documents || []).map((f) => [f.id, f]));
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
  const policies = new Map<string, Policy>();
  const issued = new Map<string, Policy[]>();
  for (const p of (book.policies || []) as Policy[]) {
    if (p.archivedAt) continue;
    policies.set(p.id, p);
    const id = p.data.previousPolicyId;
    if (id && p.data.status === "active") {
      const rows = issued.get(id) || [];
      rows.push(p);
      issued.set(id, rows);
    }
  }
  const deals = new Map(
    ((book.opportunities || []) as Opportunity[])
      .filter((d) => !d.archivedAt)
      .map((d) => [d.id, d]),
  );
  const results: Case[] = [];
  for (const record of (book.renewals || []) as Renewal[]) {
    const d = record.data;
    const account = accounts.get(root(d.accountId));
    if (!account || account.archivedAt || record.archivedAt) continue;
    const closed = isRenewalClosed(d.stage);
    const dates = [d.followUpDate || d.expirationDate];
    const offers = new Map(d.premiumReview?.offers.map((o) => [o.policyId, o]));
    const intakePolicies = new Set(
      d.premiumReview?.intake?.map((i) => i.policyId),
    );
    const placements = new Map(d.marketing?.map((m) => [m.policyId, m]));
    let quotes = 0,
      premium = 0;
    let request: Case["request"];
    const policyFor = (id?: string | null) => {
      const p = id ? policies.get(id) : undefined;
      return p && root(p.data.accountId) === account.id ? p : undefined;
    };
    const lines = d.policyIds.map((id): Line => {
      const policy = policyFor(id);
      premium += policy?.data.premiumCents || 0;
      const ref = placements.get(id);
      const candidate = ref && deals.get(ref.opportunityId);
      const deal =
        candidate?.data.renewal?.caseId === record.id &&
        candidate.data.renewal.policyId === id &&
        root(candidate.data.accountId) === account.id
          ? candidate
          : undefined;
      let downloadIssue: ExceptionRow | undefined;
      if (deal && !deal.data.closedAt) {
        const link = deal.data.binding?.download;
        const issue = link && downloads.get(link.reviewId + "/0");
        if (issue?.download?.opportunityId === deal.id) {
          downloadIssue = issue;
          if (issue.due) dates.push(issue.due);
        }
        quotes += quotedMarkets(deal.data.markets).length;
        const binding = currentBinding(deal.data);
        for (const { label, dueDate, marketId } of outstandingRequirements(
          deal.data.preparation,
          binding?.marketId,
        )) {
          if (!dueDate) continue;
          if (marketId) {
            const market = deal.data.markets.find((m) => m.id === marketId);
            if (
              !market ||
              market.status === "declined" ||
              market.status === "withdrawn"
            )
              continue;
          }
          dates.push(dueDate);
          if (!request || dueDate < request.due)
            request = { label, due: dueDate };
        }
        for (const m of deal.data.markets)
          if (m.tracking?.followUpOn && m.status === "submitted")
            dates.push(m.tracking.followUpOn);
        const due = binding && bindingDue(binding);
        if (due) dates.push(due);
      }
      const candidates = (issued.get(id) || []).filter(
        (p) => root(p.data.accountId) === account.id,
      );
      const offer = offers.get(id);
      const comparedPolicy =
        !offer && candidates.length === 1 ? candidates[0] : undefined;
      let comparison: Comparison | undefined;
      if (offer) {
        const file = offer.document ? files.get(offer.document.id) : undefined;
        comparison = comparePremium(
          policy,
          offer,
          threshold,
          sourceChanged(offer, deal, file),
        );
      } else if (!policy?.data.premiumCents) {
        comparison = manual("The expiring premium is missing or zero.");
      } else if (
        intakePolicies.has(id) &&
        d.premiumReview?.status !== "reviewed"
      ) {
        comparison = manual(
          "Check the linked evidence and record the renewal terms.",
        );
      } else if (comparedPolicy) {
        comparison = comparePremium(
          policy,
          replacementEvidence(policy, comparedPolicy),
          threshold,
        );
      } else if (candidates.length > 1) {
        comparison = manual("Confirm which replacement to compare.");
      } else if (deal?.data.markets.some((m) => m.status === "quoted")) {
        comparison = manual("Confirm the quoted dates and coverage.");
      }
      return {
        id,
        policy,
        finding: d.findings?.find((f) => f.policyId === id),
        offer,
        comparison,
        comparedPolicy,
        downloadIssue,
        deal,
        draft: policyFor(ref?.draftId),
        issued: candidates,
        replacement: policyFor(
          deal?.data.policyId ||
            candidates.find((p) => d.replacementPolicyIds.includes(p.id))?.id,
        ),
      };
    });
    const complete =
      lines.length > 0 &&
      lines.every(
        (l) =>
          l.deal?.data.stage === "lost" ||
          (l.deal?.data.stage === "won" &&
            l.replacement?.data.status === "active" &&
            l.replacement.data.previousPolicyId === l.id),
      );
    const won = lines.filter((l) => l.deal?.data.stage === "won").length;
    results.push({
      record,
      retained: retained(d, lines, policies),
      download: closed
        ? undefined
        : lines
            .filter((line) => line.downloadIssue)
            .sort((a, b) =>
              (a.downloadIssue?.due || "").localeCompare(
                b.downloadIssue?.due || "",
              ),
            )[0],
      attention: closed
        ? undefined
        : lines.find(
            (l) =>
              l.comparison?.stale ||
              ((!l.offer || d.premiumReview?.status !== "reviewed") &&
                (l.comparison?.flagged || l.comparison?.reason)),
          ),
      account,
      closed,
      due: dates.sort()[0],
      premium,
      quotes,
      lines,
      request: closed ? undefined : request,
      outcome: complete
        ? won === 0
          ? "lost"
          : won === lines.length
            ? "renewed"
            : "partial"
        : undefined,
    });
  }
  return results.sort(
    (a, b) =>
      Number(a.closed) - Number(b.closed) ||
      a.due.localeCompare(b.due) ||
      a.account.data.name.localeCompare(b.account.data.name),
  );
}

export function lossRunRequest(account: Case["account"], p: Policy) {
  const d = p.data;
  return `Please provide currently valued loss runs for ${account.data.legalName || account.data.name}, ${d.line} policy ${d.number}, for the term ${dateLabel(d.effectiveDate)} to ${dateLabel(d.expirationDate)}. Please include the valuation date and let us know if you need additional authorization. Use the agreed secure delivery method.`;
}

export function marketingData(
  mode: AmsRenewalMarketing["type"],
  form: FormData,
  c: Case,
  l: Line,
) {
  const value = (key: string) => String(form.get(key) || "").trim();
  const reviewed = form.has("reviewed");
  if (mode === "finish")
    return {
      type: mode,
      reviewed,
      terms: c.lines.map((row) => ({
        policyId: row.id,
        policyVersion: row.policy?.version,
        opportunityVersion: row.deal?.version,
        replacementVersion: row.replacement?.version ?? null,
      })),
    };
  const common = { policyId: l.id, policyVersion: l.policy?.version };
  if (mode === "start")
    return {
      type: mode,
      ...common,
      producerId: value("producerId"),
      dueDate: value("dueDate"),
      markets: [
        ...(form.has("incumbent") ? [l.policy?.data.carrier] : []),
        ...value("markets")
          .split(/\r?\n/)
          .map((m) => m.trim())
          .filter(Boolean),
      ],
    };
  const evidence = { ...common, opportunityVersion: l.deal?.version, reviewed };
  if (mode === "draft")
    return {
      type: mode,
      ...evidence,
      number: value("number"),
      billing: value("billing"),
    };
  const item = (name: string) => ({
    status: value(name),
    note: value(name + "Note"),
    dueDate: value(name + "Due") || null,
  });
  return {
    type: mode,
    ...evidence,
    exposures: item("exposures"),
    losses: item("losses"),
    lossDocumentId: value("lossDocumentId") || null,
  };
}
