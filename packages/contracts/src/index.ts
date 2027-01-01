import { z } from "zod";
import {
  applicationTemplate,
  applicationDraft,
  applicationOrigin,
} from "./application-forms.js";
export * from "./application-forms.js";
import { AmsFormSchema, AmsFormSubmissionSchema } from "./forms.js";
export * from "./forms.js";
export * from "./form-catalog.js";
export * from "./portal.js";
export type { AmsMailboxProvider, AmsMailboxMessageStatus, AmsMailboxError, AmsMailbox, AmsIncomingMessage, AmsMailboxList, AmsMailboxFolderPage } from "./mailbox.js";
export * from "./outgoing-mail.js";

export * from "./csv.js";
export * from "./carrier-work.js";
import { carrierWork } from "./carrier-work.js";
export * from "./carrier-changes.js";
export * from "./carrier-recording.js";
export * from "./carrier-documents.js";
export * from "./al3-layout.js";
export * from "./pipeline-report.js";
export * from "./carriers.js";
export * from "./policy-identity.js";
export * from "./accounting.js";
import {
  AMS_INTEREST_TYPES,
  contentsProblem,
  type AmsInterestType,
} from "./policy-contents.js";
export * from "./policy-contents.js";
import { isCertificateSource } from "./form-sources.js";
export * from "./form-sources.js";
export * from "./holder-wording.js";
import type { SearchSegment } from "./search.js";
export * from "./search.js";
import { AmsCarrierSchema } from "./carriers.js";
import { transactionLimit } from "./al3-reader.js";
import { carrierBatch, downloadRules } from "./carrier-changes.js";

export const AMS_SCHEMA_VERSION = 1;
export const AmsTimeZone = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((timeZone) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
      return true;
    } catch {
      return false;
    }
  }, "Choose a valid agency calendar time zone.");
