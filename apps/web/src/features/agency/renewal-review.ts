import { money, type AmsRecord, type Book } from "./model";
import { premiumChange, type Case, type Line } from "./renewal-model";

export function flaggedQuotes(line: Line, percent: number) {
  const d = line.deal?.data;
  const base = d?.currentPremiumCents;
  if (
    !d ||
    d.closedAt ||
    !base ||
    !line.policy ||
    d.renewal?.policyVersion !== line.policy.version
  )
    return [];
  return d.markets.flatMap((m) => {
    const quote = m.premiumCents;
    if (
      m.status !== "quoted" ||
      quote == null ||
      quote <= base ||
      (quote - base) * 10000 < base * Math.round(percent * 100)
    )
      return [];
    return [
      {
        id: m.id,
        carrier: m.carrier,
        change: premiumChange(quote, base),
        policyId: line.id,
        line: d.line,
      },
    ];
  });
}
export function caseAlerts(row: Case, percent: number) {
  return row.closed
    ? []
    : row.lines.flatMap((line) => flaggedQuotes(line, percent));
}

// A portable set of quoting instructions. Omit account identifiers and private notes.
export function shoppingInstructions(line: Line) {
  const p = line.policy!.data;
  return [
    "Re-shop " + p.line + " for the term starting " + p.expirationDate + ".",
    "Compare against " +
      p.carrier +
      " at " +
      money(p.premiumCents) +
      " before taxes and fees.",
    "Match the expiring coverage where possible. Highlight differences in limits, deductibles, exclusions and fees alongside the premiums.",
    ...p.coverages.map((c) =>
      [
        c.name,
        c.limit && "limit " + c.limit,
        c.deductible && "deductible " + c.deductible,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    "Return quotes for review only. Do not bind.",
  ].join("\n");
}

const aliases = new Map([
  ["home", "Homeowners"],
  ["homeowners", "Homeowners"],
  ["homeowner", "Homeowners"],
  ["homeowners insurance", "Homeowners"],
  ["auto", "Personal auto"],
  ["personal auto", "Personal auto"],
  ["private passenger auto", "Personal auto"],
  ["renters", "Renters"],
  ["condo", "Condo"],
  ["condominium", "Condo"],
  ["umbrella", "Personal umbrella"],
  ["personal umbrella", "Personal umbrella"],
  ["business owners", "Business owners"],
  ["businessowners", "Business owners"],
  ["bop", "Business owners"],
  ["cyber", "Cyber"],
  ["cyber liability", "Cyber"],
  ["commercial auto", "Commercial auto"],
  ["commercial umbrella", "Commercial umbrella"],
]);
const normalize = (line: string) =>
  aliases.get(
    line.trim().toLowerCase().replace(/['’]/g, "").replace(/[- ]+/g, " "),
  );
export function crossSells(book: Book, day: string, scope?: string) {
  const accounts = (book.accounts || []) as AmsRecord<"accounts">[];
  const merged = new Map(
    (book.archivedAccounts || []).map((a) => [
      a.id,
      a.data.consolidation?.targetId,
    ]),
  );
  const root = (id: string) => merged.get(id) || id;
  const held = new Map<string, Set<string>>();
  const pending = new Map<string, Set<string>>();
  function add(map: Map<string, Set<string>>, id: string, line: string) {
    const key = root(id),
      name = normalize(line);
    if (!name) return;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key)!.add(name);
  }
  for (const p of (book.policies || []) as AmsRecord<"policies">[]) {
    const d = p.data;
    if (p.archivedAt || d.status !== "active" || d.expirationDate <= day)
      continue;
    add(d.effectiveDate <= day ? held : pending, d.accountId, d.line);
  }
  for (const o of (book.opportunities || []) as AmsRecord<"opportunities">[]) {
    if (!o.archivedAt && !o.data.closedAt)
      add(pending, o.data.accountId, o.data.line);
  }
  const results: {
    account: AmsRecord<"accounts">;
    source: string;
    line: string;
  }[] = [];
  for (const account of accounts) {
    if (
      account.archivedAt ||
      account.data.consolidation ||
      (scope && account.id !== root(scope))
    )
      continue;
    const lines = held.get(account.id);
    if (!lines) continue;
    const has = (s: string) => lines.has(s) || pending.get(account.id)?.has(s);
    function suggest(source: string, line: string) {
      if (!has(line)) results.push({ account, source, line });
    }
    const home = ["Homeowners", "Renters", "Condo"].find((l) => lines.has(l));
    if (home) suggest(home, "Personal auto");
    if (lines.has("Personal auto")) {
      if (!["Homeowners", "Renters", "Condo"].some(has))
        suggest("Personal auto", "Homeowners");
      if (home) suggest(home + " and Personal auto", "Personal umbrella");
    }
    if (lines.has("Business owners")) suggest("Business owners", "Cyber");
    if (lines.has("Commercial auto"))
      suggest("Commercial auto", "Commercial umbrella");
  }
  return results.sort((a, b) =>
    a.account.data.name.localeCompare(b.account.data.name),
  );
}
