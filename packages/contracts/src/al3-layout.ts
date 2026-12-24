import { z } from "zod";
import { readGroups, type Al3Detail, type Al3Group } from "./al3-reader.js";
import {
  changeFact,
  changeKinds,
  changeLimit,
  formatChanges,
  isTerm,
  repeatedChanges,
  type ChangeFact,
} from "./carrier-changes.js";

// A layout says where each fact sits in a file. OpenAMS ships none: the
// positions belong to whoever is licensed to use the file's specification.
const text = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .regex(/^[^\u0000-\u001f\u007f‪-‮⁦-⁩]+$/u);
const dates = ["yyyymmdd", "yymmdd", "mmddyyyy", "mmddyy"] as const;
const amounts = ["cents", "dollars"] as const;
const located = z
  .object({
    /** The four-character group that holds the value. */
    group: z.string().regex(/^[0-9][A-Z0-9]{3}$/),
    /** One-based position of the first character within the group. */
    start: z.number().int().min(8).max(999),
    length: z.number().int().min(1).max(150),
    format: z.enum(["text", ...dates, ...amounts]).optional(),
    /** Where an amount's + or - sits. Unsigned amounts are positive. */
    sign: z.enum(["leading", "trailing"]).optional(),
    /** Codes in the file and the value each one stands for. */
    map: z.record(z.string().min(1).max(30), text).optional(),
  })
  .strict()
  .refine((f) => f.start + f.length - 1 <= 999, "Stay within the group.")
  .refine(
    (f) => !f.map || Object.keys(f.map).length <= 300,
    "Use at most 300 codes.",
  );
const fixed = z.object({ value: text }).strict();
const field = z.union([fixed, located]);
type Located = z.infer<typeof located>;
type Field = z.infer<typeof field>;

const isDate = (f?: Located) =>
  !f || (dates as readonly string[]).includes(f.format ?? "");
const isAmount = (f?: Located) =>
  !f || (amounts as readonly string[]).includes(f.format ?? "");
export const al3Layout = z
  .object({
    name: z.string().trim().min(1).max(80),
    fields: z
      .object({
        kind: located,
        effectiveDate: located,
        carrier: field,
        line: field,
        reference: field.optional(),
        delta: located.optional(),
        expirationDate: located.optional(),
        premium: located.optional(),
        priorNumber: located.optional(),
      })
      .strict(),
  })
  .strict()
  .superRefine(({ fields: f }, ctx) => {
    const problem = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: ["fields", path], message });
    const kinds = Object.values(f.kind.map ?? {});
    if (
      !kinds.length ||
      kinds.some((k) => !(changeKinds as readonly string[]).includes(k))
    )
      problem(
        "kind",
        `Map each transaction code to ${changeKinds.join(", ")}. Leave out codes this layout does not read.`,
      );
    if (!isDate(f.effectiveDate) || !isDate(f.expirationDate))
      problem("effectiveDate", `Give each date one of: ${dates.join(", ")}.`);
    if (!isAmount(f.delta) || !isAmount(f.premium))
      problem("delta", `Give each amount one of: ${amounts.join(", ")}.`);
  });
export type Al3Layout = z.infer<typeof al3Layout>;

export type Al3Reading = {
  message: number;
  transaction: number;
  number: string | null;
  /** The transaction code as it appears in the file. */
  type: string | null;
  /** The change, when every part of it could be read. */
  fact: ChangeFact | null;
  problems: string[];
};

const calendar = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
    ? date.toISOString().slice(0, 10)
    : null;
};
function date(raw: string, format: string) {
  if (!/^\d+$/.test(raw) || raw.length !== format.length) return null;
  const part = (token: string) => {
    const at = format.indexOf(token);
    return Number(raw.slice(at, at + token.length));
  };
  // Two-digit years below 70 fall in this century.
  const year = format.includes("yyyy")
    ? part("yyyy")
    : part("yy") + (part("yy") < 70 ? 2000 : 1900);
  return calendar(year, part("mm"), part("dd"));
}
function amount(raw: string, spec: Located) {
  let digits = raw,
    negative = false;
  const mark = spec.sign === "leading" ? raw[0] : raw.at(-1);
  if (spec.sign && (mark === "+" || mark === "-")) {
    negative = mark === "-";
    digits = (spec.sign === "leading" ? raw.slice(1) : raw.slice(0, -1)).trim();
  }
  const whole = spec.format === "cents";
  if (!(whole ? /^\d{1,13}$/ : /^\d{1,11}(\.\d{1,2})?$/).test(digits))
    return null;
  const [dollars, part = ""] = digits.split(".");
  const cents = whole
    ? Number(digits)
    : Number(dollars) * 100 + Number(part.padEnd(2, "0"));
  return negative && cents ? -cents : cents;
}