export function amsCalendarDate(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) =>
    parts.find((value) => value.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export const AmsId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const AmsText = z.string().trim().min(1).max(500);
export const AmsDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T12:00:00.000Z`);
    return (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  }, "Use a valid calendar date.");
export const AmsCents = z.number().int().safe().min(0).max(1_000_000_000_00);
export const AmsSignedCents = z
  .number()
  .int()
  .safe()
  .min(-1_000_000_000_00)
  .max(1_000_000_000_00);
const optionalText = z.string().trim().max(500).default("");
const note = z.string().trim().max(10_000).default("");
const reference = AmsId.nullable().default(null);
/** Source attribution is separate from the authenticated local audit history. */
export const AmsImportOriginSchema = z
  .object({
    source: z.string().trim().min(1).max(80),
    externalId: AmsText,
    sourceCreatedAt: z
      .string()
      .datetime({ offset: true })
      .nullable()
      .default(null),
    sourceAuthor: optionalText,
  })
  .strict();
const importOrigin = AmsImportOriginSchema.nullable().default(null);
export const AmsAddressSchema = z
  .object({
    line1: optionalText,
    line2: optionalText,
    city: optionalText,
    state: z.string().max(2).default(""),
    postalCode: z.string().max(20).default(""),
    country: z.string().max(2).default("US"),
  })
  .strict();
export const AmsRoleSchema = z.enum([
  "admin",
  "manager",
  "member",
  "accountant",
  "viewer",
]);
export type AmsRole = z.infer<typeof AmsRoleSchema>;
/**
 * One agency's rule for a connected app (docs/connected-apps.md), set by an outside
 * system through external access control. It can move the app or narrow the roles
 * registered for it in AMS_APPS, never widen them; an empty role list turns it off.
 */
export const ConnectedAppAccessRuleSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
    position: z.number().int().min(1).max(128).optional(),
    roles: z.array(AmsRoleSchema).max(5).refine((roles) => new Set(roles).size === roles.length, "Roles must be unique."),
  })
  .strict();
export type ConnectedAppAccessRule = z.infer<typeof ConnectedAppAccessRuleSchema>;
export const ConnectedAppAccessRulesSchema = z
  .array(ConnectedAppAccessRuleSchema)
  .max(8)
  .refine((rules) => new Set(rules.map((rule) => rule.id)).size === rules.length, "App ids must be unique.");
export const AmsMemberSchema = z.object({
  id: AmsId,
  name: AmsText,
  email: z.string().email(),
  role: AmsRoleSchema,
  active: z.boolean(),
  assignmentStatus: z.enum(["removed", "unavailable"]).optional(),
});
export type AmsMember = z.infer<typeof AmsMemberSchema>;
/** Account-owned entity identities stay stable across renames and consolidation. */
export const AmsInsuredEntitySchema = z
  .object({
    id: AmsId,
    name: AmsText,
    dba: optionalText,
    type: z
      .enum([
        "corporation",
        "llc",
        "partnership",
        "sole_proprietor",
        "individual",
        "trust",
        "other",
      ])
      .default("other"),
    address: AmsAddressSchema.prefault({}),
    inactive: z.boolean().default(false),
    notes: note,
  })
  .strict();
export const AmsAccountRelationshipSchema = z
  .object({
    accountId: AmsId,
    type: z.enum(["parent", "subsidiary", "common_ownership", "related"]),
    notes: z.string().trim().max(1000).default(""),
  })
  .strict();
export const AmsCustomFieldSchema = z
  .object({
    id: AmsId,
    label: z.string().trim().min(1).max(80),
    type: z.enum(["text", "number", "date", "boolean"]),
    value: z.union([
      z.string().trim().max(2000),
      z.number().finite(),
      z.boolean(),
    ]),
  })
  .strict()
  .superRefine((field, ctx) => {
    const valid =
      field.type === "number"
        ? typeof field.value === "number"
        : field.type === "boolean"
          ? typeof field.value === "boolean"
          : typeof field.value === "string" &&
            (field.type !== "date" || AmsDate.safeParse(field.value).success);
    if (!valid)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: "Use a value that matches the field type.",
      });
  });
export const AmsAccountSchema = z
  .object({
    name: AmsText,
    legalName: optionalText,
    dba: optionalText,
    type: z.enum(["business", "person"]).default("business"),
    status: z
      .enum(["prospect", "active", "inactive", "archived"])
      .default("prospect"),
    // Historical clients accepted free-form email text. Preserve it on reads;
    // the command service requires a valid address on new saves.
    industry: optionalText,
    naics: z.string().max(10).default(""),
    email: z.string().max(254).default(""),
    phone: z.string().max(40).default(""),
    website: z.union([z.string().url().max(500), z.literal("")]).default(""),
    address: AmsAddressSchema.prefault({}),
    producerId: reference,
    serviceOwnerId: reference,
    source: optionalText,
    externalId: optionalText,
    leadIds: z.array(AmsId).max(1000).default([]),
    insuredEntities: z.array(AmsInsuredEntitySchema).max(100).default([]),
    relationships: z.array(AmsAccountRelationshipSchema).max(50).default([]),
    customFields: z.array(AmsCustomFieldSchema).max(50).default([]),
    // Managed only by account.consolidate / account.undoConsolidation.
    consolidatedAccountIds: z.array(AmsId).max(20).default([]),
    consolidation: z
      .object({
        targetId: AmsId,
        at: z.string().datetime(),
        by: AmsId,
        targetEpoch: z.number().int().safe().positive(),
        targetVersion: z.string().regex(/^[a-f0-9]{64}$/),
        sourceProfileDigest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .nullable()
      .default(null),
    tags: z.array(z.string().trim().min(1).max(50)).max(25).default([]),
    notes: note,
  })
  .strict();
export const AmsContactSchema = z
  .object({
    importOrigin,
    accountId: AmsId,
    name: AmsText,
    title: optionalText,
    email: z.union([z.string().email().max(254), z.literal("")]).default(""),
    phone: z.string().max(40).default(""),
    mobile: z.string().max(40).default(""),
    primary: z.boolean().default(false),
    address: AmsAddressSchema.prefault({}),
    notes: note,
  })
  .strict();
// Unit occupants belong to the account, outside the facts shared with policy items.
export const MAX_RENT_UNITS = 250;
export const AmsRentUnitSchema = z
  .object({
    unit: z.string().trim().min(1, "Enter a unit number or name.").max(60),
    use: z.enum(["residential", "commercial", "vacant", "other"]),
    tenant: z.string().trim().max(150).default(""),
    squareFeet: z.number().int().positive().max(1_000_000_000).optional(),
    monthlyRentCents: AmsCents.optional(),
    leaseStart: AmsDate.optional(),
    leaseEnd: AmsDate.optional(),
  })
  .strict()
  .refine(
    (row) => !row.leaseStart || !row.leaseEnd || row.leaseStart <= row.leaseEnd,
    "Lease end must be on or after lease start.",
  )
  .refine(
    (row) => row.use !== "vacant" ||
      !(row.tenant || row.monthlyRentCents || row.leaseStart || row.leaseEnd),
    "Clear the tenant, rent and lease dates for a vacant unit.",
  );
export type AmsRentUnit = z.infer<typeof AmsRentUnitSchema>;
const updateYear = z.number().int().min(1000).max(9999).optional();
export const AmsBuildingScheduleSchema = z
  .object({
    stories: z.number().int().min(1).max(1000).optional(),
    units: z.number().int().min(1).max(1_000_000).optional(),
    annualRentCents: AmsCents.optional(),
    wiringYear: updateYear,
    plumbingYear: updateYear,
    heatingYear: updateYear,
    rentRoll: z.array(AmsRentUnitSchema).max(MAX_RENT_UNITS).default([]),
  })
  .strict()
  .superRefine(({ rentRoll }, ctx) => {
    const seen = new Set<string>();
    rentRoll.forEach(({ unit }, index) => {
      const key = unit.toLowerCase();
      if (seen.has(key)) ctx.addIssue({
        code: "custom",
        path: ["rentRoll", index, "unit"],
        message: "Use each unit number or name only once per building.",
      });
      seen.add(key);
    });
  });
export type AmsBuildingSchedule = z.infer<typeof AmsBuildingScheduleSchema>;
export const AmsExposureSchema = z
  .object({
    importOrigin,
    accountId: AmsId,
    kind: z.enum([
      "location",
      "building",
      "vehicle",
      "driver",
      "payroll",
      "equipment",
      "operations",
    ]),
    name: AmsText,
    address: AmsAddressSchema.prefault({}),
    description: note,
    buildingSchedule: AmsBuildingScheduleSchema.nullish(),
    values: z
      .record(
        z.string().max(100),
        z.union([z.string().max(1000), z.number().finite(), z.boolean()]),
      )
      .default({}),
  })
  .strict()
  .refine(
    (value) => Object.keys(value.values).length <= 50,
    "At most 50 exposure facts.",
  )
  .refine(
    (record) => !record.buildingSchedule || record.kind === "building",
    "Only buildings can have a property schedule or rent roll.",
  );
/** The policy's items a coverage or interest is for. Missing: the whole policy. */
const appliesTo = z.array(AmsId).min(1).max(200).optional();
export const AmsCoverageSchema = z
  .object({
    name: AmsText,
    limit: optionalText,
    deductible: optionalText,
    notes: z.string().max(2000).default(""),
    /** Its part of the term premium, where the carrier itemizes it. */
    premiumCents: AmsCents.optional(),
    exposureIds: appliesTo,
  })
  .strict();
/** Someone besides the insured with an interest in the policy or something on it. */
export const AmsPolicyInterestSchema = z
  .object({
    id: AmsId,
    type: z.enum(
      Object.keys(AMS_INTEREST_TYPES) as [
        AmsInterestType,
        ...AmsInterestType[],
      ],
    ),
    name: AmsText,
    address: AmsAddressSchema.prefault({}),
    email: z
      .union([z.string().trim().email().max(254), z.literal("")])
      .default(""),
    /** Their loan, lease or contract number. */
    reference: optionalText,
    exposureIds: appliesTo,
  })
  .strict();
/** A form or endorsement the carrier lists as part of the policy. */
export const AmsPolicyFormSchema = z
  .object({
    number: AmsText,
    edition: z.string().trim().max(40).default(""),
    title: optionalText,
  })
  .strict();
/** One thing or person saved together with the policy that lists it. */
export const AmsPolicyItemSchema = z
  .object({
    id: AmsId,
    /** The version being changed. Missing: the item is new. */
    expectedVersion: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    kind: AmsExposureSchema.shape.kind,
    name: AmsExposureSchema.shape.name,
    address: AmsExposureSchema.shape.address,
    description: AmsExposureSchema.shape.description,
    values: AmsExposureSchema.shape.values,
  })
  .strict();
export type AmsPolicyItem = z.infer<typeof AmsPolicyItemSchema>;
/** Carrier-confirmed reinstatement; retains the preceding cancellation evidence. */
export const AmsReinstatementSchema = z
  .object({
    cancellationDate: AmsDate,
    cancellationReason: AmsText,
    cancellationReference: AmsText,
    effectiveDate: AmsDate,
    sourceReference: AmsText,
    sourceDocumentId: reference,
    reason: AmsText,
    recordedAt: z.string().datetime(),
    recordedBy: AmsId,
    /** What the cancelled term's return premium was, before it was put back. */
    returnPremiumCents: AmsCents.optional(),
  })
  .strict();
const checkContents = (
  value: Parameters<typeof contentsProblem>[0],
  ctx: z.RefinementCtx,
) => {
  const message = contentsProblem(value);
  if (message) ctx.addIssue({ code: "custom", message });
};
export const AmsPolicySchema = z
  .object({
    accountId: AmsId,
    number: AmsText,
    line: AmsText,
    carrier: AmsText,
    carrierId: reference,
    carrierNaic: z.string().max(10).default(""),
    mga: optionalText,
    effectiveDate: AmsDate,
    expirationDate: AmsDate,
    status: z
      .enum(["draft", "active", "cancelled", "nonrenewed", "expired"])
      .default("draft"),
    billing: z.enum(["direct", "agency"]).default("direct"),
    premiumCents: AmsCents,
    taxCents: AmsCents.default(0),
    feeCents: AmsCents.default(0),
    commissionBps: z.number().int().min(0).max(10000).default(0),
    producerId: reference,
    previousPolicyId: reference,
    sourceDocumentId: reference,
    sourceReference: optionalText,
    coverages: z.array(AmsCoverageSchema).max(100).default([]),
    exposureIds: z.array(AmsId).max(200).default([]),
    interests: z.array(AmsPolicyInterestSchema).max(100).optional(),
    forms: z.array(AmsPolicyFormSchema).max(200).optional(),
    cancellationDate: AmsDate.nullable().default(null),
    cancellationReason: optionalText,
    /** Premium the carrier gives back for a cancelled term. Absent until it is known. */
    returnPremiumCents: AmsCents.optional(),
    reinstatements: z.array(AmsReinstatementSchema).max(100).default([]),
    nonrenewal: z
      .object({
        noticeDate: AmsDate,
        reason: AmsText,
        sourceReference: AmsText,
      })
      .strict()
      .nullable()
      .default(null),
    notes: note,
  })
  .strict()
  .refine(
    (value) => value.expirationDate > value.effectiveDate,
    "Expiration must follow the effective date.",
  )
  .superRefine(checkContents)
  .refine(
    (value) =>
      value.reinstatements.every(
        (event, index, events) =>
          event.cancellationDate >= value.effectiveDate &&
          event.effectiveDate >= event.cancellationDate &&
          event.effectiveDate < value.expirationDate &&
          (!index ||
            event.cancellationDate >= events[index - 1].effectiveDate) &&
          (!value.cancellationDate ||
            value.cancellationDate >= event.effectiveDate),
      ),
    "Reinstatements must follow their cancellations, remain within the term, and retain their order.",
  );
const issuedPolicy = AmsPolicySchema.shape;
/**
 * A policy the carrier has already issued, recorded in one step. Its account, producer
 * and the term it renews come from where it is recorded when they are known there.
 */
export const AmsIssuedPolicySchema = z
  .object({
    number: issuedPolicy.number,
    line: issuedPolicy.line,
    carrier: issuedPolicy.carrier,
    carrierId: issuedPolicy.carrierId,
    carrierNaic: issuedPolicy.carrierNaic,
    mga: issuedPolicy.mga,
    effectiveDate: issuedPolicy.effectiveDate,
    expirationDate: issuedPolicy.expirationDate,
    billing: issuedPolicy.billing,
    premiumCents: issuedPolicy.premiumCents,
    taxCents: issuedPolicy.taxCents,
    feeCents: issuedPolicy.feeCents,
    commissionBps: issuedPolicy.commissionBps,
    producerId: issuedPolicy.producerId,
    coverages: issuedPolicy.coverages,
    exposureIds: issuedPolicy.exposureIds,
    interests: issuedPolicy.interests,
    forms: issuedPolicy.forms,
    notes: issuedPolicy.notes,
    sourceDocumentId: issuedPolicy.sourceDocumentId,
    /** Where the carrier's confirmation is: declarations, a binder or an email. */
    sourceReference: AmsText,
  })
  .strict();
export type AmsIssuedPolicy = z.infer<typeof AmsIssuedPolicySchema>;
/** Recorded status as of a calendar date; does not determine carrier coverage. */
export function amsPolicyStatusAt(
  policy: z.infer<typeof AmsPolicySchema>,
  date: string,
) {
  if (policy.status === "draft") return "draft";
  if (policy.cancellationDate && policy.cancellationDate <= date)
    return "cancelled";
  if (
    policy.reinstatements?.some(
      (event) => date >= event.cancellationDate && date < event.effectiveDate,
    )
  )
    return "cancelled";
  if (date >= policy.expirationDate)
    return policy.nonrenewal || policy.status === "nonrenewed"
      ? "nonrenewed"
      : "expired";
  if (date < policy.effectiveDate) return "scheduled";
  if (policy.status === "cancelled" && !policy.cancellationDate)
    return "cancelled";
  return "active";
}
export const AmsEndorsementChangeSchema = z
  .object({
    effectiveDate: AmsDate,
    premiumDeltaCents: AmsSignedCents,
    // Each list replaces the policy's own. Missing: that one stays as it is.
    coverages: z.array(AmsCoverageSchema).max(100).optional(),
    exposureIds: z.array(AmsId).max(200).optional(),
    interests: issuedPolicy.interests,
    forms: issuedPolicy.forms,
    sourceReference: AmsText,
    sourceDocumentId: AmsId.nullable().optional(),
    notes: z.string().max(10000).optional(),
  })
  .strict();
export const AmsPolicyChangeSchema = z
  .object({
    serviceId: AmsId.optional(),
    accountId: AmsId,
    policyId: AmsId,
    name: AmsText,
    baseVersion: z.string().regex(/^[a-f0-9]{64}$/),
    change: AmsEndorsementChangeSchema,
    status: z.enum(["scheduled", "applied", "withdrawn"]).default("scheduled"),
    appliedAt: z.string().datetime().nullable().default(null),
    appliedBy: reference,
  })
  .strict();
export const AMS_OPEN_OPPORTUNITY_STAGES = [
  "received",
  "gathering",
  "ready",
  "submitted",
  "quoted",
  "presented",
] as const;
/** Why new business was lost, for reporting. The written reason stays on the record. */
export const AMS_LOSS_REASONS = {
  price: "Price",
  coverage: "Coverage or terms",
  incumbent: "Stayed with current agent or carrier",
  service: "Service or relationship",
  no_market: "No market would quote",
  no_response: "Client stopped responding",
  timing: "Timing",
  not_pursued: "Agency chose not to pursue",
  other: "Other",
} as const;
export const AmsLossReasonSchema = z.enum(
  Object.keys(AMS_LOSS_REASONS) as [AmsLossReason, ...AmsLossReason[]],
);
export type AmsLossReason = keyof typeof AMS_LOSS_REASONS;
export const AmsOpportunityFollowUpSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("expiration"),
      nextExpiration: AmsDate,
      leadDays: z.number().int().min(1).max(365),
    })
    .strict(),
  z.object({ mode: z.literal("manual"), dueDate: AmsDate }).strict(),
  z.object({ mode: z.literal("do_not_contact") }).strict(),
]);
export type AmsOpportunityFollowUp = z.infer<
  typeof AmsOpportunityFollowUpSchema
>;

/** Calendar days in the agency's time zone. Never backdate a new task. */
export function opportunityDueDate(
  plan: AmsOpportunityFollowUp,
  today: string,
) {
  if (plan.mode === "do_not_contact") return null;
  if (plan.mode === "manual") return plan.dueDate;
  const date = new Date(`${plan.nextExpiration}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - plan.leadDays);
  const due = date.toISOString().slice(0, 10);
  return due < today ? today : due;
}

const marketAction = {
  marketId: AmsId,
  note: z.string().trim().max(2000).default(""),
};
const externalAction = {
  ...marketAction,
  occurredOn: AmsDate,
  method: z.enum(["email", "phone", "portal", "other"]),
  contact: AmsText,
  confirmed: z.literal(true),
};
export const AmsMarketActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...marketAction,
      type: z.literal("schedule"),
      followUpOn: AmsDate,
    })
    .strict(),
  z
    .object({
      ...externalAction,
      type: z.literal("submission"),
      reference: optionalText,
      packetId: reference,
      followUpOn: AmsDate,
    })
    .strict(),
  z
    .object({
      ...externalAction,
      type: z.literal("follow_up"),
      followUpOn: AmsDate,
    })
    .strict(),
  z
    .object({
      ...externalAction,
      type: z.literal("quoted"),
      premiumCents: AmsCents,
      terms: z.string().trim().max(2000).default(""),
    })
    .strict(),
  z
    .object({
      ...externalAction,
      type: z.enum(["declined", "withdrawn"]),
      note: AmsText,
    })
    .strict(),
]);
export type AmsMarketAction = z.infer<typeof AmsMarketActionSchema>;

