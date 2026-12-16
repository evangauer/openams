import { z } from "zod";
import { AmsDate, amsPolicyStatusAt, type AmsRecord } from "./index.js";

import { Al3Error, type Transaction } from "./al3-reader.js";
export { Al3Error, readTransactions } from "./al3-reader.js";

const checkSchema = z
  .object({
    message: z.number().int().min(1).max(250),
    transaction: z.number().int().min(1).max(250),
    kind: z.enum(["renewal", "endorsement", "cancellation"]),
    effectiveDate: AmsDate,
  })
  .strict();
export const previewInput = z
  .object({
    checks: z.array(checkSchema).min(1).max(250),
  })
  .strict();
export type Al3Check = z.infer<typeof checkSchema>;
export type Al3Policy = Pick<
  AmsRecord<"policies">,
  "id" | "archivedAt" | "data"
>;
const position = (row: Pick<Transaction, "message" | "transaction">) =>
  row.message + "/" + row.transaction;

function summary({ data }: Al3Policy) {
  const { carrier, effectiveDate, expirationDate, status } = data;
  return { carrier, effectiveDate, expirationDate, status };
}
function unresolved(issue: string) {
  return { candidate: null, issue };
}

// The reviewer supplies the action and date, never the number or record ID.
// Never use a date to pick between different insureds, lines or carriers.
function compare(terms: Al3Policy[], check: Al3Check, successors: Set<string>) {
  const first = terms[0].data;
  if (
    terms.some(
      ({ data }) =>
        data.accountId !== first.accountId ||
        data.line !== first.line ||
        data.carrier !== first.carrier ||
        data.carrierId !== first.carrierId ||
        data.carrierNaic !== first.carrierNaic,
    )
  )
    return unresolved(
      "Number shared across accounts, lines or carriers. Verify the original.",
    );
  const date = check.effectiveDate;
  if (check.kind === "renewal") {
    if (terms.some(({ data }) => data.effectiveDate === date))
      return unresolved(
        "A term already starts on this date. Check for a duplicate renewal.",
      );
    if (terms.some(({ data }) => data.effectiveDate > date))
      return unresolved(
        "A later term exists. Check for a gap or a late renewal.",
      );
    const prior = terms.filter(({ data }) => data.expirationDate === date);
    if (
      prior.length !== 1 ||
      terms.some(({ data }) => data.expirationDate > date)
    )
      return unresolved(
        "No unique prior term ends on this date. Check for a gap or overlap.",
      );
    const [term] = prior;
    if (successors.has(term.id))
      return unresolved("A linked renewal exists. Check its number and dates.");
    if (
      !["active", "expired"].includes(term.data.status) ||
      term.data.nonrenewal ||
      term.data.cancellationDate
    )
      return unresolved(
        "Check the prior term status before considering a renewal.",
      );
    return { candidate: summary(term), issue: null };
  }

  // Endorsements exclude expiration. Cancellations may fall on expiration,
  // so a shared boundary between adjacent terms must stay ambiguous.
  const possible = terms.filter(
    ({ data }) =>
      data.effectiveDate <= date &&
      (date < data.expirationDate ||
        (check.kind === "cancellation" && date === data.expirationDate)),
  );
  if (!possible.length)
    return unresolved("The date is outside the matching terms.");
  if (possible.length > 1)
    return unresolved(
      "Multiple terms include this date. Verify the term on the original.",
    );
  const [term] = possible;
  const { data } = term;
  if (
    check.kind === "cancellation" &&
    (data.cancellationDate === date ||
      data.reinstatements?.some((event) => event.cancellationDate === date))
  )
    return unresolved(
      "A cancellation is already recorded on this date. Check for a duplicate.",
    );
  if (data.status !== "active" || amsPolicyStatusAt(data, date) === "cancelled")
    return unresolved(
      "Check the term status and cancellation history for this date.",
    );
  return { candidate: summary(term), issue: null };
}

function indexChecks(rows: Transaction[], checks: Al3Check[]) {
  const byPosition = new Map(checks.map((check) => [position(check), check]));
  if (
    byPosition.size !== checks.length ||
    rows.filter((row) => row.number && byPosition.has(position(row))).length !==
      checks.length
  )
    throw new Al3Error(
      400,
      "invalid_transaction",
      "Select each supported transaction at most once.",
    );

  return byPosition;
}

// The API supplies tenant-scoped pages. The browser supplies a single snapshot
// from the open workspace or a separate local list. Keep only relevant terms
// and successor links, never the original bytes.
export function createAl3Comparison(
  rows: Transaction[],
  initialChecks: Al3Check[] = [],
) {
  const initial = indexChecks(rows, initialChecks);
  const candidates = new Map<string, Al3Policy[]>();
  for (const row of rows) if (row.number) candidates.set(row.number, []);
  const successors = new Set<string>();
  function addTerms(records: readonly Al3Policy[]) {
    for (const record of records) {
      if (record.archivedAt) continue;
      candidates.get(record.data.number)?.push(record);
      if (record.data.previousPolicyId)
        successors.add(record.data.previousPolicyId);
    }
  }

  function preview(checks?: Al3Check[], incomplete = false) {
    const byPosition = checks ? indexChecks(rows, checks) : initial;
    return {
      rows: rows.map((row) => {
        const terms = row.number && candidates.get(row.number);
        const check = byPosition.get(position(row));
        if (!terms || incomplete || !terms.length)
          return {
            ...row,
            ...unresolved(
              row.issue ??
                (incomplete
                  ? "Policy search incomplete"
                  : "No matching policy number"),
            ),
            canCompare: false,
          };
        const result = check
          ? compare(terms, check, successors)
          : terms.length === 1
            ? { candidate: summary(terms[0]), issue: null }
            : unresolved("Multiple policy terms");
        return { ...row, ...result, canCompare: true };
      }),
    };
  }

  return { needsTerms: candidates.size > 0, addTerms, preview };
}
export type Al3Preview = ReturnType<
  ReturnType<typeof createAl3Comparison>["preview"]
>;
