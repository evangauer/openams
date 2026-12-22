import {
  AMS_LOSS_REASONS,
  amsCalendarDate,
  type AmsLossReason,
  type AmsRecord,
} from "./index.js";
import { carrierIndex, carrierKey, findCarrier, type CarrierType } from "./carriers.js";

/**
 * New-business results for a date range, worked out from saved opportunities.
 * The workspace and the assistant tools share this so their numbers agree.
 * Renewal placements are reported with renewals and are left out here.
 */
type Opportunity = AmsRecord<"opportunities">;
type Policy = AmsRecord<"policies">;

export const PIPELINE_PERIODS = {
  last_12_months: "Last 12 months",
  this_month: "This month",
  last_month: "Last month",
  this_quarter: "This quarter",
  last_quarter: "Last quarter",
  this_year: "This year",
  last_year: "Last year",
} as const;
export type PipelinePeriod = keyof typeof PIPELINE_PERIODS;

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();
const months = (year: number, first: number, count: number) => {
  // Months are 1 to 12. Carry whole years either way.
  const start = year * 12 + (first - 1);
  const end = start + count - 1;
  const [fy, fm] = [Math.floor(start / 12), (start % 12) + 1];
  const [ty, tm] = [Math.floor(end / 12), (end % 12) + 1];
  return {
    from: `${fy}-${pad(fm)}-01`,
    to: `${ty}-${pad(tm)}-${pad(lastDay(ty, tm))}`,
  };
};

/** Whole calendar periods around a date in the agency's time zone. Both ends count. */
export function pipelinePeriod(period: PipelinePeriod, today: string) {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const quarter = month - ((month - 1) % 3);
  // Eleven whole months and the current one.
  if (period === "last_12_months") return months(year, month - 11, 12);
  if (period === "this_month") return months(year, month, 1);
  if (period === "last_month") return months(year, month - 1, 1);
  if (period === "this_quarter") return months(year, quarter, 3);
  if (period === "last_quarter") return months(year, quarter - 3, 3);
  if (period === "this_year") return months(year, 1, 12);
  return months(year - 1, 1, 12);
}

/** Wins as a share of closed opportunities, or null when nothing closed. */
export const hitRatio = (won: number, lost: number) =>
  won + lost ? won / (won + lost) : null;

export interface PipelineGroup {
  key: string;
  label: string;
  won: number;
  lost: number;
  wonPremiumCents: number;
}
export interface PipelineCarrier {
  key: string;
  label: string;
  /** The directory entry the name belongs to, when there is one. */
  carrierId: string | null;
  type: CarrierType | null;
  approached: number;
  quoted: number;
  declined: number;
  bound: number;
}
export interface PipelineOutcome {
  id: string;
  accountId: string;
  title: string;
  line: string;
  producerId: string;
  source: string;
  stage: "won" | "lost";
  closedOn: string;
  lossReason: AmsLossReason | null;
  reason: string;
  /** The issued term's carrier for a win. */
  carrier: string;
  /** The issued term's premium for a win, the lowest current quote for a loss. */
  premiumCents: number | null;
  quoted: boolean;
}
export interface PipelineExpiring {
  id: string;
  accountId: string;
  title: string;
  line: string;
  producerId: string;
  currentCarrier: string;
  currentPremiumCents: number | null;
  expires: string;
  month: string;
  /**
   * confirmed: the next expiration recorded with the loss.
   * recorded: the expiration on the opportunity, still ahead.
   * estimated: a past expiration moved forward by whole years.
   */
  basis: "confirmed" | "recorded" | "estimated";
  closedOn: string;
  lossReason: AmsLossReason | null;
  doNotContact: boolean;
}
export interface PipelineInput {
  opportunities: Opportunity[];
  /** Issued terms, for the premium and carrier of each win. */
  policies: Policy[];
  /** The carrier and market directory. Its entries gather their other names into one row. */
  carriers?: AmsRecord<"carriers">[];
  timeZone: string;
  today: string;
  from: string;
  to: string;
  producerId?: string;
}