// Immutable evidence lives separately so the opportunity stays bounded.
export const AmsMarketActivitySchema = z
  .object({
    accountId: AmsId,
    opportunityId: AmsId,
    opportunityRevision: z.number().int().positive(),
    carrier: AmsText,
    action: AmsMarketActionSchema,
    packet: z
      .object({
        name: AmsText,
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        sourceRevision: z.number().int().positive(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const AmsMarketSubmissionSchema = z
  .object({
    id: AmsId,
    carrier: AmsText,
    status: z.enum(["planned", "submitted", "quoted", "declined", "withdrawn"]),
    submittedOn: AmsDate.nullable().default(null),
    tracking: z
      .object({
        activityId: AmsId,
        followUpOn: AmsDate.nullable(),
        lastContactOn: AmsDate,
      })
      .strict()
      .optional(),
    reference: optionalText,
    premiumCents: AmsCents.nullable().default(null),
    terms: z.string().trim().max(2000).default(""),
  })
  .strict()
  .superRefine((market, ctx) => {
    if ((market.status === "planned") !== (market.submittedOn === null))
      ctx.addIssue({
        code: "custom",
        message:
          "Record a submission date only for markets already approached.",
      });
    if (market.status === "quoted" && market.premiumCents === null)
      ctx.addIssue({
        code: "custom",
        message: "Enter the premium for each quote.",
      });
    if (
      ["planned", "submitted", "declined"].includes(market.status) &&
      market.premiumCents !== null
    )
      ctx.addIssue({
        code: "custom",
        message: "Record premiums on quotes only.",
      });
  });

export function availableMarketActions(
  status: z.infer<typeof AmsMarketSubmissionSchema>["status"],
): AmsMarketAction["type"][] {
  switch (status) {
    case "planned":
      return ["submission"];
    case "submitted":
      return ["schedule", "follow_up", "quoted", "declined", "withdrawn"];
    case "quoted":
      return ["quoted", "withdrawn"];
    default:
      return [];
  }
}

export const AmsSubmissionRequirementSchema = z
  .object({
    id: AmsId,
    label: AmsText,
    marketId: reference,
    dueDate: AmsDate.nullable().default(null),
    status: z
      .enum(["needed", "requested", "received", "waived"])
      .default("needed"),
    note: optionalText,
  })
  .strict()
  .refine((item) => item.status !== "waived" || item.note.length > 0, {
    message: "Explain why the requirement is waived.",
  });

export const AmsSubmissionPreparationSchema = z
  .object({
    effectiveDate: AmsDate.nullable().default(null),
    operations: note,
    answerKeys: z.array(AmsId).max(60).default([]),
    requirements: z.array(AmsSubmissionRequirementSchema).max(40).default([]),
    /** What to cover. A renewal without it asks for what the expiring policy covers. */
    contents: z
      .object({
        coverages: issuedPolicy.coverages,
        exposureIds: issuedPolicy.exposureIds,
        interests: z.array(AmsPolicyInterestSchema).max(100).default([]),
      })
      .strict()
      .superRefine(checkContents)
      .optional(),
  })
  .strict();
export type AmsSubmissionPreparation = z.infer<
  typeof AmsSubmissionPreparationSchema
>;

export function outstandingRequirements(
  preparation?: AmsSubmissionPreparation,
  marketId?: string | null,
) {
  return (preparation?.requirements || []).filter(
    (item) =>
      (!marketId || !item.marketId || item.marketId === marketId) &&
      (item.status === "needed" || item.status === "requested"),
  );
}

const submissionVersion = z.string().regex(/^[a-f0-9]{64}$/);
/** How many months a price covers. null: not said, so it is compared with nothing. */
const covered = z.number().int().min(1).max(60).nullable().default(null);
export const AmsSubmissionReviewSchema = z
  .object({
    expectedVersion: submissionVersion,
    selection: z.discriminatedUnion("type", [
      z
        .object({
          type: z.literal("form"),
          templateId: AmsId,
          templateVersion: submissionVersion,
        })
        .strict(),
      z
        .object({
          type: z.literal("application"),
          marketId: AmsId.nullable(),
          documentIds: z.array(AmsId).max(30),
        })
        .strict(),
      z
        .object({
          type: z.literal("comparison"),
          includeCurrentPremium: z.boolean(),
          /** Not used when the policy on file has the dates. */
          currentMonths: covered,
          /** Shows what the current carrier charges to renew, with these words beside it. */
          stay: z
            .object({
              /** Version of the offer's renewal or issued policy when these terms were chosen. */
              sourceVersion: submissionVersion,
              terms: z.string().trim().max(2000),
              /** Not used when the price on file has its dates. */
              months: covered,
            })
            .strict()
            .nullable()
            .default(null),
          options: z
            .array(
              z
                .object({
                  marketId: AmsId,
                  terms: z.string().trim().min(1).max(2000),
                  months: covered,
                })
                .strict(),
            )
            .max(30),
        })
        .strict()
        // A stay linked to a market is itself a selectable quote.
        .refine((choice) => !!choice.stay || choice.options.length > 0),
    ]),
  })
  .strict();
export type AmsSubmissionReview = z.infer<typeof AmsSubmissionReviewSchema>;
export const AmsPrepareSubmissionSchema = AmsSubmissionReviewSchema.extend({
  commandId: z.string().uuid(),
  reviewHash: submissionVersion,
  reviewed: z.literal(true),
});
export interface AmsSubmissionPreview {
  type: "application" | "comparison" | "form";
  formTitle?: string;
  agency: string;
  contact: string;
  applicant: string;
  line: string;
  year: number;
  market: string;
  sections: { heading: string; fields: { label: string; value: string }[] }[];
  /** jpegOf: the packet holds a JPEG copy of this HEIC photo. `bytes` is the photo's size. */
  attachments: { name: string; bytes: number; jpegOf?: string }[];
  /** `stay` marks the price of staying with the current carrier. It comes first. */
  options: {
    carrier: string;
    premiumCents: number;
    /** How long the price covers, in words. Empty when nobody said. */
    covers: string;
    terms: string;
    stay?: true;
  }[];
  currentPremiumCents: number | null;
  currentCovers: string;
  notice: string;
}
export interface AmsSubmissionReviewResult {
  formPdf?: string;
  preview: AmsSubmissionPreview;
  reviewHash: string;
}

const bindingText = z.string().trim().min(1).max(2000);
const bindingStamp = z
  .object({
    by: AmsId,
    at: z.string().datetime(),
  })
  .strict();
const selection = {
  marketId: AmsId,
  chosenBy: AmsText,
  decisionOn: AmsDate,
  authorization: AmsText,
  effectiveDate: AmsDate,
  expirationDate: AmsDate,
};
const condition = z
  .object({
    id: AmsId,
    label: AmsText,
    dueDate: AmsDate,
    dueBefore: z.enum(["request", "issue"]),
    status: z.enum(["open", "satisfied", "waived"]),
    evidence: z.string().trim().max(500),
  })
  .strict()
  .refine(
    (row) => (row.status === "open" ? !row.evidence : !!row.evidence),
    "Give the evidence or waiver reason for each resolved condition.",
  );
const plan = {
  reviewOn: AmsDate.nullable().default(null),
  recipient: z.string().trim().max(500),
  instructions: z.string().trim().max(2000),
  conditions: z
    .array(condition)
    .max(30)
    .refine(
      (rows) => new Set(rows.map((r) => r.id)).size === rows.length,
      "Give each condition a unique ID.",
    ),
};
const externalStep = {
  occurredOn: AmsDate,
  reference: AmsText,
  followUpOn: AmsDate,
};
const confirmationDetails = {
  ...externalStep,
  assessment: z.discriminatedUnion("status", [
    z.object({ status: z.literal("matches") }).strict(),
    z.object({ status: z.literal("review"), details: bindingText }).strict(),
  ]),
};
export const AmsBindingActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("select"),
      ...selection,
      confirmed: z.literal(true),
      proposal: z.discriminatedUnion("source", [
        z
          .object({ source: z.literal("comparison"), documentId: AmsId })
          .strict(),
        z
          .object({
            source: z.literal("external"),
            reference: AmsText,
            terms: bindingText,
          })
          .strict(),
      ]),
    })
    .strict(),
  z.object({ type: z.literal("plan"), ...plan }).strict(),
  z
    .object({
      type: z.literal("request"),
      ...externalStep,
      confirmed: z.literal(true),
    })
    .strict(),
  z
    .object({
      type: z.literal("confirm"),
      ...confirmationDetails,
      confirmed: z.literal(true),
    })
    .strict(),
  z
    .object({
      type: z.literal("reconcile"),
      policyId: AmsId.optional(),
      policyVersion: submissionVersion.optional(),
      /** The issued policy, when it is not in OpenAMS yet. */
      issued: AmsIssuedPolicySchema.optional(),
      reviewed: z.literal(true),
      review: bindingText,
      resolution: z.string().trim().max(2000),
    })
    .strict()
    .refine(
      (value) =>
        value.issued
          ? !value.policyId && !value.policyVersion
          : value.policyId && value.policyVersion,
      "Choose the issued term, or enter it.",
    ),
  z
    .object({
      type: z.literal("stop"),
      reason: bindingText,
      reference: optionalText,
      confirmed: z.literal(true),
    })
    .strict(),
]);
export type AmsBindingAction = z.infer<typeof AmsBindingActionSchema>;
/** A won opportunity and the policy it became, recorded together. */
export const AmsSaleSchema = z
  .object({
    /** The quote the client took, when it was tracked here. */
    marketId: AmsId.nullable().default(null),
    policy: AmsIssuedPolicySchema,
    confirmed: z.literal(true),
  })
  .strict();
export type AmsSale = z.input<typeof AmsSaleSchema>;

// Only the number and transaction position are read from the supported AL3
// layout. Everything else is an explicit transcription from the original.
export const AmsDownloadFactsSchema = z
  .object({
    carrier: optionalText,
    line: optionalText,
    effectiveDate: AmsDate.nullable(),
    expirationDate: AmsDate.nullable(),
    premiumCents: AmsCents.nullable(),
    taxCents: AmsCents.nullable(),
    feeCents: AmsCents.nullable(),
    coverage: z.enum(["unchecked", "matches", "different"]),
  })
  .strict();
export type AmsDownloadFacts = z.infer<typeof AmsDownloadFactsSchema>;
const downloadSource = {
  sha256: submissionVersion,
  message: z.number().int().min(1).max(transactionLimit),
  transaction: z.number().int().min(1).max(transactionLimit),
};
const downloadDecision = {
  policyId: AmsId,
  policyVersion: submissionVersion,
  status: z.enum(["held", "cleared", "released"]),
  followUpOn: AmsDate.nullable(),
};
export const AmsDownloadReviewInputSchema = z
  .object({
    ...downloadSource,
    ...downloadDecision,
    kind: z.enum(["renewal", "new_business"]),
    facts: AmsDownloadFactsSchema,
    review: bindingText,
    resolution: z.string().trim().max(2000),
    reviewed: z.literal(true),
  })
  .strict();
export type AmsDownloadReviewInput = z.infer<
  typeof AmsDownloadReviewInputSchema
>;
const downloadReview = AmsDownloadReviewInputSchema.extend({
  accountId: AmsId,
  opportunityId: AmsId,
  opportunityVersion: submissionVersion,
  policyRevision: z.number().int().positive(),
  policyStatus: z.enum(["draft", "active"]),
  quoteRevision: z.number().int().positive(),
  number: AmsText,
  differences: z.array(AmsText).max(20),
});
// The shared proposal exposes just the outcome and the term it applies to.
// Original file references and the comparison stay with the managers.
const downloadLink = bindingStamp.extend({
  ...downloadDecision,
  reviewId: AmsId,
  policyRevision: z.number().int().positive(),
  policyStatus: z.enum(["draft", "active"]),
});

const binding = z
  .object({
    ...selection,
    ...plan,
    download: downloadLink.optional(),
    selected: bindingStamp,
    quoteRevision: z.number().int().positive(),
    applicant: AmsText,
    line: AmsText,
    carrier: AmsText,
    premiumCents: AmsCents,
    quoteReference: optionalText,
    terms: bindingText,
    proposalReference: AmsText,
    comparison: z
      .object({
        documentId: AmsId,
        sha256: submissionVersion,
        sourceRevision: z.number().int().positive(),
      })
      .strict()
      .optional(),
    request: bindingStamp
      .extend({ ...externalStep, text: z.string().max(8000) })
      .optional(),
    confirmation: bindingStamp.extend(confirmationDetails).optional(),
    stopped: bindingStamp
      .extend({ reason: bindingText, reference: optionalText })
      .optional(),
    reconciliation: bindingStamp
      .extend({
        policyId: AmsId,
        policyVersion: submissionVersion,
        policyRevision: z.number().int().positive(),
        number: AmsText,
        carrier: AmsText,
        line: AmsText,
        premiumCents: AmsCents,
        taxCents: AmsCents,
        feeCents: AmsCents,
        effectiveDate: AmsDate,
        expirationDate: AmsDate,
        review: bindingText,
        resolution: z.string().trim().max(2000),
      })
      .optional(),
  })
  .strict();
export type AmsBinding = z.infer<typeof binding>;
export * from "./binding.js";
export * from "./quote-comparison.js";
export * from "./download-review.js";

// A renewal uses the existing submission, comparison and binding records.
// The expiring term is distinct from the issued term linked at a win.
export const AMS_RENEWAL_ITEMS = {
  renewal_exposures: "Updated exposures and operations",
  renewal_losses: "Loss runs and claims review",
} as const;
export const isRenewalItem = (id: string) =>
  Object.hasOwn(AMS_RENEWAL_ITEMS, id);
/** The next step a renewal review starts with, until someone writes another. */
export const FIRST_RENEWAL_STEP =
  "Review exposures, claims and outstanding service items";
const renewalSource = bindingStamp.extend({
  caseId: AmsId,
  policyId: AmsId,
  policyVersion: submissionVersion,
  policyRevision: z.number().int().positive(),
  lossDocumentId: reference,
});
const renewalPlacement = z
  .object({
    policyId: AmsId,
    opportunityId: AmsId,
    draftId: reference,
  })
  .strict();

const renewalItem = z
  .object({
    status: z.enum(["needed", "requested", "received", "waived"]),
    note: optionalText,
    dueDate: AmsDate.nullable().default(null),
  })
  .strict()
  .superRefine((item, ctx) => {
    if (item.status !== "needed" && !item.note)
      ctx.addIssue({
        code: "custom",
        message: "Enter the request, evidence or waiver reference.",
      });
    if (
      (item.status === "needed" || item.status === "requested") &&
      !item.dueDate
    )
      ctx.addIssue({
        code: "custom",
        message: "Give each outstanding item a due date.",
      });
  });
const renewalTerm = { policyId: AmsId, policyVersion: submissionVersion };
export const AmsRenewalMarketingSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("start"),
      ...renewalTerm,
      producerId: AmsId,
      dueDate: AmsDate,
      markets: z.array(AmsText).max(30),
    })
    .strict(),
  z
    .object({
      type: z.literal("review"),
      ...renewalTerm,
      opportunityVersion: submissionVersion,
      exposures: renewalItem,
      losses: renewalItem,
      lossDocumentId: reference,
      reviewed: z.literal(true),
    })
    .strict(),
  z
    .object({
      type: z.literal("draft"),
      ...renewalTerm,
      opportunityVersion: submissionVersion,
      number: AmsText,
      billing: z.enum(["agency", "direct"]),
      reviewed: z.literal(true),
    })
    .strict(),
  z
    .object({
      type: z.literal("finish"),
      reviewed: z.literal(true),
      terms: z
        .array(
          z
            .object({
              policyId: AmsId,
              policyVersion: submissionVersion.optional(),
              opportunityVersion: submissionVersion,
              replacementVersion: submissionVersion.nullable(),
            })
            .strict(),
        )
        .min(1)
        .max(100),
    })
    .strict(),
]);
export type AmsRenewalMarketing = z.infer<typeof AmsRenewalMarketingSchema>;
export const isRenewalClosed = (stage: string) =>
  ["renewed", "lost", "partial"].includes(stage);

