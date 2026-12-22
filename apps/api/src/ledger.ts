import type {
  AmsData,
  AmsKind,
  AmsLedgerAccount,
  AmsRecord,
} from "@openams/contracts";

export type Amounts = Partial<Record<AmsLedgerAccount, number>>;
export interface Posting {
  date: string;
  description: string;
  /** The record that caused it. Its account and policy apply unless others are given. */
  source: AmsRecord;
  /** Net debits by ledger account; a negative amount is a credit. */
  amounts: Amounts;
  accountId?: string | null;
  policyId?: string | null;
  reversalOf?: string | null;
  movementId?: string;
  rowId?: string;
}
/** What the accounting workflows need from the command they run in. */
export interface Ledger {
  save: <K extends AmsKind>(
    kind: K,
    value: unknown,
    previous?: AmsRecord<K>,
    options?: { id?: string; archivedAt?: string | null },
  ) => Promise<AmsRecord<K>>;
  journal: (posting: Posting) => Promise<AmsRecord<"journals"> | undefined>;
  requireRecord: <K extends AmsKind>(
    kind: K,
    id: string,
  ) => Promise<AmsRecord<K>>;
  /** The reason given for the change. Refuses the command without one. */
  reason: () => string;
  today: string;
  now: string;
}
export const opposite = (amounts: Amounts): Amounts =>
  Object.fromEntries(
    Object.entries(amounts).map(([account, cents]) => [account, -cents]),
  );
/** A posted journal's entries as net debits by account. */
export function amountsOf({ entries }: AmsData<"journals">): Amounts {
  const amounts: Amounts = {};
  for (const entry of entries)
    amounts[entry.ledgerAccount] =
      (amounts[entry.ledgerAccount] ?? 0) + entry.debitCents - entry.creditCents;
  return amounts;
}