const fold = (text: string) => text.trim().toLocaleLowerCase();
const day = (at: string, timeZone: string) =>
  amsCalendarDate(new Date(at), timeZone);

function comingExpiration(d: Opportunity["data"], today: string) {
  const confirmed = d.followUp?.mode === "expiration" && d.followUp.nextExpiration;
  if (confirmed && confirmed >= today)
    return { expires: confirmed, basis: "confirmed" as const };
  const known = confirmed || d.expirationDate;
  if (!known) return null;
  if (known >= today) return { expires: known, basis: "recorded" as const };
  // Assume an annual term. The list says when a date is worked out this way.
  const month = Number(known.slice(5, 7));
  const date = Number(known.slice(8, 10));
  for (let year = Number(today.slice(0, 4)); ; year++) {
    const next = `${year}-${pad(month)}-${pad(Math.min(date, lastDay(year, month)))}`;
    if (next >= today) return { expires: next, basis: "estimated" as const };
  }
}

export function pipelineReport(input: PipelineInput) {
  const { timeZone, today, from, to, producerId } = input;
  const policies = new Map(input.policies.map((p) => [p.id, p]));
  const business = input.opportunities.filter(
    (r) =>
      !r.archivedAt &&
      !r.data.renewal &&
      (!producerId || r.data.producerId === producerId),
  );
  const within = (date: string) => date >= from && date <= to;

  // What came in during the period, and where it stands now.
  const received = { total: 0, open: 0, won: 0, lost: 0 };
  for (const r of business) {
    if (!within(day(r.createdAt, timeZone))) continue;
    received.total++;
    received[
      r.data.stage === "won" ? "won" : r.data.stage === "lost" ? "lost" : "open"
    ]++;
  }

  const outcomes: PipelineOutcome[] = [];
  const carriers = new Map<string, PipelineCarrier>();
  const directory = carrierIndex(input.carriers);
  const carrier = (name: string) => {
    const entry = findCarrier(directory, name);
    const key = entry ? `carrier:${entry.id}` : carrierKey(name);
    let row = carriers.get(key);
    if (!row) {
      row = {
        key,
        label: entry?.data.name ?? name.trim(),
        carrierId: entry?.id ?? null,
        type: entry?.data.type ?? null,
        approached: 0,
        quoted: 0,
        declined: 0,
        bound: 0,
      };
      carriers.set(key, row);
    }
    return row;
  };
  let wonWithoutPremium = 0;
  for (const r of business) {
    const d = r.data;
    if ((d.stage !== "won" && d.stage !== "lost") || !d.closedAt) continue;
    const closedOn = day(d.closedAt, timeZone);
    if (!within(closedOn)) continue;
    const quotes = d.markets.flatMap((m) =>
      m.status === "quoted" && m.premiumCents !== null ? [m.premiumCents] : [],
    );
    const policy = d.stage === "won" ? policies.get(d.policyId ?? "") : undefined;
    if (d.stage === "won" && !policy) wonWithoutPremium++;
    for (const m of d.markets) {
      if (m.status === "planned") continue;
      const row = carrier(m.carrier);
      row.approached++;
      if (m.status === "quoted") row.quoted++;
      if (m.status === "declined") row.declined++;
    }
    if (policy) carrier(policy.data.carrier).bound++;
    outcomes.push({
      id: r.id,
      accountId: d.accountId,
      title: d.title,
      line: d.line,
      producerId: d.producerId,
      source: d.source ?? "",
      stage: d.stage,
      closedOn,
      lossReason: d.stage === "lost" ? (d.lossReason ?? null) : null,
      reason: d.outcomeReason,
      carrier: policy?.data.carrier ?? "",
      premiumCents: policy
        ? policy.data.premiumCents
        : d.stage === "lost" && quotes.length
          ? Math.min(...quotes)
          : null,
      quoted: quotes.length > 0,
    });
  }
  outcomes.sort(
    (a, b) => b.closedOn.localeCompare(a.closedOn) || a.title.localeCompare(b.title),
  );

  const group = (
    rows: PipelineOutcome[],
    of: (row: PipelineOutcome) => { key: string; label: string },
  ) => {
    const groups = new Map<string, PipelineGroup>();
    for (const row of rows) {
      const { key, label } = of(row);
      const g = groups.get(key) ?? { key, label, won: 0, lost: 0, wonPremiumCents: 0 };
      g[row.stage]++;
      if (row.stage === "won") g.wonPremiumCents += row.premiumCents ?? 0;
      groups.set(key, g);
    }
    return [...groups.values()].sort(
      (a, b) =>
        b.won + b.lost - (a.won + a.lost) || a.label.localeCompare(b.label),
    );
  };
  const text = (value: string, missing: string) =>
    value.trim()
      ? { key: fold(value), label: value.trim() }
      : { key: "", label: missing };
  const won = outcomes.filter((o) => o.stage === "won");
  const lost = outcomes.filter((o) => o.stage === "lost");

  // Lost business coming up again, whenever it was lost.
  const retried = new Set(
    input.opportunities.flatMap((r) =>
      !r.archivedAt && r.data.previousOpportunityId
        ? [r.data.previousOpportunityId]
        : [],
    ),
  );
  const horizon = months(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 12);
  const expiring: PipelineExpiring[] = [];
  let undated = 0;
  let later = 0;
  for (const r of business) {
    const d = r.data;
    // A later attempt carries the account forward in place of this loss.
    if (d.stage !== "lost" || !d.closedAt || retried.has(r.id)) continue;
    const coming = comingExpiration(d, today);
    if (!coming) {
      undated++;
      continue;
    }
    if (coming.expires > horizon.to) {
      later++;
      continue;
    }
    expiring.push({
      id: r.id,
      accountId: d.accountId,
      title: d.title,
      line: d.line,
      producerId: d.producerId,
      currentCarrier: d.currentCarrier ?? "",
      currentPremiumCents: d.currentPremiumCents ?? null,
      ...coming,
      month: coming.expires.slice(0, 7),
      closedOn: day(d.closedAt, timeZone),
      lossReason: d.lossReason ?? null,
      doNotContact: d.followUp?.mode === "do_not_contact",
    });
  }
  expiring.sort(
    (a, b) => a.expires.localeCompare(b.expires) || a.title.localeCompare(b.title),
  );

  return {
    from,
    to,
    received,
    won: won.length,
    lost: lost.length,
    hitRatio: hitRatio(won.length, lost.length),
    /** Closed opportunities that had at least one quote when they closed. */
    quoted: {
      won: won.filter((o) => o.quoted).length,
      lost: lost.filter((o) => o.quoted).length,
    },
    wonPremiumCents: won.reduce((sum, o) => sum + (o.premiumCents ?? 0), 0),
    /** Wins whose issued term could not be read, so their premium is not counted. */
    wonWithoutPremium,
    byProducer: group(outcomes, (o) => ({ key: o.producerId, label: o.producerId })),
    bySource: group(outcomes, (o) => text(o.source, "No source recorded")),
    byLine: group(outcomes, (o) => text(o.line, "No line recorded")),
    byLossReason: group(lost, (o) =>
      o.lossReason
        ? { key: o.lossReason, label: AMS_LOSS_REASONS[o.lossReason] }
        : { key: "", label: "No reason chosen" },
    ),
    byCarrier: [...carriers.values()].sort(
      (a, b) =>
        b.bound - a.bound ||
        b.quoted - a.quoted ||
        b.approached - a.approached ||
        a.label.localeCompare(b.label),
    ),
    outcomes,
    expiring: {
      from: horizon.from,
      to: horizon.to,
      rows: expiring,
      /** Lost opportunities with no expiration to go by. */
      undated,
      /** Lost opportunities whose next expiration is past the twelve months shown. */
      later,
    },
  };
}
export type PipelineReport = ReturnType<typeof pipelineReport>;