export const AmsOpportunitySchema = z
  .object({
    renewal: renewalSource.optional(),
    accountId: AmsId,
    title: AmsText,
    line: AmsText,
    targetYear: z.number().int().min(1900).max(9999),
    producerId: AmsId,
    source: optionalText,
    currentCarrier: optionalText,
    currentPremiumCents: AmsCents.nullable().default(null),
    expirationDate: AmsDate.nullable().default(null),
    stage: z
      .enum([...AMS_OPEN_OPPORTUNITY_STAGES, "won", "lost"])
      .default("received"),
    requestedCoverage: note,
    missingInfo: note,
    notes: note,
    documentIds: z.array(AmsId).max(30).default([]),
    formSubmissionId: reference,
    previousOpportunityId: reference,
    preparation: AmsSubmissionPreparationSchema.optional(),
    applicationDrafts: z
      .array(applicationDraft)
      .max(20)
      .refine(
        (rows) => new Set(rows.map((r) => r.templateId)).size === rows.length,
        "Keep one draft for each form edition.",
      )
      .optional(),
    binding: binding.optional(),
    markets: z.array(AmsMarketSubmissionSchema).max(30).default([]),
    policyId: reference,
    outcomeReason: z.string().trim().max(2000).default(""),
    lossReason: AmsLossReasonSchema.nullable().default(null),
    closedAt: z.string().datetime().nullable().default(null),
    followUpTaskId: reference,
    followUp: AmsOpportunityFollowUpSchema.nullable().default(null),
  })
  .strict()
  .superRefine((opportunity, ctx) => {
    const { stage, markets } = opportunity;
    const prep = opportunity.preparation;
    if (prep) {
      if (
        new Set(prep.requirements.map((r) => r.id)).size !==
          prep.requirements.length ||
        new Set(prep.answerKeys).size !== prep.answerKeys.length
      )
        ctx.addIssue({
          code: "custom",
          message: "Select each requirement and intake answer once.",
        });
      if (
        prep.requirements.some(
          (r) => r.marketId && !markets.some((m) => m.id === r.marketId),
        )
      )
        ctx.addIssue({
          code: "custom",
          message:
            "Reassign outstanding requirements before removing a market.",
        });
      if (prep.answerKeys.length && !opportunity.formSubmissionId)
        ctx.addIssue({
          code: "custom",
          message: "Link a filed intake before selecting answers.",
        });
    }
    if (new Set(markets.map((m) => m.id)).size !== markets.length)
      ctx.addIssue({
        code: "custom",
        message: "Give each market submission a unique identity.",
      });
    if (stage === "submitted" && !markets.some((m) => m.submittedOn))
      ctx.addIssue({
        code: "custom",
        message: "Record at least one submission first.",
      });
    if (
      ["quoted", "presented"].includes(stage) &&
      !markets.some((m) => m.status === "quoted")
    )
      ctx.addIssue({
        code: "custom",
        message: "Add a current quote before recording this stage.",
      });
  });

export const DEFAULT_RENEWAL_INCREASE_BPS = 1500;
/** How long before a policy expires its renewal opens by itself, unless an agency changes it. */
export const DEFAULT_RENEWAL_LEAD_DAYS = 90;
/** The day a policy's renewal opens by itself, or null when the agency opens its own. */
export const renewalOpensOn = (expirationDate: string, leadDays: number) =>
  leadDays
    ? new Date(Date.parse(`${expirationDate}T00:00:00Z`) - leadDays * 86_400_000)
        .toISOString()
        .slice(0, 10)
    : null;
const renewalOffer = z.object({
  policyId: AmsId,
  policyVersion: AmsText,
  premiumCents: AmsCents.nullable(),
  effectiveDate: AmsDate.nullable(),
  expirationDate: AmsDate.nullable(),
  coverage: z.enum(["unknown", "matches", "changed"]),
  reference: AmsText,
  document: z.object({ id: AmsId, version: AmsText }).strict().nullable(),
  quote: z.object({ marketId: AmsId, version: AmsText }).strict().optional(),
}).strict();
export type RenewalOffer = z.infer<typeof renewalOffer>;
const reviewAssignment = z.object({
  ownerId: AmsId,
  dueDate: AmsDate,
  nextAction: AmsText,
}).strict();
const intakeSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("mail"), id: AmsId, version: AmsText }).strict(),
  z.object({ kind: z.literal("portal"), id: AmsId, version: z.number().int().positive() }).strict(),
]);
export type RenewalIntakeSource = z.infer<typeof intakeSource>;
const intakeLink = z.object({
  source: intakeSource,
  policyId: AmsId,
  clientMessageId: AmsId.optional(),
  // A manager's record that a conversation staff can no longer open was dealt with.
  // It covers one latest client message; a later reply needs review again.
  reconciled: z.object({
    at: z.string().datetime(),
    by: AmsId,
    clientMessageId: AmsId.nullable(),
  }).strict().optional(),
}).strict();
export type RenewalIntakeLink = z.infer<typeof intakeLink>;
export const AmsPremiumReviewSchema = z.discriminatedUnion("type", [
  reviewAssignment.extend({
    type: z.literal("intake"),
    source: intakeSource,
    policyId: AmsId,
    policyVersion: AmsText,
  }),
  reviewAssignment.extend({ type: z.literal("receive"), offer: renewalOffer }),
  reviewAssignment.extend({ type: z.literal("assign") }),
  z.object({ type: z.literal("accept") }).strict(),
  z.object({ type: z.literal("wait"), nextAction: AmsText, dueDate: AmsDate }).strict(),
  z.object({ type: z.literal("resolve"), nextAction: AmsText, dueDate: AmsDate }).strict(),
  z.object({ type: z.literal("reconcile") }).strict(),
]);
export type PremiumReviewInput = z.infer<typeof AmsPremiumReviewSchema>;
const premiumReview = z.object({
  taskId: AmsId,
  status: z.enum(["assigned", "accepted", "waiting", "reviewed"]),
  offers: z.array(renewalOffer).max(100),
  intake: z.array(intakeLink).max(100).optional(),
  history: z.array(z.object({
    type: z.enum(["intake", "receive", "duplicate", "assign", "accept", "wait", "resolve", "reconcile"]),
    source: intakeSource.optional(),
    at: z.string().datetime(),
    by: AmsId,
    ownerId: AmsId,
    reason: AmsText,
    dueDate: AmsDate,
    nextAction: AmsText,
  }).strict()).min(1).max(20),
}).strict();

