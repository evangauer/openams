import {
  carrierIndex,
  carrierKey,
  commissionRemaining,
  findCarrier,
  policyNumberKey,
  statementRowDifferences,
} from "@openams/contracts";
import type { AmsRecord, Book } from "./model";

type Statement = AmsRecord<"statements">;
type Commission = AmsRecord<"commissions">;
type Policy = AmsRecord<"policies">;
export type StatementRow = Statement["data"]["rows"][number];

/**
 * How a row fits what the agency expected:
 * - agrees: every detail and the amount are what one transaction still expects.
 * - incomplete: the amount is right, but the statement leaves details out.
 * - differs: the closest transaction has another amount or other details.
 * - new: the policy is here and nothing is expected for it.
 * - unknown: no direct-bill term here has this number, carrier and start date.
 */
export type RowFit = "agrees" | "incomplete" | "differs" | "new" | "unknown";
export interface Comparison {
  commission: Commission;
  /** Still expected on it, after the other rows matched here. */
  remaining: number;
  missing: string[];
  differs: string[];
}
export interface ReviewedRow {
  row: StatementRow;
  /** Only for rows that are not matched or posted. */
  fit?: RowFit;
  best?: Comparison;
  /** Every transaction of the term, open ones first. */
  choices: Comparison[];
  policy?: Policy;
  /** Other terms with this number, when none starts on the row's date. */
  terms: Policy[];
}

/** The API's own rule: the amount fits what is left and runs the same way. */
export const fitsRemaining = (cents: number, remaining: number) =>
  Math.sign(cents) === Math.sign(remaining) &&
  Math.abs(cents) <= Math.abs(remaining);

export function reviewStatement(statement: Statement, book: Book) {
  const directory = carrierIndex(
    (book.carriers || []) as AmsRecord<"carriers">[],
  );
  const carrierOf = (name: string) =>
    findCarrier(directory, name)?.id ?? carrierKey(name);
  const carrier = carrierOf(statement.data.carrier);
  const wanted = new Set(
    statement.data.rows.map((row) => policyNumberKey(row.policyNumber)),
  );
  const terms = new Map<string, Policy[]>();
  for (const policy of (book.policies || []) as Policy[]) {
    const key = policyNumberKey(policy.data.number);
    if (
      key &&
      wanted.has(key) &&
      policy.data.billing === "direct" &&
      policy.data.status !== "draft" &&
      carrierOf(policy.data.carrier) === carrier
    )
      terms.set(key, [...(terms.get(key) ?? []), policy]);
  }
  const listed = new Set([...terms.values()].flat().map((policy) => policy.id));
  const expected = new Map<string, Commission[]>();
  for (const commission of (book.commissions || []) as Commission[]) {
    const { policyId } = commission.data;
    if (listed.has(policyId))
      expected.set(policyId, [...(expected.get(policyId) ?? []), commission]);
  }
  // Money already spoken for by rows matched here, or suggested further up.
  const waiting = new Map<string, number>();
  const take = (id: string, cents: number) =>
    waiting.set(id, (waiting.get(id) ?? 0) + cents);
  for (const row of statement.data.rows)
    if (row.status === "matched" && row.commissionId)
      take(row.commissionId, row.commissionCents);

  return statement.data.rows.map((row): ReviewedRow => {
    const found = terms.get(policyNumberKey(row.policyNumber)) ?? [];
    const policy = found.find(
      (term) => term.data.effectiveDate === row.effectiveDate,
    );
    const choices = ((policy && expected.get(policy.id)) ?? [])
      .map((commission) => ({
        commission,
        remaining:
          commissionRemaining(commission.data) -
          (waiting.get(commission.id) ?? 0) +
          // Its own match doesn't count against it.
          (row.status === "matched" && row.commissionId === commission.id
            ? row.commissionCents
            : 0),
        ...statementRowDifferences(row, commission.data),
      }))
      .sort(
        (a, b) =>
          Number(!a.remaining) - Number(!b.remaining) ||
          a.differs.length - b.differs.length ||
          Number(!fitsRemaining(row.commissionCents, a.remaining)) -
            Number(!fitsRemaining(row.commissionCents, b.remaining)) ||
          Number(a.remaining !== row.commissionCents) -
            Number(b.remaining !== row.commissionCents),
      );
    const review = {
      row,
      choices,
      policy,
      terms: policy ? [] : found,
    };
    if (row.status !== "unmatched") return review;
    if (!policy) return { ...review, fit: "unknown" };
    const best = choices.find((choice) => choice.remaining);
    if (!best) return { ...review, fit: "new" };
    const exact = row.commissionCents === best.remaining;
    // A row that shows part of the premium at the same rate is an installment.
    const installment =
      !best.missing.length &&
      row.premiumCents !== best.commission.data.premiumCents &&
      fitsRemaining(row.commissionCents, best.remaining);
    const only =
      choices.filter(
        (choice) =>
          choice.remaining === row.commissionCents &&
          !choice.differs.length &&
          choice.missing.length === best.missing.length,
      ).length === 1;
    const fit =
      best.differs.length || !(exact || installment)
        ? "differs"
        : best.missing.length
          ? only
            ? "incomplete"
            : "differs"
          : "agrees";
    if (fit !== "differs") take(best.commission.id, row.commissionCents);
    return { ...review, fit, best };
  });
}
/** The amount of a set of rows. */
export const rowsTotal = (rows: { commissionCents: number }[]) =>
  rows.reduce((sum, row) => sum + row.commissionCents, 0);
