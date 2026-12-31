import {
  CARRIER_TYPES,
  amsPolicyStatusAt,
  carrierIndex,
  carrierKey,
  findCarrier,
  type AmsCarrierContact,
  type CarrierType,
} from "@openams/contracts";
import type { AmsCommand, AmsRecord, Book } from "./model";

export type Carrier = AmsRecord<"carriers">;
export type CarrierData = Carrier["data"];

export const typeLabel = (type: CarrierType) => CARRIER_TYPES[type];
/** 1500 → "15%", 1250 → "12.5%". */
export const rateLabel = (bps: number | null) =>
  bps === null ? "" : `${Number((bps / 100).toFixed(2))}%`;
/** A percent as typed, in hundredths of a percent. Null when blank; NaN when unusable. */
export function parseRate(value: string) {
  const text = value.trim().replace(/%$/, "").trim();
  if (!text) return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return NaN;
  const bps = Math.round(Number(text) * 100);
  return bps > 10_000 ? NaN : bps;
}
/** One entry per line, blanks and repeats dropped. */
export const listed = (value: string) => {
  const seen = new Set<string>();
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      const key = carrierKey(line);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
};
export const commissionLabel = (d: Pick<CarrierData, "newCommissionBps" | "renewalCommissionBps">) =>
  [
    d.newCommissionBps !== null && `New ${rateLabel(d.newCommissionBps)}`,
    d.renewalCommissionBps !== null && `Renewal ${rateLabel(d.renewalCommissionBps)}`,
  ]
    .filter(Boolean)
    .join(" · ");
export const contactLine = (c: AmsCarrierContact) =>
  [c.name, c.role, c.email, c.phone].filter(Boolean).join(" · ");

export interface DirectoryRow {
  record: Carrier;
  /** Terms recorded as active today under any of the entry's names. */
  activeTerms: number;
  premiumCents: number;
  /** Markets on open opportunities that have not declined or been withdrawn. */
  openMarkets: number;
}
export interface UnlistedName {
  key: string;
  name: string;
  activeTerms: number;
  premiumCents: number;
  openMarkets: number;
}

/**
 * The directory with what the book places under each entry, and the names on
 * active terms, open submissions and planned markets that no entry answers to yet.
 */
export function directory(book: Book, day: string) {
  const carriers = ((book.carriers ?? []) as Carrier[]).filter((c) => !c.archivedAt);
  const index = carrierIndex(carriers);
  const rows = new Map<string, DirectoryRow>(
    carriers.map((record) => [
      record.id,
      { record, activeTerms: 0, premiumCents: 0, openMarkets: 0 },
    ]),
  );
  const unlisted = new Map<string, UnlistedName>();
  const tally = (name: string) => {
    const entry = findCarrier(index, name);
    if (entry) return rows.get(entry.id)!;
    const key = carrierKey(name);
    if (!key) return null;
    let row = unlisted.get(key);
    if (!row) {
      row = { key, name: name.trim(), activeTerms: 0, premiumCents: 0, openMarkets: 0 };
      unlisted.set(key, row);
    }
    return row;
  };
  for (const policy of (book.policies ?? []) as AmsRecord<"policies">[]) {
    if (policy.archivedAt || amsPolicyStatusAt(policy.data, day) !== "active") continue;
    const row = tally(policy.data.carrier);
    if (!row) continue;
    row.activeTerms++;
    row.premiumCents += policy.data.premiumCents;
  }
  for (const deal of (book.opportunities ?? []) as AmsRecord<"opportunities">[]) {
    if (deal.archivedAt || deal.data.closedAt) continue;
    for (const market of deal.data.markets) {
      if (market.status === "declined" || market.status === "withdrawn") continue;
      const row = tally(market.carrier);
      // A planned market names a carrier, but nothing has gone to it yet.
      if (row && market.status !== "planned") row.openMarkets++;
    }
  }
  return {
    index,
    rows: [...rows.values()].sort((a, b) =>
      a.record.data.name.localeCompare(b.record.data.name),
    ),
    unlisted: [...unlisted.values()].sort(
      (a, b) =>
        b.activeTerms - a.activeTerms ||
        b.openMarkets - a.openMarkets ||
        a.name.localeCompare(b.name),
    ),
  };
}

export const matchesCarrier = (row: DirectoryRow, query: string) => {
  const q = carrierKey(query);
  const d = row.record.data;
  return (
    !q ||
    carrierKey(
      [
        d.name,
        ...d.aliases,
        ...d.lines,
        d.naic,
        d.agencyCode,
        ...d.contacts.flatMap((c) => [c.name, c.role, c.email]),
      ].join(" "),
    ).includes(q)
  );
};

/** The names to offer wherever a carrier or market is typed. */
export const carrierNameOptions = (book: Book) =>
  ((book.carriers ?? []) as Carrier[])
    .filter((c) => !c.archivedAt)
    .map((c) => c.data.name)
    .sort((a, b) => a.localeCompare(b));

export function carrierCommand(
  data: CarrierData,
  record: Carrier | undefined,
  id: string,
): AmsCommand {
  return {
    id,
    kind: "carriers",
    action: record ? "update" : "create",
    recordId: record?.id,
    expectedVersion: record?.version,
    data,
    reason: "",
  };
}
