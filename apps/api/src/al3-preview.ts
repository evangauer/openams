import { z } from "zod";
import { AmsDate, amsPolicyStatusAt, type AmsRecord } from "@openams/contracts";
import { AmsError, type AmsRepository } from "./repository.js";

const unsupported = () =>
  new AmsError(
    422,
    "unsupported_al3",
    "This file is incomplete or uses an unsupported AL3 layout. Review the original separately.",
  );

type Transaction = {
  message: number;
  transaction: number;
  number: string | null;
  issue: string | null;
};

// Pilot profile only. Read by byte count, never by searching the payload for
// group names. Expose no address, free text, or message header credentials.
function policyHint(group: string): string | null {
  if (
    group.length !== 285 ||
    !/^5BPI285[ 0-9]{3}F1[0-9]{4}5BISB1[0-9]{4} {4}/.test(group)
  )
    return null;
  const number = group.slice(30, 55).trim();
  return /^[A-Za-z0-9][A-Za-z0-9 ./_-]*$/.test(number) ? number : null;
}

export function readTransactions(bytes: Buffer): Transaction[] {
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw unsupported();
  const rows: Transaction[] = [];
  let message = 0,
    transaction = 0,
    groups = 0;
  let inside = false,
    hasPolicy = false;
  let current: Transaction | undefined;
  for (let offset = 0; offset < bytes.length;) {
    if (++groups > 50000) throw unsupported();
    const header = bytes.toString("latin1", offset, offset + 7);
    if (!/^[0-9][A-Z0-9]{3}[0-9]{3}$/.test(header)) throw unsupported();
    const code = header.slice(0, 4);
    const size = Number(header.slice(4));
    if (size < 10 || offset + size > bytes.length) throw unsupported();
    const group = bytes.toString("latin1", offset, offset + size);
    if (/[^\x20-\x7e]/.test(group)) throw unsupported();
    offset += size;
    if (bytes[offset] === 13) offset++;
    if (bytes[offset] === 10) offset++;
    if (code === "1MHG") {
      if (inside) throw unsupported();
      inside = true;
      message++;
      transaction = 0;
    } else if (!inside) {
      throw unsupported();
    } else if (code === "2TRG") {
      if (rows.length >= 250) throw unsupported();
      current = {
        message,
        transaction: ++transaction,
        number: null,
        issue: "No policy group",
      };
      rows.push(current);
      hasPolicy = false;
    } else if (code === "3MTG") {
      if (!current) throw unsupported();
      inside = false;
      current = undefined;
    } else if (code === "5BPI") {
      if (!current) throw unsupported();
      current.number = hasPolicy ? null : policyHint(group);
      current.issue = hasPolicy
        ? "Multiple policy groups"
        : current.number
          ? null
          : "Unsupported policy layout or number";
      hasPolicy = true;
    }
  }
  if (inside || !rows.length) throw unsupported();
  return rows;
}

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
type Check = z.infer<typeof checkSchema>;
type Policy = AmsRecord<"policies">;
const position = (row: Pick<Transaction, "message" | "transaction">) =>
  row.message + "/" + row.transaction;

function summary({ data }: Policy) {
  const { carrier, effectiveDate, expirationDate, status } = data;
  return { carrier, effectiveDate, expirationDate, status };
}
function unresolved(issue: string) {
  return { candidate: null, issue };
}

// The reviewer supplies the action and date, never the number or record ID.
// Never use a date to pick between different insureds, lines or carriers.
function compare(terms: Policy[], check: Check, successors: Set<string>) {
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

export async function previewAl3(
  bytes: Buffer,
  repo: AmsRepository,
  tenant: string,
  checks: Check[] = [],
) {
  const rows = readTransactions(bytes);
  const byPosition = new Map(checks.map((check) => [position(check), check]));
  if (
    byPosition.size !== checks.length ||
    rows.filter((row) => row.number && byPosition.has(position(row))).length !==
      checks.length
  )
    throw new AmsError(
      400,
      "invalid_transaction",
      "Select each supported transaction at most once.",
    );

  // One bounded search for the whole batch. Include links from renewals that
  // changed numbers without exposing those other records in the response.
  const candidates = new Map<string, Policy[]>();
  for (const row of rows) if (row.number) candidates.set(row.number, []);
  const successors = new Set<string>();
  let cursor: string | undefined;
  if (candidates.size) {
    for (let page = 0; page < 10; page++) {
      const result = await repo.list(tenant, "policies", {
        limit: 100,
        includeArchived: "false",
        cursor,
      });
      for (const record of result.items) {
        if (record.archivedAt) continue;
        candidates.get(record.data.number)?.push(record);
        if (record.data.previousPolicyId)
          successors.add(record.data.previousPolicyId);
      }
      cursor = result.nextCursor ?? undefined;
      if (!cursor) break;
    }
  }
  return {
    rows: rows.map((row) => {
      const terms = row.number && candidates.get(row.number);
      const check = byPosition.get(position(row));
      if (!terms || cursor || !terms.length)
        return {
          ...row,
          ...unresolved(
            row.issue ??
              (cursor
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
