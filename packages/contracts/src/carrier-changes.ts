import { z } from "zod";
import { transactionLimit } from "./al3-reader.js";
import { readCsvRows, utf8ByteLength } from "./csv.js";
import { policyNumberKey } from "./policy-identity.js";

// The normalized columns are independent of the optional AL3 number hint.
// An accompanying AL3 file can only corroborate its own position and number.
export const changeHeader =
  "policy_number,carrier,line,transaction_type,effective_date,reference,premium_delta";
const sourceColumns = ",source_sha256,message,transaction";
// Only generated parts need this column. It can restrict a row, never approve it.
const reviewColumn = "download_review";
export const pairedHeader = changeHeader + sourceColumns;
// A renewal needs the new term's end and full premium. Files without renewals
// keep the shorter header.
export const termHeader =
  changeHeader + ",expiration_date,term_premium,prior_policy_number";
export const pairedTermHeader = termHeader + sourceColumns;
/** Changes checked and saved together. A longer file is split when it is received. */
export const changeLimit = 50;
export const changeFileBytes = 200_000;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const position = z.number().int().min(1).max(transactionLimit);
const currency = z.number().int().min(-100_000_000_000).max(100_000_000_000);
const label = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/u);
export const changeKinds = [
  "endorsement",
  "cancellation",
  "renewal",
  "reinstatement",
  "new_business",
] as const;
/** Changes that describe a whole term: its end and its full premium. */
export const isTerm = (kind: string) =>
  kind === "renewal" || kind === "new_business";
const kind = z.enum(changeKinds);
export type ChangeKind = z.infer<typeof kind>;
/** By type of change: "record" saves one that agrees with its policy without asking. */
const rule = z.enum(["review", "record"]).optional();
export const downloadRules = z
  .object({
    endorsement: rule,
    cancellation: rule,
    renewal: rule,
    reinstatement: rule,
    new_business: rule,
  })
  .strict();
