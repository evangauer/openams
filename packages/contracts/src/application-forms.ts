import { z } from "zod";
import {
  fieldText,
  requestSources,
  requestValues,
  sourceName,
  type FormContents,
  type FormSource,
} from "./form-sources.js";
import type { AmsData } from "./index.js";

// Agency mappings are pinned to the ordered field list of one PDF edition.
// Never infer a risk answer, signature or checkbox from a similar field name.
export const applicationSources = {
  manual: "Manual entry",
  skip: "Leave blank",
  agency: "Agency name",
  agencyPhone: "Agency phone",
  agencyEmail: "Agency email",
  applicant: "Legal name or account name",
  tradeName: "Trade name",
  phone: "Applicant phone",
  email: "Applicant email",
  website: "Website",
  address: "Full mailing address",
  street: "Mailing address line 1",
  street2: "Mailing address line 2",
  city: "City",
  state: "State",
  zip: "Postal code",
  industry: "Industry",
  naics: "NAICS code",
  line: "Line of business",
  effective: "Requested effective date (MM/DD/YYYY)",
  coverage: "Requested coverage and limits",
  operations: "Business operations",
} as const;
type AccountSource = keyof typeof applicationSources;
const groups: Partial<Record<AccountSource, string>> = {
  agency: "Agency",
  agencyPhone: "Agency",
  agencyEmail: "Agency",
  line: "Request",
  effective: "Request",
  coverage: "Request",
  operations: "Request",
};
/** Everything an application field can be filled from, besides a person. */
export const applicationSourceList: readonly FormSource[] = [
  ...Object.entries(applicationSources)
    .filter(([key]) => key !== "manual" && key !== "skip")
    .map(([key, label]) => ({
      key,
      group: groups[key as AccountSource] ?? "Applicant",
      label,
    })),
  ...requestSources,
];
const sourceLabels = new Map<string, string>([
  ...Object.entries(applicationSources),
  ...requestSources.map((source): [string, string] => [
    source.key,
    sourceName(source),
  ]),
]);
export const applicationSourceLabel = (key: string) =>
  sourceLabels.get(key) ?? key;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const applicationNumber = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    /^(?:[0-9]{1,5}(?:[- ][A-Z0-9]{1,6})?|TEST)$/,
    "Enter the form number, or TEST for a practice PDF.",
  );
export const applicationEdition = z
  .string()
  .trim()
  .regex(
    /^[\w ./()-]{1,48}$/,
    "Enter the printed edition, using up to 48 characters.",
  );
export const applicationMapping = z
  .object({
    source: z
      .string()
      .max(80)
      .refine((key) => sourceLabels.has(key), "Choose a listed source."),
    required: z.boolean(),
    label: z.string().trim().max(100).optional(),
  })
  .strict();
export type ApplicationMapping = z.infer<typeof applicationMapping>;
export const applicationApproval = z
  .object({
    authorization: z.string().trim().min(1).max(200),
    confirmed: z.literal(true),
    mapping: z.array(applicationMapping).min(1).max(700),
  })
  .strict();
