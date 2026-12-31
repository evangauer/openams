import { z } from "zod";
import type { AmsRecord } from "./index.js";

/**
 * The agency's directory of carriers and markets. Policies, submissions and
 * downloads keep the name they were given; an entry is found by its name or one
 * of its other names, so records saved before the entry existed still match.
 */
export const CARRIER_TYPES = {
  carrier: "Carrier",
  wholesaler: "Wholesaler",
  mga: "MGA or program",
} as const;
export type CarrierType = keyof typeof CARRIER_TYPES;

const text = z.string().trim().min(1).max(500);
const optional = z.string().trim().max(500).default("");
const email = z.union([z.string().trim().email().max(254), z.literal("")]).default("");
const link = z.union([z.string().trim().url().max(500), z.literal("")]).default("");
/** Hundredths of a percent: 1500 is 15%. */
const rate = z.number().int().min(0).max(10_000).nullable().default(null);

/** How a name is compared: case, punctuation and spacing do not matter. */
export const carrierKey = (name: string) =>
  name
    .toLocaleLowerCase("en-US")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export const AmsCarrierContactSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    name: text,
    role: optional,
    email,
    phone: z.string().trim().max(40).default(""),
    notes: z.string().trim().max(1000).default(""),
  })
  .strict();
export type AmsCarrierContact = z.infer<typeof AmsCarrierContactSchema>;

export const AmsCarrierSchema = z
  .object({
    name: text,
    type: z
      .enum(Object.keys(CARRIER_TYPES) as [CarrierType, ...CarrierType[]])
      .default("carrier"),
    /** Other spellings on policies, submissions and downloads. */
    aliases: z.array(text).max(20).default([]),
    naic: z.string().trim().max(10).default(""),
    /** The agency's code or producer number with this market. */
    agencyCode: optional,
    lines: z.array(text).max(60).default([]),
    phone: z.string().trim().max(40).default(""),
    website: link,
    submissionEmail: email,
    portalUrl: link,
    submissionNotes: z.string().trim().max(2000).default(""),
    newCommissionBps: rate,
    renewalCommissionBps: rate,
    commissionNotes: z.string().trim().max(1000).default(""),
    contacts: z.array(AmsCarrierContactSchema).max(30).default([]),
    notes: z.string().trim().max(10_000).default(""),
  })
  .strict()
  .superRefine((carrier, ctx) => {
    const names = carrierNames(carrier);
    if (names.some((key) => !key))
      ctx.addIssue({
        code: "custom",
        message: "Give each name at least one letter or number.",
      });
    if (new Set(names).size !== names.length)
      ctx.addIssue({
        code: "custom",
        message: "List each other name once, and leave out the entry's own name.",
      });
    if (new Set(carrier.lines.map(carrierKey)).size !== carrier.lines.length)
      ctx.addIssue({ code: "custom", message: "List each line once." });
    if (new Set(carrier.contacts.map((c) => c.id)).size !== carrier.contacts.length)
      ctx.addIssue({
        code: "custom",
        message: "Give each contact a unique identity.",
      });
  });
export type AmsCarrierData = z.infer<typeof AmsCarrierSchema>;

/** Every name an entry answers to, as compared. The entry's own name is first. */
export const carrierNames = (carrier: { name: string; aliases: string[] }) =>
  [carrier.name, ...carrier.aliases].map(carrierKey);

/** The commission fields. Only an administrator or manager sets them. */
export const CARRIER_COMMISSION_FIELDS = [
  "newCommissionBps",
  "renewalCommissionBps",
  "commissionNotes",
] as const;

type Carrier = AmsRecord<"carriers">;
export type CarrierIndex = Map<string, Carrier>;

/** Entries in use, by every name they answer to. Archived entries match nothing. */
export function carrierIndex(carriers: readonly Carrier[] | undefined): CarrierIndex {
  const index: CarrierIndex = new Map();
  for (const carrier of carriers ?? []) {
    if (carrier.archivedAt) continue;
    for (const key of carrierNames(carrier.data))
      if (!index.has(key)) index.set(key, carrier);
  }
  return index;
}
export const findCarrier = (index: CarrierIndex, name: string | null | undefined) =>
  (name && index.get(carrierKey(name))) || undefined;
/** True for two names of one carrier: written alike, or both on one entry. */
export const sameCarrier = (index: CarrierIndex, a: string, b: string) => {
  const entry = findCarrier(index, a);
  return entry
    ? entry === findCarrier(index, b)
    : carrierKey(a) === carrierKey(b);
};