export type DownloadRules = z.infer<typeof downloadRules>;
const premium = z.number().int().min(0).max(100_000_000_000);
const fact = z
  .object({
    number: label,
    carrier: label,
    line: label,
    kind,
    effectiveDate: z.iso.date(),
    reference: label,
    delta: currency.nullable(),
    repeated: z.literal(true).optional(),
    // Renewals and new business: the term's end and its full premium. For a
    // renewal whose number changed, also the number of the expiring term.
    expirationDate: z.iso.date().optional(),
    premium: premium.optional(),
    priorNumber: label.optional(),
    source: z
      .object({
        sha256: hash, message: position, transaction: position,
        incomplete: z.literal(true).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const changeFact = fact;
export type ChangeFact = z.infer<typeof fact>;
/** Both sides of a conflict need review, even if the file is checked in parts. */
export function repeatedChanges(facts: ChangeFact[]) {
  const first = new Map<string, ChangeFact>();
  const repeated = new Set<ChangeFact>();
  const check = (key: string, fact: ChangeFact) => {
    const prior = first.get(key);
    if (prior) {
      repeated.add(prior);
      repeated.add(fact);
    } else first.set(key, fact);
  };
  for (const fact of facts) {
    check(JSON.stringify([
      policyNumberKey(fact.number) || fact.number,
      fact.kind,
      policyNumberKey(fact.reference) || fact.reference.trim().replace(/\s+/g, " ").toLowerCase(),
    ]), fact);
    const s = fact.source;
    if (s) check(`${s.sha256}:${s.message}:${s.transaction}`, fact);
    if (fact.repeated) repeated.add(fact);
  }
  return repeated;
}
const event = z
  .object({
    kind,
    effectiveDate: z.iso.date(),
    reference: z.string().max(500),
    delta: currency.nullable(),
    status: z.enum([
      "applied",
      "scheduled",
      "withdrawn",
      "cancelled",
      "reinstated",
      "issued",
      "draft",
    ]),
    revision: z.number().int().positive().optional(),
    scheduleId: z.string().optional(),
    reinstatedOn: z.iso.date().optional(),
    // The recorded renewal term.
    termId: z.string().optional(),
    number: z.string().max(500).optional(),
    expirationDate: z.iso.date().optional(),
    premium: premium.optional(),
  })
  .strict();
export type ChangeEvent = z.infer<typeof event>;
const decision = z
  .object({
    type: z.enum(["hold", "resolve", "dismiss", "reopen"]),
    index: z
      .number()
      .int()
      .min(0)
      .max(changeLimit - 1),
    note: z.string().trim().min(1).max(500),
    followUpOn: z.iso.date().nullable(),
  })
  .strict();
export const reconcileChangesInput = z
  .object({ sha256: hash, decision: decision.optional() })
  .strict();
export type ChangeInput = z.infer<typeof reconcileChangesInput>;
const result = z
  .object({
    fact,
    /** Its row in the file, when rows before it could not be read. */
    line: z.number().int().positive().optional(),
    /** Set when OpenAMS recorded the change from this row, for a person or by a rule. */
    recording: z
      .object({
        by: z.string(),
        at: z.iso.datetime(),
        rule: z.literal(true).optional(),
      })
      .strict()
      .optional(),
    duplicate: z.literal(true).optional(),
    matchedPolicyId: z.string().optional(),
    policyId: z.string().optional(),
    policyVersion: hash.optional(),
    policyCarrier: z.string().max(500).optional(),
    policyLine: z.string().max(500).optional(),
    accountId: z.string().optional(),
    recorded: event.optional(),
    // The policy matched and nothing is recorded for this change yet, so a
    // reviewer may record it on the policy from this row.
    recordable: z.literal(true).optional(),
    // New business with no policy under its number. A reviewer may add the
    // policy to an account they choose. The file never chooses the insured.
    creatable: z.literal(true).optional(),
    issues: z.array(z.string()),
    status: z.enum([
      "matched",
      "exception",
      "scheduled",
      "held",
      "dismissed",
      "duplicate",
    ]),
    review: decision
      .extend({ by: z.string(), at: z.iso.datetime() })
      .optional(),
  })
  .strict();
export type ChangeResult = z.infer<typeof result>;
const unreadRow = z
  .object({
    line: z.number().int().positive(),
    /** What the row gives as its policy number. */
    number: z.string().max(150),
    problem: z.string().max(300),
  })
  .strict();
export type UnreadChange = z.infer<typeof unreadRow>;
export const carrierBatch = z
  .object({
    sha256: hash,
    /** Earlier reviews must be refreshed before recording a change. */
    sourceChecked: z.literal(true).optional(),
    name: z.string().min(1).max(255),
    rows: z.array(result).min(1).max(changeLimit),
    /** Rows left out of the check because they could not be read. */
    unread: z.array(unreadRow).max(changeLimit).optional(),
  })
  .strict();
export type CarrierBatch = z.infer<typeof carrierBatch>;

const headers = [changeHeader, pairedHeader, termHeader, pairedTermHeader];
export type ChangeFileRow =
  | { line: number; fact: ChangeFact; problem?: undefined }
  | (UnreadChange & { fact?: undefined });
/** No value holds a line break, so one badly quoted row can't swallow the next. */
const linesOf = (text: string) =>
  text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => /[^,"\s]/.test(line));

/** A spreadsheet may put quotes around the column names. */
const columnsOf = (header: string) => {
  try {
    return readCsvRows(header)[0] ?? [];
  } catch {
    return [];
  }
};

/**
 * Reads a change file row by row. A row with a problem is returned with it, and the
 * others are read as usual. Only a file that isn't a change file is refused.
 */
export function readChangeFile(text: string): ChangeFileRow[] {
  if (utf8ByteLength(text) > changeFileBytes)
    throw new Error("Use a change file up to 200 KB.");
  const [header = "", ...lines] = linesOf(text);
  const columns = columnsOf(header);
  const reviewed = columns.at(-1) === reviewColumn;
  if (reviewed) columns.pop();
  const layout = headers.find((h) => h === columns.join(",") && h.split(",").length === columns.length);
  if (!layout)
    throw new Error(
      "Use the change file template with the exact column order.",
    );
  if (!lines.length) throw new Error("The change file has no rows.");
  if (reviewed && lines.length > changeLimit)
    throw new Error("Check each generated part separately.");
  const paired = layout.endsWith(sourceColumns);
  const terms = layout.startsWith(termHeader);
  const seen = new Map<string, ChangeFact>();
  let original: string | undefined;
  const read = (text: string): ChangeFact => {
    const problem = (message: string): never => {
      throw new Error(message);
    };
    if (text.includes("\uFFFD"))
      problem("A character can't be read. Save the file as UTF-8.");
    const [row = []] = readCsvRows(text);
    const review = reviewed ? row.pop() : "";
    if (row.length !== columns.length) problem("Check the number of columns.");
    const [number, carrier, line, kind, effectiveDate, reference, money] = row;
    const [end = "", full = "", prior = ""] = terms ? row.slice(7, 10) : [];
    const [sha256, m, t] = paired ? row.slice(-3) : [];
    const renewal = isTerm(kind);
    if (renewal && !terms)
      problem("Use the renewal template for a renewal or new business.");
    if (!money && kind === "endorsement")
      problem("Enter the signed premium change, including zero.");
    if (money && !/^[+-]?\d{1,10}(?:\.\d{1,2})?$/.test(money))
      problem("Use a signed amount with at most two decimals.");
    const cents = (amount: string) => {
      const [dollars, part = ""] = amount.replace(/^[+-]/, "").split(".");
      return (
        (amount.startsWith("-") ? -1 : 1) *
        (Number(dollars) * 100 + Number(part.padEnd(2, "0")))
      );
    };
    if (renewal) {
      if (money)
        problem("Leave the premium change blank and enter the term premium.");
      if (!end || end <= effectiveDate)
        problem("Enter the new term's expiration date after its start.");
      if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(full))
        problem("Enter the full term premium with at most two decimals.");
      if (prior && kind !== "renewal")
        problem("Leave the prior number blank for new business.");
    } else if (end || full || prior) {
      problem(
        "Leave the expiration date, term premium and prior number blank unless the change is a renewal or new business.",
      );
    }
    const parsed = fact.safeParse({
      number,
      carrier,
      line,
      kind,
      effectiveDate,
      reference,
      ...(review && { repeated: true }),
      delta: money ? cents(money) : null,
      ...(renewal && {
        expirationDate: end,
        premium: cents(full),
        ...(prior && prior !== number && { priorNumber: prior }),
      }),
      ...(paired && {
        source: { sha256, message: Number(m), transaction: Number(t) },
      }),
    });
    if (!parsed.success)
      return problem(
        `Check ${parsed.error.issues[0]?.path.join(" ") || "the row"} against the template.`,
      );
    if (review && review !== "repeat")
      problem("Check this row against the original change file.");
    if (paired) {
      if (!/^[1-9]\d{0,4}$/.test(m) || !/^[1-9]\d{0,4}$/.test(t))
        problem("Enter a message and transaction starting at one.");
      if (original && original !== sha256)
        problem("Use one AL3 original per file.");
      const key = m + "/" + t;
      const first = seen.get(key);
      if (first) {
        first.repeated = true;
        problem("Use each original transaction only once.");
      }
      seen.set(key, parsed.data);
      original = sha256;
    }
    return parsed.data;
  };
  return lines.map((text, index) => {
    const line = index + 1;
    try {
      return { line, fact: read(text) };
    } catch (error) {
      return {
        line,
        number: text
          .split(",")[0]
          .replace(/["\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufffd]/gu, "")
          .trim()
          .slice(0, 150),
        problem: error instanceof Error ? error.message.slice(0, 300) : "Check this row.",
      };
    }
  });
}
/** Reads a change file of one batch in which every row must be right. */
export function parseChanges(text: string): ChangeFact[] {
  const rows = readChangeFile(text);
  if (rows.length > changeLimit)
    throw new Error(`Use 1 to ${changeLimit} changes per file.`);
  return rows.map((row) => {
    if (!row.fact) throw new Error(`Change ${row.line} · ${row.problem}`);
    return row.fact;
  });
}
/** Keep the original order and values. A split must never clear a file-wide conflict. */
export function splitChangeFile(text: string) {
  const [header, ...lines] = linesOf(text);
  const parts: { first: number; last: number; csv: string }[] = [];
  if (lines.length <= changeLimit) return parts;
  const rows = readChangeFile(text);
  const repeated = repeatedChanges(rows.flatMap((r) => r.fact ? [r.fact] : []));
  for (let at = 0; at < lines.length; at += changeLimit) {
    const part = lines.slice(at, at + changeLimit);
    // A second original or a reused position can look valid on its own.
    const flags = rows.slice(at, at + changeLimit).map(({ fact }) =>
      !fact ? "unread" : repeated.has(fact) ? "repeat" : "",
    );
    const csv = flags.some(Boolean)
      ? [header + "," + reviewColumn, ...part.map((line, i) => line + "," + flags[i])]
      : [header, ...part];
    parts.push({
      first: at + 1,
      last: at + part.length,
      csv: csv.join("\r\n") + "\r\n",
    });
  }
  return parts;
}

const quote = (value: string) =>
  /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
const dollars = (cents: number) =>
  (cents < 0 ? "-" : "") +
  Math.floor(Math.abs(cents) / 100) +
  "." +
  String(Math.abs(cents) % 100).padStart(2, "0");
/** Writes changes as a change file that {@link parseChanges} reads back. */
export function formatChanges(facts: ChangeFact[]): string {
  if (!facts.length || facts.length > changeLimit)
    throw new Error(`Use 1 to ${changeLimit} changes per file.`);
  const paired = facts.every((f) => f.source);
  if (!paired && facts.some((f) => f.source))
    throw new Error("Pair every change with the original, or none.");
  const terms = facts.some((f) => isTerm(f.kind));
  const reviewed = facts.some((f) => f.repeated);
  const header =
    (terms ? termHeader : changeHeader) + (paired ? sourceColumns : "") +
    (reviewed ? "," + reviewColumn : "");
  const rows = facts.map((f) =>
    [
      f.number,
      f.carrier,
      f.line,
      f.kind,
      f.effectiveDate,
      f.reference,
      f.delta === null ? "" : dollars(f.delta),
      ...(terms
        ? [
            f.expirationDate ?? "",
            f.premium === undefined ? "" : dollars(f.premium),
            f.priorNumber ?? "",
          ]
        : []),
      ...(f.source
        ? [f.source.sha256, String(f.source.message), String(f.source.transaction)]
        : []),
      ...(reviewed ? [f.repeated ? "repeat" : ""] : []),
    ]
      .map(quote)
      .join(","),
  );
  return [header, ...rows].join("\r\n") + "\r\n";
}