export const applicationTemplate = z
  .object({
    number: applicationNumber,
    edition: applicationEdition,
    storageKey: z.string().min(1).max(500),
    sha256: hash,
    bytes: z
      .number()
      .int()
      .positive()
      .max(5 * 1024 * 1024),
    requestFingerprint: hash,
    fields: z
      .array(
        z
          .object({
            key: z.string().min(1).max(250),
            page: z.number().int().positive(),
            checkbox: z.boolean().optional(),
            multiline: z.boolean().optional(),
            required: z.boolean().optional(),
            limit: z.number().int().positive().max(4000).optional(),
            protected: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(700),
    approval: applicationApproval
      .extend({ by: id, at: z.string().datetime() })
      .nullable()
      .default(null),
    revokedAt: z.string().datetime().nullable().default(null),
    revocationReason: z.string().trim().max(500).default(""),
  })
  .strict();
export type ApplicationTemplate = z.infer<typeof applicationTemplate>;
export const applicationDraft = z
  .object({
    templateId: id,
    templateVersion: hash,
    // Sparse overrides by index. Dotted PDF keys are never database property paths.
    overrides: z.record(
      z.string().regex(/^(?:0|[1-9][0-9]{0,2})$/),
      z.union([z.string().max(4000), z.boolean()]),
    ),
  })
  .strict();
export type ApplicationDraft = z.infer<typeof applicationDraft>;
export const applicationOrigin = z
  .object({ templateId: id, templateVersion: hash, sourceHash: hash })
  .strict();

export function applicationTitle(
  t: Pick<ApplicationTemplate, "number" | "edition">,
) {
  return `${t.number === "TEST" ? "Practice form" : "ACORD " + t.number} · ${t.edition}`;
}
export function checkMapping(
  template: ApplicationTemplate,
  mapping: ApplicationMapping[],
) {
  if (mapping.length !== template.fields.length)
    return "Review every field in this edition.";
  for (const [i, f] of template.fields.entries()) {
    const m = mapping[i];
    if (f.protected && m.source !== "skip")
      return "Signature fields must stay blank.";
    if (f.checkbox && m.source !== "manual" && m.source !== "skip")
      return "Review checkboxes manually.";
    if (
      (m.required && m.source === "skip") ||
      (f.required && !f.protected && !m.required)
    )
      return "Required PDF fields cannot be skipped.";
  }
}

export function applicationValues(
  account: AmsData<"accounts">,
  workspace: AmsData<"workspace"> | undefined,
  agency: string,
  deal: AmsData<"opportunities">,
  on?: FormContents,
): Record<string, string> {
  const a = account.address;
  const date = deal.preparation?.effectiveDate?.split("-");
  const base: Record<AccountSource, string> = {
    manual: "",
    skip: "",
    agency: workspace?.name || agency,
    agencyPhone: workspace?.phone || "",
    agencyEmail: workspace?.email || "",
    applicant: account.legalName || account.name,
    tradeName: account.dba,
    phone: account.phone,
    email: account.email,
    website: account.website,
    address: [
      a.line1,
      a.line2,
      a.city,
      [a.state, a.postalCode].filter(Boolean).join(" "),
    ]
      .filter(Boolean)
      .join(", "),
    street: a.line1,
    street2: a.line2,
    city: a.city,
    state: a.state,
    zip: a.postalCode,
    industry: account.industry,
    naics: account.naics,
    line: deal.line,
    effective: date ? `${date[1]}/${date[2]}/${date[0]}` : "",
    coverage: deal.requestedCoverage,
    operations: deal.preparation?.operations || "",
  };
  return on ? { ...requestValues(deal.line, on), ...base } : base;
}

export function applicationRows(
  template: ApplicationTemplate,
  values: ReturnType<typeof applicationValues>,
  overrides: ApplicationDraft["overrides"],
) {
  return template.fields.map((f, i) => {
    const map = template.approval!.mapping[i];
    const custom = Object.hasOwn(overrides, i);
    const value = custom
      ? overrides[i]
      : f.checkbox
        ? false
        : fieldText(values[map.source] ?? "", f.multiline);
    const filled = typeof value === "string" ? Boolean(value.trim()) : value;
    const problem =
      map.source === "skip" && custom
        ? "This field must stay blank."
        : f.checkbox
          ? typeof value !== "boolean"
            ? "Use a checkbox value."
            : ""
          : typeof value !== "string"
            ? "Enter text."
            : value.length > (f.limit || 4000)
              ? "Shorten this answer."
              : !f.multiline && /[\r\n]/.test(value)
                ? "Enter one line."
                : "";
    return {
      index: i,
      field: f,
      label: map.label || f.key,
      map,
      value,
      custom,
      filled,
      problem,
      // An explicit "leave unchecked" is different from an unanswered question.
      missing: map.required && (f.checkbox ? !custom : !filled),
    };
  });
}
