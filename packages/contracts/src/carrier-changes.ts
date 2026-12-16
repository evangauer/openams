import { z } from "zod";
import { readCsvRows } from "./csv.js";

// The normalized columns are independent of the optional AL3 number hint.
// An accompanying AL3 file can only corroborate its own position and number.
export const changeHeader =
  "policy_number,carrier,line,transaction_type,effective_date,reference,premium_delta";
export const pairedHeader = changeHeader + ",source_sha256,message,transaction";
export const changeLimit = 50;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const position = z.number().int().min(1).max(250);
const currency = z.number().int().min(-100_000_000_000).max(100_000_000_000);
const label = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/u);
const kind = z.enum(["endorsement", "cancellation"]);
const fact = z
  .object({
    number: label,
    carrier: label,
    line: label,
    kind,
    effectiveDate: z.iso.date(),
    reference: label,
    delta: currency.nullable(),
    source: z
      .object({ sha256: hash, message: position, transaction: position })
      .strict()
      .optional(),
  })
  .strict();
export type ChangeFact = z.infer<typeof fact>;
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
    ]),
    revision: z.number().int().positive().optional(),
    scheduleId: z.string().optional(),
    reinstatedOn: z.iso.date().optional(),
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
    duplicate: z.literal(true).optional(),
    matchedPolicyId: z.string().optional(),
    policyId: z.string().optional(),
    policyVersion: hash.optional(),
    policyCarrier: z.string().max(500).optional(),
    policyLine: z.string().max(500).optional(),
    accountId: z.string().optional(),
    recorded: event.optional(),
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
export const carrierBatch = z
  .object({
    sha256: hash,
    name: z.string().min(1).max(255),
    rows: z.array(result).min(1).max(changeLimit),
  })
  .strict();
export type CarrierBatch = z.infer<typeof carrierBatch>;

export function parseChanges(text: string): ChangeFact[] {
  const [header, ...rows] = readCsvRows(text);
  const paired = header?.join(",") === pairedHeader;
  const fields = (paired ? pairedHeader : changeHeader).split(",");
  if (
    !header ||
    fields.length !== header.length ||
    fields.some((f, i) => header[i] !== f)
  )
    throw new Error(
      "Use the change file template with the exact column order.",
    );
  if (!rows.length || rows.length > changeLimit)
    throw new Error(`Use 1 to ${changeLimit} changes per file.`);
  const seen = new Set<string>();
  let original: string | undefined;
  return rows.map((row, index) => {
    const problem = (message: string): never => {
      throw new Error(`Change ${index + 1} · ${message}`);
    };
    if (row.length !== fields.length) problem("Check the number of columns.");
    const [
      number,
      carrier,
      line,
      kind,
      effectiveDate,
      reference,
      money,
      sha256,
      m,
      t,
    ] = row;
    if (!money && kind === "endorsement")
      problem("Enter the signed premium change, including zero.");
    if (money && !/^[+-]?\d{1,10}(?:\.\d{1,2})?$/.test(money))
      problem("Use a signed amount with at most two decimals.");
    const [dollars, cents = ""] = money.replace(/^[+-]/, "").split(".");
    const delta = money
      ? (money.startsWith("-") ? -1 : 1) *
        (Number(dollars) * 100 + Number(cents.padEnd(2, "0")))
      : null;
    if (paired) {
      if (original && original !== sha256)
        problem("Use one AL3 original per file.");
      original = sha256;
      if (!/^[1-9]\d{0,2}$/.test(m) || !/^[1-9]\d{0,2}$/.test(t))
        problem("Enter a message and transaction starting at one.");
      const key = m + "/" + t;
      if (seen.has(key)) problem("Use each original transaction only once.");
      seen.add(key);
    }
    const parsed = fact.safeParse({
      number,
      carrier,
      line,
      kind,
      effectiveDate,
      reference,
      delta,
      ...(paired && {
        source: { sha256, message: Number(m), transaction: Number(t) },
      }),
    });
    if (!parsed.success)
      return problem(
        `Check ${parsed.error.issues[0]?.path.join(" ") || "the row"} against the template.`,
      );
    return parsed.data;
  });
}