/** One value, or the reason it could not be read. An empty field is null. */
function take(row: Al3Detail, spec: Field, label: string) {
  if ("value" in spec) return { value: spec.value };
  const own = row.groups.filter((g: Al3Group) => g.code === spec.group);
  const found = own.length ? own : row.header.filter((g) => g.code === spec.group);
  if (!found.length) return { problem: `No ${spec.group} group for the ${label}.` };
  if (found.length > 1)
    return { problem: `More than one ${spec.group} group for the ${label}.` };
  if (found[0].damaged)
    return {
      problem: `The ${spec.group} group has a character that can't be read, so the ${label} is not used.`,
    };
  const piece = found[0].text.slice(spec.start - 1, spec.start - 1 + spec.length);
  if (piece.length < spec.length)
    return { problem: `The ${spec.group} group is too short for the ${label}.` };
  const raw = piece.replaceAll("?", " ").trim();
  if (!raw) return { value: null };
  if (spec.map) {
    const mapped = Object.hasOwn(spec.map, raw) ? spec.map[raw] : undefined;
    return mapped === undefined
      ? { code: raw, problem: `The layout has no ${label} for code ${raw}.` }
      : { code: raw, value: mapped };
  }
  return { value: raw };
}

/**
 * Reads each transaction's change with an agency's layout. A transaction
 * yields a change only when every part reads cleanly. Nothing is guessed.
 */
export function readChanges(
  bytes: Uint8Array,
  input: Al3Layout,
  sha256: string,
): Al3Reading[] {
  const { fields } = al3Layout.parse(input);
  return readGroups(bytes).map((row) => {
    const problems: string[] = [];
    const reading: Al3Reading = {
      message: row.message,
      transaction: row.transaction,
      number: row.number,
      type: null,
      fact: null,
      problems,
    };
    if (row.lost || !row.number) {
      problems.push(row.lost ?? row.issue ?? "No supported policy number.");
      return reading;
    }
    const kind = take(row, fields.kind, "transaction type");
    reading.type = ("code" in kind ? kind.code : null) ?? null;
    if (kind.value == null) {
      problems.push(
        reading.type
          ? `Transaction type ${reading.type} is not read by this layout. Handle it from the original.`
          : (kind.problem ?? "No transaction type."),
      );
      return reading;
    }
    // A renewal and new business both describe a whole term.
    const renewal = isTerm(kind.value);
    const read = (spec: Field | undefined, label: string, required: boolean) => {
      if (!spec) {
        if (required) problems.push(`The layout has no ${label}.`);
        return null;
      }
      const result = take(row, spec, label);
      if (result.problem) problems.push(result.problem);
      else if (result.value == null && required)
        problems.push(`The ${label} is blank.`);
      return result.value ?? null;
    };
    const dated = (spec: Located | undefined, label: string, required: boolean) => {
      const raw = read(spec, label, required);
      if (raw == null || !spec) return null;
      const value = date(raw, spec.format ?? "");
      if (!value) problems.push(`The ${label} is not a valid date.`);
      return value;
    };
    const money = (spec: Located | undefined, label: string, required: boolean) => {
      const raw = read(spec, label, required);
      if (raw == null || !spec) return null;
      const value = amount(raw, spec);
      if (value === null) problems.push(`The ${label} is not a valid amount.`);
      return value;
    };
    const effectiveDate = dated(fields.effectiveDate, "effective date", true);
    const carrier = read(fields.carrier, "carrier", true);
    const line = read(fields.line, "line", true);
    const reference =
      read(fields.reference, "reference", false) ??
      // Without a reference in the file, the type and date identify the change.
      `${reading.type ?? kind.value} ${effectiveDate}`;
    const delta = renewal
      ? null
      : money(fields.delta, "premium change", kind.value === "endorsement");
    const expirationDate = renewal
      ? dated(fields.expirationDate, "expiration date", true)
      : null;
    const premium = renewal ? money(fields.premium, "term premium", true) : null;
    const prior =
      kind.value === "renewal"
        ? read(fields.priorNumber, "prior policy number", false)
        : null;
    if (premium !== null && premium < 0)
      problems.push("The term premium is negative.");
    if (renewal && effectiveDate && expirationDate && expirationDate <= effectiveDate)
      problems.push("The expiration date does not follow the effective date.");
    if ([carrier, line, reference, prior].some((v) => v && /^[+=@-]/.test(v)))
      problems.push("A text value starts with a formula character.");
    if (problems.length) return reading;
    const parsed = changeFact.safeParse({
      number: row.number,
      carrier,
      line,
      kind: kind.value,
      effectiveDate,
      reference,
      delta,
      ...(renewal && {
        expirationDate,
        premium,
        ...(prior && prior !== row.number && { priorNumber: prior }),
      }),
      source: { sha256, message: row.message, transaction: row.transaction },
    });
    if (parsed.success) reading.fact = parsed.data;
    else
      problems.push(
        `The ${parsed.error.issues[0]?.path.join(" ") || "change"} could not be used.`,
      );
    return reading;
  });
}

/**
 * The change files to save from a reading: every transaction that read
 * cleanly, in file order, split so each file stays within the row limit. The
 * same reading always yields the same files, so saving twice adds nothing.
 */
export function changeFiles(sha256: string, rows: Al3Reading[]) {
  const facts = rows.flatMap((row) => (row.fact ? [row.fact] : []));
  const repeated = facts.length > changeLimit ? repeatedChanges(facts) : undefined;
  const files: { name: string; csv: string; changes: number }[] = [];
  for (let at = 0; at < facts.length; at += changeLimit) {
    const part = facts.slice(at, at + changeLimit);
    files.push({
      name: `Read-${sha256.slice(0, 10)}-${files.length + 1}.changes.csv`,
      csv: formatChanges(part.map((fact) =>
        repeated?.has(fact) ? { ...fact, repeated: true } : fact,
      )),
      changes: part.length,
    });
  }
  return files;
}
