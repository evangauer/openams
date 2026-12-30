import type { AmsMarketAction, AmsMember } from "@openams/contracts";
import { dateLabel, type AmsRecord, type Book } from "./model";
import type { Market, Opportunity } from "./opportunity-model";
import { carrierOwners } from "./renewal-steps";

export const actionLabels: Record<AmsMarketAction["type"], string> = {
  submission: "Record submission",
  schedule: "Schedule follow-up",
  follow_up: "Log follow-up",
  quoted: "Record quote",
  declined: "Record decline",
  withdrawn: "Record withdrawal",
};

export type MarketRow = {
  record: Opportunity;
  market: Market;
  account: string;
  ownerId: string;
  due: string | null;
  group: "due" | "upcoming" | "unscheduled" | "planned";
};

export function marketQueue(
  book: Book,
  today: string,
  members: readonly AmsMember[],
  records = (book.opportunities || []) as Opportunity[],
) {
  const accounts = new Map(
    (
      [
        ...(book.accounts || []),
        ...(book.archivedAccounts || []),
      ] as AmsRecord<"accounts">[]
    ).map((r) => [r.id, r]),
  );
  const ownerOf = carrierOwners(book, members);
  const rows: MarketRow[] = [];
  for (const record of records) {
    if (record.archivedAt || record.data.closedAt) continue;
    const id = record.data.accountId;
    const account = accounts.get(
      accounts.get(id)?.data.consolidation?.targetId || id,
    );
    if (!account || account.archivedAt) continue;
    for (const market of record.data.markets) {
      if (market.status !== "planned" && market.status !== "submitted")
        continue;
      const due = market.tracking?.followUpOn ?? null;
      rows.push({
        market,
        record,
        due,
        account: account.data.name,
        ownerId: ownerOf(record.data),
        group:
          market.status === "planned"
            ? "planned"
            : !due
              ? "unscheduled"
              : due <= today
                ? "due"
                : "upcoming",
      });
    }
  }
  const order = { due: 0, unscheduled: 1, upcoming: 2, planned: 3 };
  return rows.sort(
    (a, b) =>
      order[a.group] - order[b.group] ||
      (a.due || a.market.submittedOn || "").localeCompare(
        b.due || b.market.submittedOn || "",
      ) ||
      a.account.localeCompare(b.account) ||
      a.market.carrier.localeCompare(b.market.carrier),
  );
}

export const dueFor = (rows: MarketRow[], memberId: string) =>
  rows.filter(({ group, ownerId }) => group === "due" && ownerId === memberId);

/** Opens an email that carries a prepared packet. The packet says the rest. */
export const submissionDraft = (account: string, line: string) => `Hello,

Please see the attached ${line} submission for ${account}. Please confirm you received it, and let us know if you need anything else to quote.

Thank you.`;

// Use only the selected submission's identifying details. Internal notes,
// terms, other destinations and premiums have no place in a follow-up.
export function followUpDraft(account: string, line: string, market: Market) {
  if (market.status !== "submitted" || !market.submittedOn) return "";
  return `Hello,

Could you share an update on the ${line} submission for ${account} from ${dateLabel(market.submittedOn)}${market.reference ? ` (reference ${market.reference})` : ""}? Please let us know if you need anything else and when we can expect a response.

Thank you.`;
}
