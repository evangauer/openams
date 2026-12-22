import { AmsPolicySchema, type AmsRecord } from "@openams/contracts";
import {
  Al3Error,
  createAl3Comparison,
  previewInput,
  readTransactions,
  type Al3Policy,
  type Al3Check,
  type Al3Preview,
} from "@openams/contracts/al3-preview";
import { readCsvRows } from "./import-csv";

export const termHeader =
  "term_ref,account_ref,policy_number,line,carrier_ref,start,end,status,prior_ref";
export const expectedHeader =
  "message,transaction,policy_number,transaction_type,effective_date,expected_term_ref";

function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message);
}

function table(text: string, header: string, max: number) {
  const [fields, ...rows] = readCsvRows(text);
  const columns = header.split(",");
  check(
    fields?.length === columns.length &&
      columns.every((key, i) => fields[i] === key),
    "Use the column names and order in the CSV template.",
  );
  check(
    rows.length &&
      rows.length <= max &&
      rows.every((row) => row.length === columns.length),
    "Use 1–" + max + " complete rows per CSV.",
  );
  return rows;
}

// These labels identify relationships in one file. Never use them as server IDs.
export function localTerms(text: string) {
  const terms = new Map<string, Al3Policy>();
  for (const [index, fields] of table(text, termHeader, 1000).entries()) {
    const [
      id,
      accountId,
      number,
      line,
      carrier,
      effectiveDate,
      expirationDate,
      status,
      prior,
    ] = fields;
    const parsed = AmsPolicySchema.safeParse({
      accountId,
      number,
      line,
      carrier,
      effectiveDate,
      expirationDate,
      status,
      previousPolicyId: prior || null,
      premiumCents: 0,
    });
    check(
      parsed.success &&
        [id, accountId, line, carrier].every((value) =>
          /^[A-Za-z0-9_-]{1,60}$/.test(value),
        ) &&
        id !== "REVIEW" &&
        !terms.has(id),
      "Check the references, dates and status on term row " +
        (index + 2) +
        ". Each term needs a unique reference.",
    );
    terms.set(id, { id, archivedAt: null, data: parsed.data });
  }
  for (const { data } of terms.values()) {
    if (!data.previousPolicyId) continue;
    const prior = terms.get(data.previousPolicyId);
    check(
      prior &&
        prior.data.accountId === data.accountId &&
        prior.data.expirationDate <= data.effectiveDate,
      "Each prior term must be listed for the same account and end by the next term’s start.",
    );
  }
  return terms;
}

type Outcome = {
  check: Al3Check;
  expected: string;
  actual: string;
  agrees: boolean;
};
function expectations(
  text: string,
  terms: Map<string, Al3Policy>,
  comparison: ReturnType<typeof createAl3Comparison>,
) {
  const expected = table(text, expectedHeader, 250);
  const { rows } = comparison.preview();
  // An independent list can only confirm a file that reads to its end.
  check(
    !rows.some((row) => row.lost),
    "Part of this file can't be read, so it can't be checked against a list. Compare it without the expected transactions to see where.",
  );
  check(
    rows.length === expected.length,
    "Transaction count differs from the expected list.",
  );
  const checks = expected.map(
    ([m, t, number, kind, effectiveDate, target], i) => {
      const row = rows[i];
      const input = previewInput.safeParse({
        checks: [
          {
            message: row.message,
            transaction: row.transaction,
            kind,
            effectiveDate,
          },
        ],
      });
      check(
        input.success &&
          String(row.message) === m &&
          String(row.transaction) === t &&
          row.number === number &&
          (target === "REVIEW" || terms.get(target)?.data.number === number),
        "Check transaction row " +
          (i + 2) +
          ". The position, policy number, type, date and expected term must agree with the source lists.",
      );
      return input.data.checks[0];
    },
  );
  const result = comparison.preview(checks);
  // The shared preview intentionally omits record IDs. Resolve display
  // tuples back to local aliases only when the tuple is unique.
  function key(
    number: string,
    term: NonNullable<Al3Preview["rows"][number]["candidate"]>,
  ) {
    return JSON.stringify([
      number,
      term.carrier,
      term.effectiveDate,
      term.expirationDate,
      term.status,
    ]);
  }
  const refs = new Map<string, string>();
  for (const { id, data } of terms.values()) {
    const tuple = key(data.number, data);
    refs.set(tuple, refs.has(tuple) ? "REVIEW" : id);
  }
  const outcomes: Outcome[] = result.rows.map(({ candidate, number }, i) => {
    const target = expected[i][5];
    const actual =
      candidate && number
        ? (refs.get(key(number, candidate)) ?? "REVIEW")
        : "REVIEW";
    return {
      check: checks[i],
      expected: target,
      actual,
      agrees: actual === target,
    };
  });
  return { rows: result.rows, outcomes };
}

export type LocalResult = Al3Preview & {
  source: string;
  outcomes?: Outcome[];
  compare: (checks: Al3Check[]) => Al3Preview;
};

async function readTable(file: File) {
  check(
    file.size > 0 && file.size <= 200_000,
    "Choose a nonempty CSV up to 200 KB.",
  );
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
  } catch {
    throw new Error("Could not read the CSV. Use UTF-8.");
  }
}

export async function compareOnDevice(
  file: File,
  source: { policies: AmsRecord[] } | { terms: File; expected?: File },
  expectedHash = "",
): Promise<LocalResult> {
  check(
    /\.(al3|dat|[0-9]{3})$/i.test(file.name) &&
      file.size > 0 &&
      file.size <= 20 * 1024 * 1024,
    "Choose a nonempty AL3, DAT or numbered file up to 20 MB.",
  );
  let comparison: ReturnType<typeof createAl3Comparison>;
  try {
    const bytes = await file.arrayBuffer();
    if (expectedHash.trim()) {
      const hash = expectedHash.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(hash) || !globalThis.crypto?.subtle)
        throw new Al3Error(
          400,
          "invalid_digest",
          "Use a 64-character SHA-256 checksum in a secure browser.",
        );
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", bytes),
      );
      if (
        Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join(
          "",
        ) !== hash
      )
        throw new Al3Error(
          400,
          "digest_mismatch",
          "The file differs from the source checksum. Verify the original before comparing.",
        );
    }
    comparison = createAl3Comparison(readTransactions(new Uint8Array(bytes)));
  } catch (error) {
    throw error instanceof Al3Error
      ? error
      : new Error("Could not read this file on this device.");
  }
  if ("policies" in source) {
    const records = source.policies.filter(
      (record): record is AmsRecord<"policies"> =>
        record.kind === "policies" && !record.archivedAt,
    );
    check(
      records.length === source.policies.length && records.length <= 10000,
      "Reload the workspace to check the policy list.",
    );
    comparison.addTerms(records);
    return {
      ...comparison.preview(),
      compare: comparison.preview,
      source: "Loaded OpenAMS policies",
    };
  }
  const [csv, expected] = await Promise.all([
    readTable(source.terms),
    source.expected && readTable(source.expected),
  ]);
  const terms = localTerms(csv);
  comparison.addTerms([...terms.values()]);
  return {
    ...(expected !== undefined
      ? expectations(expected, terms, comparison)
      : comparison.preview()),
    compare: comparison.preview,
    source: "Local CSV · " + terms.size + " policy terms",
  };
}