const renewalAnswer = z.enum(["unknown", "yes", "no"]);
const renewalCheckIn = z.object({
  sideMessage: renewalAnswer,
  spreadsheet: renewalAnswer,
  previousSystem: renewalAnswer,
  reason: z.string().trim().max(500),
}).strict();
export const AmsRenewalCheckInSchema = renewalCheckIn.refine(
  (input) => (input.previousSystem === "yes") === Boolean(input.reason),
  "Give a reason only when the previous system was needed.",
);
/** What OpenAMS noted about one policy on a renewal by itself. */
const renewalFinding = z
  .object({
    policyId: AmsId,
    /** The term that follows it, once issued. */
    nextPolicyId: reference,
    /** A person has to look at it before the renewal is finished. */
    review: z.boolean(),
    text: AmsText,
  })
  .strict();
export const brokerWorkflowTitle = "Broker of record";
// Merging accounts keeps each dated plan. Prefer the policy's original
// plan, then the primary's, then surviving plans in consolidation order.
export function brokerPlanOrder(policyAccountId: string, primaryId: string, consolidatedIds: string[]) {
  return [...new Set([policyAccountId, primaryId, ...consolidatedIds])];
}

const brokerStatus = z.enum(["unknown", "not_requested", "not_needed", "ours", "sent", "signed", "submitted", "effective"]);
// A planning record can exist before the agency controls a policy. It never
// issues a term, submits a quote, changes a commission or closes a renewal.
export const AmsRenewalSheetSchema = z.object({
  accountId: AmsId,
  expirationDate: AmsDate,
  nextAction: z.string().trim().max(500).default(""),
  stepDone: z.boolean().default(false),
  ownerId: reference,
  dueDate: AmsDate.nullable().default(null),
  broker: z.string().trim().max(160).default(""),
  // A legacy sheet-wide status is not evidence for any individual policy.
  brokerStatus: brokerStatus.default("unknown"),
  brokerLetters: z.array(z.object({
    policyId: AmsId,
    status: brokerStatus,
  }).strict()).max(100).refine(
    rows => new Set(rows.map(r => r.policyId)).size === rows.length,
    "Keep one broker letter status per policy.",
  ).optional(),
  split: z.string().trim().max(160).default(""),
  markets: z.array(z.object({
    carrier: z.string().trim().min(1).max(160),
    access: z.string().trim().max(160),
    status: z.enum(["planned", "need_access", "submitted", "quoted", "declined"]),
    premiumCents: AmsCents.nullable(),
    followUp: z.string().trim().max(500),
    followUpDate: AmsDate.nullable(),
    declineReason: z.string().trim().max(500),
  }).strict()).max(50).default([]),
  items: z.array(z.object({
    title: z.string().trim().min(1).max(200),
    from: z.enum(["client", "carrier", "agency"]),
    received: z.boolean(),
    documentId: AmsId.optional(),
  }).strict()).max(100).default([]),
}).strict();

export const AmsRenewalSchema = z
  .object({
    findings: z.array(renewalFinding).max(100).optional(),
    // Missing times on existing cases are unknown. Null means still unassigned.
    firstAssignedAt: z.string().datetime().nullable().optional(),
    firstOverdueDate: AmsDate.optional(),
    closedAt: z.string().datetime().optional(),
    checkIn: renewalCheckIn.extend({ by: AmsId, at: z.string().datetime() }).optional(),
    premiumReview: premiumReview.optional(),
    marketing: z.array(renewalPlacement).min(1).max(100).optional(),
    accountId: AmsId,
    title: AmsText,
    policyIds: z.array(AmsId).min(1).max(100),
    expirationDate: AmsDate,
    ownerId: reference,
    stage: z
      .enum([
        "review",
        "collecting",
        "marketing",
        "proposal",
        "waiting",
        "renewed",
        "partial",
        "lost",
      ])
      .default("review"),
    nextAction: optionalText,
    followUpDate: AmsDate.nullable().default(null),
    waitingOn: optionalText,
    outcomeReason: optionalText,
    replacementPolicyIds: z.array(AmsId).max(100).default([]),
    quoteLeadIds: z.array(AmsId).max(100).default([]),
    notes: note,
  })
  .strict();
/** Older renewal sheets copied the case action on first save. Retire a copy
 * only if the entire unfinished step still matches its source. */
export function copiesRenewalStep(
  sheet: AmsData<"renewalsheets">,
  renewal: AmsData<"renewals">,
) {
  return !sheet.stepDone &&
    sheet.nextAction === renewal.nextAction &&
    sheet.ownerId === renewal.ownerId &&
    sheet.dueDate === renewal.followUpDate;
}
export const AmsTaskFollowUpSchema = z
  .object({
    reminderDaysBefore: z
      .number()
      .int()
      .min(0)
      .max(365)
      .nullable()
      .default(null),
    escalationAfterDays: z
      .number()
      .int()
      .min(1)
      .max(365)
      .nullable()
      .default(null),
    escalationOwnerId: reference,
    repeatEveryDays: z.number().int().min(1).max(366).nullable().default(null),
    repeatUntil: AmsDate.nullable().default(null),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      (value.escalationAfterDays !== null) !==
      (value.escalationOwnerId !== null)
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Choose both an escalation delay and an escalation owner.",
      });
    if (value.repeatUntil && !value.repeatEveryDays)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Choose a repeat interval before an end date.",
      });
  });
export const AmsReminderSchema = z
  .object({
    accountId: reference,
    taskId: AmsId,
    generation: z.number().int().safe().positive(),
    type: z.enum(["due", "escalation"]),
    ownerId: AmsId,
    dueDate: AmsDate,
    title: AmsText,
    status: z.enum(["scheduled", "ready", "dismissed", "cancelled", "blocked"]),
    queueKey: z.string().max(160).nullable().default(null),
    deliveredAt: z.string().datetime().nullable().default(null),
    dismissedAt: z.string().datetime().nullable().default(null),
    dismissedBy: reference,
    detail: optionalText,
  })
  .strict();
export const AmsCorrespondenceSchema = z
  .object({
    accountId: AmsId,
    policyId: reference,
    subject: AmsText,
    from: z.string().max(2000),
    to: z.string().max(4000),
    cc: z.string().max(4000).default(""),
    direction: z.enum(["inbound", "outbound", "unknown"]),
    messageAt: z.string().datetime().nullable().default(null),
    messageId: z.string().max(1000).default(""),
    body: z.string().max(20_000),
    bodyTruncated: z.boolean(),
    source: z.enum(["eml_upload", "gmail", "microsoft365"]),
    sourceMessageId: z.string().min(1).max(2048).nullable().default(null),
    sourceConnectionId: reference,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    originalDocumentId: AmsId,
    documentIds: z.array(AmsId).min(1).max(31),
    attachmentCount: z.number().int().min(0).max(30),
    unextractedAttachments: z.array(z.string().max(200)).max(30).default([]),
    filedBy: AmsId,
    filedAt: z.string().datetime(),
  })
  .strict();
export const AmsTaskSchema = z
  .object({
    renewalReview: z.literal(true).optional(),
    documentIds: z.array(AmsId).max(10).optional(),
    importOrigin,
    accountId: reference,
    policyId: reference,
    renewalId: reference,
    title: AmsText,
    description: note,
    ownerId: reference,
    dueDate: AmsDate,
    priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
    status: z.enum(["open", "waiting", "done"]).default("open"),
    completedAt: z.string().datetime().nullable().default(null),
    completedBy: reference,
    followUp: AmsTaskFollowUpSchema.prefault({}),
    reminderGeneration: z.number().int().safe().nonnegative().default(0),
    previousTaskId: reference,
    nextTaskId: reference,
    workflow: z
      .object({
        id: AmsId,
        title: AmsText,
        step: z.number().int().min(1).max(30),
        total: z.number().int().min(1).max(30),
      })
      .strict()
      .nullable()
      .default(null),
  })
  .strict();
export const AmsNoteSchema = z
  .object({
    renewalDate: AmsDate.optional(),
    documentIds: z.array(AmsId).max(10).optional(),
    importOrigin,
    accountId: AmsId,
    policyId: reference,
    body: z.string().trim().min(1).max(20_000),
    category: z
      .enum(["note", "call", "meeting", "email", "review"])
      .default("note"),
    occurredAt: z.string().datetime(),
  })
  .strict();
// Service work belongs to the issued term. External events must be recorded
// separately from plans, and through the dedicated commands below.
const serviceAssignment = {
  ownerId: AmsId,
  dueDate: AmsDate,
};
const requestDetails = {
  requestedBy: AmsText,
  receivedOn: AmsDate,
  effectiveDate: AmsDate,
  reference: AmsText,
};
const serviceLink = z
  .object({ id: AmsId, version: submissionVersion })
  .strict();
const serviceEvidence = {
  occurredOn: AmsDate,
  reference: AmsText,
};
const serviceHandOff = {
  ...serviceEvidence,
  recipient: AmsText,
  method: z.enum(["email", "portal", "mail", "in_person", "other"]),
};
const serviceCopy = z.discriminatedUnion("source", [
  z
    .object({
      source: z.literal("document"),
      documentId: AmsId,
      sha256: submissionVersion,
    })
    .strict(),
  z.object({ source: z.literal("external"), reference: AmsText }).strict(),
]);
const serviceProof = {
  ...serviceEvidence,
  confirmed: z.literal(true),
};
export const AmsPolicyServiceSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("delivery"),
      ...serviceAssignment,
      previous: serviceLink.optional(),
      prerequisites: z.array(serviceLink).max(10).default([]),
    })
    .strict(),
  z
    .object({
      type: z.literal("requirement"),
      ...serviceAssignment,
      title: AmsText,
      details: note,
      blocks: serviceLink.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("endorsement"),
      ...serviceAssignment,
      ...requestDetails,
      change: bindingText,
    })
    .strict(),
  z
    .object({
      type: z.literal("renewal"),
      ...serviceAssignment,
      /** The account's other policies expiring the same day that this review covers. */
      alsoPolicyIds: z.array(AmsId).max(99).default([]),
      nextAction: AmsText,
      notes: note,
    })
    .strict(),
]);
export const AmsServiceProgressSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("followUp"),
      ...serviceAssignment,
      status: z.enum(["open", "in_progress", "waiting"]),
      nextAction: AmsText,
    })
    .strict(),
  z
    .object({
      type: z.literal("submit"),
      ...serviceHandOff,
      confirmed: z.literal(true),
      followUpOn: AmsDate,
    })
    .strict(),
  z
    .object({
      type: z.literal("deliver"),
      ...serviceHandOff,
      confirmed: z.literal(true),
      copy: serviceCopy,
    })
    .strict(),
  z
    .object({
      type: z.literal("resolve"),
      ...serviceProof,
      outcome: z.enum([
        "satisfied",
        "waived",
        "declined",
        "withdrawn",
        "not_required",
      ]),
      explanation: bindingText,
    })
    .strict(),
]);
export const AmsServiceUpdateSchema = z
  .object({
    policyVersion: submissionVersion,
    event: AmsServiceProgressSchema,
  })
  .strict();
export const AmsLinkedEndorsementSchema = AmsEndorsementChangeSchema.extend({
  serviceRequest: serviceLink
    .extend({
      reviewed: z.literal(true),
      discrepancy: optionalText,
    })
    .optional(),
});
const postBind = z
  .object({
    kind: z.enum(["delivery", "requirement", "endorsement"]),
    openedRevision: z.number().int().positive(),
    nextAction: AmsText,
    previousId: AmsId.optional(),
    blockingIds: z.array(AmsId).max(50).optional(),
    blocksId: AmsId.optional(),
    request: z.object(requestDetails).strict().optional(),
    submitted: bindingStamp.extend(serviceHandOff).optional(),
    issuance: bindingStamp
      .extend({
        reference: AmsText,
        effectiveDate: AmsDate,
        premiumDeltaCents: AmsSignedCents,
        discrepancy: optionalText,
        scheduledId: AmsId.optional(),
        appliedRevision: z.number().int().positive().optional(),
      })
      .optional(),
    closure: bindingStamp
      .extend({
        ...serviceEvidence,
        policyRevision: z.number().int().positive(),
        policyVersion: submissionVersion,
        outcome: z.enum([
          "delivered",
          "satisfied",
          "waived",
          "declined",
          "withdrawn",
          "not_required",
        ]),
        recipient: AmsText.optional(),
        method: serviceHandOff.method.optional(),
        copy: serviceCopy.optional(),
      })
      .optional(),
  })
  .strict();
export type AmsPostBind = z.infer<typeof postBind>;
export type AmsPolicyService = z.infer<typeof AmsPolicyServiceSchema>;
export type AmsServiceProgress = z.infer<typeof AmsServiceProgressSchema>;

export const AmsServiceSchema = z
  .object({
    postBind: postBind.optional(),
    accountId: AmsId,
    policyId: reference,
    type: z.enum([
      "endorsement",
      "cancellation",
      "reinstatement",
      "certificate",
      "billing",
      "document",
      "general",
    ]),
    title: AmsText,
    description: note,
    ownerId: reference,
    dueDate: AmsDate,
    status: z
      .enum(["open", "in_progress", "waiting", "completed"])
      .default("open"),
    resolution: note,
    documentIds: z.array(AmsId).max(50).default([]),
  })
  .strict();
export const AmsClaimSchema = z
  .object({
    accountId: AmsId,
    policyId: AmsId,
    dateOfLoss: AmsDate,
    reportedDate: AmsDate,
    description: z.string().trim().min(1).max(10_000),
    claimNumber: optionalText,
    status: z
      .enum(["notice", "reported", "open", "closed", "reopened"])
      .default("notice"),
    adjuster: optionalText,
    adjusterEmail: z.union([z.string().email(), z.literal("")]).default(""),
    adjusterPhone: z.string().max(40).default(""),
    ownerId: reference,
    followUpDate: AmsDate.nullable().default(null),
    reserveCents: AmsCents.default(0),
    paidCents: AmsCents.default(0),
    documentIds: z.array(AmsId).max(100).default([]),
    notes: note,
  })
  .strict();
export const AmsDocumentSchema = z
  .object({
    submissionOutput: z
      .object({
        opportunityId: AmsId,
        sourceRevision: z.number().int().positive(),
        type: z.enum(["application", "comparison", "form"]),
        form: applicationOrigin.optional(),
        comparison: z
          .object({
            applicant: AmsText,
            options: z
              .array(
                z
                  .object({
                    marketId: AmsId,
                    terms: bindingText,
                    /** A quote used as the renewal offer keeps its reviewed wording and dates. */
                    offer: z.object({
                      version: submissionVersion,
                      effectiveDate: AmsDate.nullable(),
                      expirationDate: AmsDate.nullable(),
                    }).strict().optional(),
                    /** Absent on older comparisons and quotes with no stated length. */
                    months: z.number().int().min(1).max(60).optional(),
                  })
                  .strict(),
              )
              .max(30),
          })
          .strict()
          .optional(),
        marketIds: z.array(AmsId).max(30),
        attachmentIds: z.array(AmsId).max(30),
        reviewHash: submissionVersion,
      })
      .strict()
      .optional(),
    accountId: AmsId,
    policyId: reference,
    name: AmsText,
    mediaType: AmsText,
    bytes: z
      .number()
      .int()
      .positive()
      .max(20 * 1024 * 1024),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    storageKey: AmsText,
    category: z
      .enum([
        "policy",
        "endorsement",
        "application",
        "certificate",
        "claims",
        "billing",
        "correspondence",
        "other",
      ])
      .default("other"),
    supersedesId: reference,
    description: note,
  })
  .strict();
export const AmsCertificateHolderSchema = z
  .object({
    name: AmsText,
    address: AmsAddressSchema.prefault({}),
    email: z.union([z.string().email(), z.literal("")]).default(""),
    notes: note,
  })
  .strict();
/** The most fields a certificate form can have. */
export const AMS_CERTIFICATE_FIELDS = 300;
/** The certificate form OpenAMS draws itself. One edition is one exact file. */
export const AMS_STANDARD_CERTIFICATE = {
  name: "Certificate of insurance",
  edition: "OpenAMS 2026-12",
  authorization: "Drawn by OpenAMS; no form license needed",
} as const;
/** What fills each field of a certificate form, in the order of its fields. */
export const AmsCertificateMappingSchema = z
  .array(
    z.string().max(80).refine(isCertificateSource, "Choose a listed source."),
  )
  .min(1)
  .max(AMS_CERTIFICATE_FIELDS);
export const AmsCertificateTemplateSchema = z
  .object({
    name: AmsText,
    edition: AmsText,
    authorization: AmsText,
    requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    authorizedBy: AmsId,
    authorizedAt: z.string().datetime(),
    storageKey: z.string().min(1).max(500),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z
      .number()
      .int()
      .positive()
      .max(5 * 1024 * 1024),
    fields: z
      .array(
        z
          .object({
            pdfKey: z.string().min(1).max(250),
            type: z.enum(["text", "checkbox"]),
            label: AmsText,
            section: AmsText,
            maxLength: z.number().int().positive().max(4000),
            multiline: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(AMS_CERTIFICATE_FIELDS),
    /** Missing: only the field names OpenAMS knows are filled. */
    mapping: AmsCertificateMappingSchema.optional(),
    revokedAt: z.string().datetime().nullable().default(null),
    revocationReason: optionalText,
  })
  .strict();
export const AmsCertificateDeliverySchema = z
  .object({
    id: z.string().uuid(),
    recipient: AmsText,
    method: z.enum(["email", "portal", "mail", "in_person"]),
    deliveredAt: z.string().datetime(),
    evidence: z.string().trim().min(1).max(1000),
    documentId: AmsId,
    documentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    recordedAt: z.string().datetime(),
    recordedBy: AmsId,
  })
  .strict();
/** What each field of a certificate says, by the PDF's own name for the field. */
export const AmsCertificateValuesSchema = z
  .record(z.string().max(250), z.union([z.string().max(4000), z.boolean()]))
  .refine((value) => Object.keys(value).length <= AMS_CERTIFICATE_FIELDS);
export const AmsCertificatePreparationSchema = z
  .object({
    formId: AmsText,
    templateId: reference,
    requestFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    templateSha256: z.string().regex(/^[a-f0-9]{64}$/),
    accountVersion: AmsText,
    policyVersions: z
      .array(z.object({ id: AmsId, version: AmsText }).strict())
      .min(1)
      .max(25),
    fields: AmsCertificateValuesSchema,
    /** The fields a person filled in or typed over. The records filled the others. */
    typed: z.array(z.string().max(250)).max(AMS_CERTIFICATE_FIELDS).optional(),
  })
  .strict();
export const AmsCertificateSchema = z
  .object({
    accountId: AmsId,
    holderName: AmsText,
    holderId: reference,
    serviceId: reference,
    previousCertificateId: reference,
    reissueReason: optionalText,
    deliveries: z.array(AmsCertificateDeliverySchema).max(100).default([]),
    preparation: AmsCertificatePreparationSchema.nullable().default(null),
    holderAddress: AmsAddressSchema.prefault({}),
    holderEmail: z.union([z.string().email(), z.literal("")]).default(""),
    description: note,
    policyIds: z.array(AmsId).min(1).max(25),
    status: z
      .enum(["requested", "review", "issued", "void"])
      .default("requested"),
    requestedDate: AmsDate,
    ownerId: reference,
    documentId: reference,
    issuedAt: z.string().datetime().nullable().default(null),
    issuedBy: reference,
    policySnapshots: z
      .array(z.object({ id: AmsId, version: AmsText, data: AmsPolicySchema }))
      .max(25)
      .default([]),
    voidReason: optionalText,
  })
  .strict();
export const AmsInvoiceLineSchema = z
  .object({
    description: AmsText,
    type: z.enum(["premium", "tax", "fee"]),
    amountCents: AmsCents,
  })
  .strict();
const shareBps = z.number().int().min(0).max(10000);
/** Zero follows the producer's rate, unless producerShareFixed says it was set here. */
const producerShare = shareBps.default(0);
/**
 * What an agency-billed client owes for a policy, or gets back. A return is an invoice
 * the other way round: its amounts are positive and its money runs from the carrier to
 * the client. Every amount settled so far is in the invoice's own direction.
 */
export const AmsInvoiceSchema = z
  .object({
    accountId: AmsId,
    policyId: AmsId,
    type: z.enum(["invoice", "return"]).default("invoice"),
    number: AmsText,
    issueDate: AmsDate,
    dueDate: AmsDate,
    lines: z.array(AmsInvoiceLineSchema).min(1).max(100),
    commissionCents: AmsCents.default(0),
    status: z.enum(["draft", "posted", "void"]).default("draft"),
    /** The date it entered the ledger. */
    postingDate: AmsDate.nullable().default(null),
    /** Received from the client. On a return: given back to them. */
    paidCents: AmsCents.default(0),
    /** Paid to the carrier. On a return: received from it. */
    carrierPaidCents: AmsCents.default(0),
    taxPaidCents: AmsCents.default(0),
    /** Commission and fees moved from trust to operating. On a return: moved back. */
    transferredCents: AmsCents.default(0),
    producerId: reference,
    producerShareBps: producerShare,
    producerShareFixed: z.literal(true).optional(),
    /** Producer share already on a producer statement. */
    producerPaidCents: AmsSignedCents.default(0),
    postedAt: z.string().datetime().nullable().default(null),
    notes: note,
  })
  .strict();
export const AMS_PAYMENT_KINDS = [
  "receipt",
  "refund",
  "carrier_payment",
  "carrier_return",
  "tax_payment",
  "tax_return",
  "transfer",
  "transfer_return",
] as const;
export type AmsPaymentKind = (typeof AMS_PAYMENT_KINDS)[number];
export const AmsPaymentSchema = z
  .object({
    accountId: AmsId,
    invoiceId: AmsId,
    amountCents: AmsCents.positive(),
    date: AmsDate,
    method: z.enum(["check", "ach", "card", "wire", "other"]),
    reference: AmsText,
    kind: z.enum(AMS_PAYMENT_KINDS),
    /** One bank movement can settle several invoices. Each part is numbered from 1. */
    movement: z
      .object({
        id: AmsId,
        part: z.number().int().min(1).max(50),
        parts: z.number().int().min(2).max(50),
        /** Into trust, or out of it when negative. */
        netCents: AmsSignedCents,
      })
      .strict()
      .optional(),
    reversedPaymentId: reference,
    status: z.enum(["posted", "reversed"]).default("posted"),
    notes: note,
  })
  .strict();
export const AmsCommissionSchema = z
  .object({
    accountId: AmsId,
    policyId: AmsId,
    carrier: AmsText,
    transaction: z.enum([
      "new_business",
      "renewal",
      "endorsement",
      "cancellation",
      "adjustment",
    ]),
    transactionDate: AmsDate,
    premiumCents: AmsSignedCents,
    expectedCents: AmsSignedCents,
    receivedCents: AmsSignedCents.default(0),
    /** What the agency accepted the carrier pays more, or less, than expected. */
    differenceCents: AmsSignedCents.default(0),
    differenceReason: optionalText,
    hasReceipts: z.boolean().default(false),
    status: z
      .enum(["expected", "partial", "reconciled", "exception"])
      .default("expected"),
    adjustsCommissionId: reference,
    sourceReference: optionalText,
    statementReference: optionalText,
    producerId: reference,
    producerShareBps: producerShare,
    producerShareFixed: z.literal(true).optional(),
    /** Producer share already on a producer statement. */
    producerPaidCents: AmsSignedCents.default(0),
    notes: note,
  })
  .strict();
export const AmsStatementRowSchema = z
  .object({
    id: AmsId,
    policyNumber: AmsText,
    effectiveDate: AmsDate,
    transactionDate: AmsDate.nullable().default(null),
    paidDate: AmsDate.nullable().default(null),
    transaction: AmsCommissionSchema.shape.transaction.nullable().default(null),
    premiumCents: AmsSignedCents.nullable().default(null),
    commissionCents: AmsSignedCents.refine(
      (value) => value !== 0,
      "A statement row must have a nonzero commission.",
    ),
    commissionId: reference,
    commissionVersion: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
      .default(null),
    /** The carrier's amount is accepted as final, whatever was expected. */
    accepted: z.literal(true).optional(),
    /** Commission on a policy that is not in the agency's records. */
    withoutPolicy: z.literal(true).optional(),
    status: z.enum(["unmatched", "matched", "posted"]).default("unmatched"),
    postedAt: z.string().datetime().nullable().default(null),
  })
  .strict();
/** The most rows one statement record holds. A longer file is saved as several. */
export const STATEMENT_ROWS = 200;
/** The most rows matched or posted together. */
export const STATEMENT_SET = 50;
export const AmsStatementSchema = z
  .object({
    carrier: AmsText,
    reference: AmsText,
    statementDate: AmsDate,
    status: z.enum(["review", "partial", "posted"]).default("review"),
    sourceName: optionalText,
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
    rows: z.array(AmsStatementRowSchema).min(1).max(STATEMENT_ROWS),
    notes: note,
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.rows.map((row) => row.id)).size === value.rows.length,
    "Statement row IDs must be unique.",
  );
export const AmsLedgerAccountSchema = z.enum([
  "accounts_receivable",
  "trust_cash",
  "carrier_payable",
  "tax_payable",
  "commission_receivable",
  "operating_cash",
  "commission_income",
  "fee_income",
  "producer_expense",
  "producer_payable",
]);
export type AmsLedgerAccount = z.infer<typeof AmsLedgerAccountSchema>;
export const AmsJournalSchema = z
  .object({
    date: AmsDate,
    description: AmsText,
    accountId: reference,
    policyId: reference,
    sourceKind: AmsText,
    sourceId: AmsId,
    /** Postings that reached the bank as one amount, such as the rows of a statement. */
    movementId: AmsId.optional(),
    /** The statement row this posting came from. */
    rowId: AmsId.optional(),
    reversalOf: reference,
    entries: z
      .array(
        z
          .object({
            ledgerAccount: AmsLedgerAccountSchema,
            debitCents: AmsCents,
            creditCents: AmsCents,
          })
          .strict(),
      )
      .min(2)
      .max(20),
  })
  .strict()
  .refine(
    (value) =>
      value.entries.every(
        (entry) => entry.debitCents > 0 !== entry.creditCents > 0,
      ) &&
      value.entries.reduce(
        (sum, entry) => sum + entry.debitCents - entry.creditCents,
        0,
      ) === 0,
    "Every posting must balance and each entry must have one positive side.",
  );

/** The most lines one producer statement holds. */
export const PRODUCER_LINES = 100;
/** What a producer is paid for: their share of commission the agency has received. */
export const AmsProducerPaySchema = z
  .object({
    producerId: AmsId,
    /** As the producer was called then. They may have left since. */
    producerName: AmsText,
    number: AmsText,
    /** Money received up to this day is on it. */
    through: AmsDate,
    /** The date it entered the ledger. */
    date: AmsDate,
    lines: z
      .array(
        z
          .object({
            kind: z.enum(["commissions", "invoices"]),
            recordId: AmsId,
            accountId: AmsId,
            policyId: AmsId,
            description: AmsText,
            /** Commission the agency has received, and the producer's share of it. */
            commissionCents: AmsSignedCents,
            shareBps,
            /** The producer's share so far, less what earlier statements paid. */
            amountCents: AmsSignedCents,
            /** The share was set on the transaction before this statement. */
            fixed: z.literal(true).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(PRODUCER_LINES),
    totalCents: AmsCents,
    status: z.enum(["approved", "paid", "void"]).default("approved"),
    paidDate: AmsDate.nullable().default(null),
    method: z.enum(["check", "ach", "wire", "payroll", "other"]).nullable().default(null),
    reference: optionalText,
    notes: note,
  })
  .strict();

export const AmsProducerRateSchema = z
  .object({
    producerId: AmsId,
    /** For policy terms that start on or after this day. null: any term. */
    from: AmsDate.nullable().default(null),
    newShareBps: shareBps,
    renewalShareBps: shareBps,
  })
  .strict();
const ledgerName = z.string().trim().min(1).max(100);
/** The agency's accounting setup: producer rates, closed months and exports. One record. */
export const AmsAccountingSchema = z
  .object({
    producers: z.array(AmsProducerRateSchema).max(300).default([]),
    /** What the agency's accounting software calls each ledger account. */
    accountNames: z
      .partialRecord(AmsLedgerAccountSchema, ledgerName)
      .default({}),
    /** Nothing can be posted on or before this day. */
    closedThrough: AmsDate.nullable().default(null),
    closes: z
      .array(
        z
          .object({
            action: z.enum(["close", "reopen"]),
            /** Closed through this day afterwards. null: nothing is closed. */
            through: AmsDate.nullable(),
            by: AmsId,
            at: z.string().datetime(),
            reason: optionalText,
          })
          .strict(),
      )
      .max(200)
      .default([]),
    /** What was taken to other software, so a later change to those days shows. */
    exports: z
      .array(
        z
          .object({
            format: z.enum(["quickbooks_online", "quickbooks_desktop"]),
            from: AmsDate,
            through: AmsDate,
            entries: z.number().int().min(1),
            debitCents: AmsCents,
            by: AmsId,
            at: z.string().datetime(),
          })
          .strict(),
      )
      .max(200)
      .default([]),
  })
  .strict();

/** Agency setup is operational configuration, not cutover approval. */
export const AmsWorkspaceProfileSchema = z
  .object({
    name: AmsText,
    timeZone: AmsTimeZone,
    renewalIncreaseBps: z.number().int().min(0).max(100_000).optional(),
    /** 0: the agency opens each renewal itself. */
    renewalLeadDays: z.number().int().min(0).max(365).optional(),
    /** What OpenAMS records by itself from a download. Nothing unless a manager says so. */
    downloadRules: downloadRules.optional(),
    email: z.union([z.literal(""), z.string().email().max(254)]).default(""),
    phone: optionalText,
    /** Printed on certificates. */
    address: AmsAddressSchema.optional(),
    billingMode: z.enum(["direct", "mixed", "agency"]).default("direct"),
    adoptionMode: z.enum(["alongside", "primary"]).default("alongside"),
    sourceSystem: z.string().trim().max(100).default(""),
    emailPlan: z
      .enum(["undecided", "manual", "microsoft", "google"])
      .default("undecided"),
    accountingPlan: z
      .enum(["undecided", "external", "ams_direct_bill"])
      .default("undecided"),
    defaultOwnerId: reference,
  })
  .strict();
/** Saved agency setup: the profile itself. Older records may still carry retired setup-review fields; the next save drops them. */
export const AmsWorkspaceSchema = AmsWorkspaceProfileSchema;

/**
 * Feature suggestions from the agency's own team. They stay in the agency's records;
 * sharing one with the OpenAMS project is a separate, explicit step by a person.
 */
export const AMS_SUGGESTION_AREAS = [
  "setup",
  "accounts",
  "policies",
  "renewals",
  "tasks",
  "email",
  "certificates",
  "financials",
  "reports",
  "team",
  "other",
] as const;
export const AMS_SUGGESTION_STATUSES = [
  "new",
  "considering",
  "planned",
  "done",
  "declined",
] as const;
export const AmsSuggestionSchema = z
  .object({
    title: z.string().trim().min(3).max(140),
    detail: z.string().trim().max(4000).default(""),
    area: z.enum(AMS_SUGGESTION_AREAS).default("other"),
    status: z.enum(AMS_SUGGESTION_STATUSES).default("new"),
    /** Member ids who support the suggestion, changed only by suggestion.vote. */
    votes: z.array(AmsId).max(500).default([]),
    /** A manager's reply, changed only by suggestion.respond. */
    response: z.string().trim().max(2000).default(""),
  })
  .strict();

export const AMS_KINDS = [
  "workspace",
  "accounts",
  "contacts",
  "exposures",
  "policies",
  "policychanges",
  "opportunities",
  "carrierwork",
  "carrierchanges",
  "downloadreviews",
  "marketactivities",
  "carriers",
  "renewals",
  "renewalsheets",
  "tasks",
  "notes",
  "reminders",
  "correspondence",
  "services",
  "claims",
  "documents",
  "certificates",
  "certificateholders",
  "certificatetemplates",
  "applicationtemplates",
  "invoices",
  "payments",
  "commissions",
  "journals",
  "statements",
  "producerpay",
  "accounting",
  "suggestions",
  "forms",
  "formsubmissions",
] as const;
export const AmsKindSchema = z.enum(AMS_KINDS);
export type AmsKind = z.infer<typeof AmsKindSchema>;
export const AMS_DATA_SCHEMAS = {
  workspace: AmsWorkspaceSchema,
  accounts: AmsAccountSchema,
  contacts: AmsContactSchema,
  exposures: AmsExposureSchema,
  policies: AmsPolicySchema,
  policychanges: AmsPolicyChangeSchema,
  opportunities: AmsOpportunitySchema,
  carrierwork: carrierWork,
  carrierchanges: carrierBatch,
  downloadreviews: downloadReview,
  marketactivities: AmsMarketActivitySchema,
  carriers: AmsCarrierSchema,
  renewals: AmsRenewalSchema,
  renewalsheets: AmsRenewalSheetSchema,
  tasks: AmsTaskSchema,
  notes: AmsNoteSchema,
  reminders: AmsReminderSchema,
  correspondence: AmsCorrespondenceSchema,
  services: AmsServiceSchema,
  claims: AmsClaimSchema,
  documents: AmsDocumentSchema,
  certificates: AmsCertificateSchema,
  certificateholders: AmsCertificateHolderSchema,
  certificatetemplates: AmsCertificateTemplateSchema,
  applicationtemplates: applicationTemplate,
  invoices: AmsInvoiceSchema,
  payments: AmsPaymentSchema,
  commissions: AmsCommissionSchema,
  journals: AmsJournalSchema,
  statements: AmsStatementSchema,
  producerpay: AmsProducerPaySchema,
  accounting: AmsAccountingSchema,
  suggestions: AmsSuggestionSchema,
  forms: AmsFormSchema,
  formsubmissions: AmsFormSubmissionSchema,
} as const;
export type AmsData<K extends AmsKind = AmsKind> = z.infer<
  (typeof AMS_DATA_SCHEMAS)[K]
>;
export interface AmsRecord<K extends AmsKind = AmsKind> {
  id: string;
  kind: K;
  version: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  archivedAt: string | null;
  data: AmsData<K>;
}
export interface AmsAudit {
  id: string;
  sequence: number;
  commandId: string;
  action: string;
  actorId: string;
  actorName: string;
  at: string;
  accountId: string | null;
  accountIds?: string[];
  records: {
    kind: AmsKind;
    id: string;
    beforeVersion: string | null;
    afterVersion: string;
    revision: number;
  }[];
  reason: string;
  details: Record<string, unknown>;
}
export interface AmsActor {
  userId: string;
  tenantId: string;
  name: string;
  role: AmsRole;
}
export interface AmsPage<T> {
  items: T[];
  nextCursor: string | null;
  /** Newest first was asked for, but this agency's history is not indexed yet. */
  unordered?: true;
  /** A document search: what is known about the text inside each file found, by id. */
  texts?: Record<string, AmsDocumentTextInfo>;
  /** A document search's first page: files it could not look inside, or not fully. */
  unsearched?: {
    waiting: number;
    /** Scans and photos still to be recognized. Missing where recognition is off. */
    scans?: number;
    /** Photos in which no words were made out. */
    pictures?: number;
    incomplete: number;
  };
}
/**
 * partial: pages without readable text, or a file too long to keep whole.
 * no_text: usually a scan. no_words: a photo in which none were made out.
 * locked: needs a password.
 */
export type AmsDocumentTextState =
  | "waiting"
  | "read"
  | "partial"
  | "no_text"
  | "no_words"
  | "locked"
  | "failed";
export interface AmsSearchPassage {
  /** A PDF's page. Other files have none: this is then only a position. */
  page: number;
  /** The Excel sheet it is on. */
  sheet?: string;
  parts: SearchSegment[];
  /** Recognized from a picture of the page, so it can have mistakes. */
  recognized?: true;
}
export interface AmsDocumentTextInfo {
  state: AmsDocumentTextState;
  pages: number;
  readPages: number;
  /** Pages still to be recognized from their picture. */
  pendingPages?: number;
  recognizedPages?: number;
  /** Where the search matched inside the file. Without one, its name matched. */
  passage?: AmsSearchPassage;
}
/**
 * Records that build up for as long as an agency works: its history. No screen loads
 * them all. They are read for one account, or a page at a time.
 */
export const AMS_HISTORY_KINDS = [
  "notes",
  "correspondence",
  "documents",
  "reminders",
  "marketactivities",
] as const satisfies readonly AmsKind[];
export interface AmsCommandResult {
  records: AmsRecord[];
  audit: AmsAudit;
  replayed?: boolean;
}
export const AmsCommandSchema = z
  .object({
    id: z.string().uuid(),
    action: z.enum([
      "create",
      "update",
      "archive",
      "restore",
      "workspace.configure",
      "account.startWorkflow",
      "account.bulkAssign",
      "account.consolidate",
      "account.undoConsolidation",
      "policy.add",
      "policy.issue",
      "policy.issueMany",
      "policy.service",
      "service.progress",
      "policy.endorse",
      "policy.cancel",
      "policy.returnPremium",
      "policy.reinstate",
      "policy.correct",
      "policy.void",
      "policy.renew",
      "policy.nonrenew",
      "policyChange.apply",
      "policyChange.review",
      "policyChange.withdraw",
      "policy.withdrawNonrenewal",
      "opportunity.prepare",
      "opportunity.market",
      "carrier.assign",
      "carrier.respond",
      "carrier.reconcile",
      "opportunity.download",
      "opportunity.binding",
      "opportunity.close",
      "opportunity.sell",
      "opportunity.reschedule",
      "renewal.open",
      "renewal.close",
      "renewal.market",
      "renewal.review",
      "renewal.checkIn",
      "task.followUp",
      "reminder.deliver",
      "reminder.dismiss",
      "reminder.snooze",
      "reminder.retry",
      "correspondence.file",
      "task.complete",
      "task.reopen",
      "service.complete",
      "certificate.prepare",
      "certificate.issue",
      "certificate.void",
      "certificate.deliver",
      "certificate.reissue",
      "template.revoke",
      "template.approve",
      "template.map",
      "invoice.post",
      "invoice.void",
      "payment.record",
      "payment.recordMany",
      "payment.reverse",
      "commission.receive",
      "commission.allocate",
      "commission.adjust",
      "commission.settle",
      "invoice.allocate",
      "producerpay.approve",
      "producerpay.pay",
      "producerpay.void",
      "accounting.configure",
      "accounting.close",
      "accounting.reopen",
      "accounting.export",
      "journal.reverseCommission",
      "statement.match",
      "statement.post",
      "suggestion.vote",
      "suggestion.respond",
      "form.publish",
      "form.pause",
      "formSubmission.receive",
      "formSubmission.file",
      "formSubmission.dismiss",
      "formSubmission.reopen",
    ]),
    kind: AmsKindSchema,
    recordId: AmsId.optional(),
    expectedVersion: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    data: z.record(z.string(), z.unknown()).default({}),
    /** A case action edited alongside its dated sheet. The case owns these fields. */
    renewalStep: z.object({
      id: AmsId,
      expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
      nextAction: z.string().trim().max(500),
      ownerId: AmsId.nullable(),
      followUpDate: AmsDate.nullable(),
    }).strict().optional(),
    /** Vehicles, people and property saved with the policy or opportunity listing them. */
    items: z.array(AmsPolicyItemSchema).min(1).max(100).optional(),
    reason: z.string().trim().max(2000).default(""),
  })
  .strict();
export type AmsCommand = z.infer<typeof AmsCommandSchema>;
export const AmsListSchema = z
  .object({
    accountId: AmsId.optional(),
    status: z.string().max(40).optional(),
    ownerId: AmsId.optional(),
    query: z.string().trim().max(200).optional(),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(50),
    /** "only" lists just the archived records. */
    includeArchived: z.enum(["true", "false", "only"]).default("false"),
    /**
     * Every word must begin a word in the record's text. A phone or policy number is found
     * with or without its dashes. Served from an index.
     */
    search: z.string().trim().max(200).optional(),
    /** "recent": newest first, by when a note or email happened. Otherwise by id. */
    order: z.enum(["recent"]).optional(),
    /** Read these records instead of listing: up to 100 ids, separated by commas. */
    ids: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}(,[A-Za-z0-9_-]{1,128}){0,99}$/)
      .optional(),
  })
  .strict();
export type AmsList = z.infer<typeof AmsListSchema>;
export const AMS_FINANCIAL_KINDS: readonly AmsKind[] = [
  "invoices",
  "payments",
  "commissions",
  "journals",
  "statements",
  "producerpay",
  "accounting",
];
export function amsCanWrite(role: AmsRole, kind: AmsKind) {
  if (kind === "downloadreviews" || kind === "carrierchanges" || kind === "carrierwork") return false;
  // Agency setup, approved templates and what the agency publishes to the public.
  if (
    kind === "workspace" ||
    kind === "certificatetemplates" ||
    kind === "applicationtemplates" ||
    kind === "forms"
  )
    return ["admin", "manager"].includes(role);
  // Everyone on the team, viewers included, can suggest and support ideas.
  if (kind === "suggestions") return true;
  return (
    role !== "viewer" &&
    (AMS_FINANCIAL_KINDS.includes(kind)
      ? ["admin", "manager", "accountant"].includes(role)
      : role !== "accountant" ||
        ["documents", "notes", "tasks", "reminders", "correspondence"].includes(
          kind,
        ))
  );
}
export function amsCanRead(role: AmsRole, kind: AmsKind) {
  if (kind === "downloadreviews" || kind === "carrierchanges" || kind === "carrierwork")
    return role === "admin" || role === "manager";
  return (
    !AMS_FINANCIAL_KINDS.includes(kind) ||
    ["admin", "manager", "accountant"].includes(role)
  );
}

/** Round a signed monetary amount times a basis-point rate symmetrically. */
export function amsBasisPoints(cents: number, bps: number): number {
  return Math.sign(cents) * Math.floor((Math.abs(cents) * bps + 5000) / 10000);
}

/*
 * Team chat: one room for the whole agency and one-to-one threads between active
 * members. A thread key is "team" or "direct:<the other member's id>", always from
 * the reader's side.
 */
export const AMS_CHAT_TEAM = "team";
export const AmsChatPostSchema = z
  .object({
    /** Chosen by the sender so a retried send never posts twice. */
    id: z.string().uuid(),
    body: z.string().trim().min(1).max(4000),
  })
  .strict();
export const AmsChatReactionSchema = z.object({
  sequence: z.number().int().positive().safe(),
  emoji: z.enum(["👍", "❤️", "😂", "🎉", "😊", "👋", "🙌", "🙏", "✅", "👀", "💡", "🚀"]),
  active: z.boolean(),
}).strict();

export const AmsChatReadSchema = z
  .object({ sequence: z.number().int().min(0).safe() })
  .strict();
export const AmsChatPulseSchema = z
  .object({
    /** False from a hidden tab: refresh the counts without marking the person here. */
    active: z.boolean().default(true),
  })
  .strict();
export const AmsChatHistorySchema = z
  .object({
    sinceReaction: z.coerce.number().int().min(0).safe().optional(),
    after: z.coerce.number().int().min(0).safe().optional(),
    before: z.coerce.number().int().min(1).safe().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export interface AmsChatMessage {
  reactions?: Record<string, string[]>;
  reactionRevision?: number;
  id: string;
  authorId: string;
  body: string;
  createdAt: string;
  /** Increases with every message; use it to page and to mark a thread read. */
  sequence: number;
}
export interface AmsChatThread {
  thread: string;
  last: AmsChatMessage | null;
  unread: number;
}
export interface AmsChatPulse {
  /** Server time, so "last seen" is measured on one clock. */
  now: string;
  /** Member id to when that member last had OpenAMS open in front of them. */
  seen: Record<string, string>;
  threads: AmsChatThread[];
}
export interface AmsChatHistory {
  changed?: AmsChatMessage[];
  messages: AmsChatMessage[];
  /** The reader's own read marker for this thread. */
  read: number;
}
export const amsChatDirectThread = (memberId: string) => `direct:${memberId}`;
export type { CarrierFeed, CarrierDelivery, CarrierDeliveryPage, CarrierKeyPause } from "./carrier-delivery.js";
