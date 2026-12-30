import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const PortalRequestKind = z.enum([
  "certificate",
  "change",
  "id_card",
  "claim",
  "billing",
  "profile",
  "quote",
  "message",
]);
export const PortalStatus = z.enum([
  "open",
  "in_progress",
  "waiting",
  "completed",
]);
export const PortalRequestInput = z
  .object({
    id: z.uuid(),
    kind: PortalRequestKind,
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1).max(10000),
    policyId: id.nullable().default(null),
  })
  .strict();
/** Documents already filed to the request's account, sent along with a message. */
const attachments = z.array(id).max(5).default([]);
export const PortalReplyInput = z
  .object({
    id: z.uuid(),
    version: z.number().int().positive(),
    body: z.string().trim().min(1).max(10000),
    attachments,
  })
  .strict();
export const PortalUpdateInput = z
  .object({
    id: z.uuid(),
    version: z.number().int().positive(),
    status: PortalStatus,
    ownerId: id.nullable(),
    body: z.string().trim().max(10000).default(""),
    attachments,
  })
  .strict()
  .refine(
    (x) => !["waiting", "completed"].includes(x.status) || Boolean(x.body),
    "Add a client update when asking for information or completing a request.",
  )
  .refine(
    (x) => !x.attachments.length || Boolean(x.body),
    "Add a short message to send with the file.",
  );
export const PortalInviteInput = z
  .object({
    accountId: id,
    name: z.string().trim().min(1).max(120),
    email: z.email().max(254),
    reissueGrantId: id.optional(),
  })
  .strict();
export type PortalAttachment = { id: string; name: string; bytes: number };
export type PortalMessage = {
  id: string;
  author: string;
  audience: "client" | "team" | "event" | "internal";
  body: string;
  at: string;
  attachments?: PortalAttachment[];
};
export type PortalRequest = z.infer<typeof PortalRequestInput> & {
  accountId: string;
  clientName: string;
  status: z.infer<typeof PortalStatus>;
  ownerId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  messages: PortalMessage[];
};
export type PortalGrant = {
  id: string;
  accountId: string;
  name: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
};
export type PortalGrantRow = PortalGrant & {
  state:
    | "pending"
    | "invite_expired"
    | "accepted"
    | "grant_expired"
    | "revoked";
  inviteExpiresAt: string;
};
/** Private to the agency. Null follows the whole team, including future members. */
export const PortalNotificationSettings = z
  .object({
    version: z.number().int().nonnegative(),
    unassignedMemberIds: z
      .array(id)
      .min(1)
      .max(100)
      .refine(
        (ids) => new Set(ids).size === ids.length,
        "Choose each person once.",
      )
      .nullable(),
  })
  .strict();
export type PortalNotificationSettings = z.infer<
  typeof PortalNotificationSettings
>;
export type PortalNotificationOptions = {
  settings: PortalNotificationSettings;
  members: (PortalMember & { email: string })[];
  mailEnabled: boolean;
  readOnly: boolean;
};
export type PortalStaffPage = Omit<PortalSnapshot, "grants"> & {
  nextCursor: string | null;
  grants: PortalGrantRow[];
  notifications?: PortalNotificationOptions;
};
export type PortalDocument = {
  id: string;
  accountId: string;
  /** The policy it is filed to, when the reader can see that policy. */
  policyId: string | null;
  name: string;
  category: string;
  bytes: number;
  createdAt: string;
  shared: boolean;
};
export type PortalAccount = {
  id: string;
  name: string;
  email: string;
  phone: string;
  address: string;
};
export type PortalPolicy = {
  id: string;
  /** Last edit to the agency record, independent of carrier verification. */
  recordUpdatedAt?: string;
  accountId: string;
  line: string;
  number: string;
  carrier: string;
  effectiveDate: string;
  expirationDate: string;
  status: string;
  premiumCents: number;
  billing: string;
  coverages: { name: string; limit: string; deductible: string }[];
  /** An end the agency recorded and chose to show this client before it happens. */
  notice?: PortalPolicyNotice;
  /** Offer a renewal question for this term. This does not assert anything about coverage. */
  renewalPrompt?: true;
};
export type PortalPolicyNotice = {
  kind: "cancellation" | "nonrenewal";
  /** The day coverage ends. */
  date: string;
};
export type PortalMember = { id: string; name: string; role: string };
export type PortalUpload = {
  id: string;
  accountId: string;
  name: string;
  bytes: number;
  state:
    | "uploading"
    | "queued"
    | "processing"
    | "published"
    | "rejected"
    | "failed"
    | "cancelled"
    | "recovering";
  createdAt: string;
  /** The conversation the client sent this file to, when it was sent from one. */
  requestId?: string;
  /**
   * Set on a rejected file in which no virus was found: it is password-protected, or it
   * holds more than the check can go through. The client can send it another way.
   */
  reason?: "encrypted" | "limits";
};
/**
 * A certificate the agency issued and lets this client issue again to a new holder.
 * Only the holder (and the date) differ on a copy; everything else was staff-reviewed.
 */
export type PortalCertificateOffer = {
  id: string;
  accountId: string;
  /** The lines of coverage it shows, for example "General liability, Commercial auto". */
  coverage: string;
  /** The holder on the reviewed original. */
  holderName: string;
  issuedAt: string;
  enabled: boolean;
  /** Why a copy cannot be issued right now; empty when it can. */
  unavailable: string;
};
/** A certificate the client was given: the file, and whether what it says still holds. */
export type PortalIssuedCertificate = {
  id: string;
  accountId: string;
  documentId: string;
  /** The file's name. */
  name: string;
  holderName: string;
  holderAddress: {
    line1: string;
    line2: string;
    city: string;
    state: string;
    postalCode: string;
  };
  /** The lines of coverage it shows, for example "General liability, Commercial auto". */
  coverage: string;
  issuedAt: string;
  /** The first day any policy on it ends. */
  coverageEnds: string;
  /** Why it should not be sent again; empty while it matches the client's policies. */
  outdated: string;
  /** The certificate on offer that says the same, to make it again for someone. */
  offerId?: string;
};
/** What a client can see of one policy, for the agency to decide. */
export type PortalPolicyVisibility = {
  policyId: string;
  accountId: string;
  line: string;
  number: string;
  carrier: string;
  effectiveDate: string;
  expirationDate: string;
  status: string;
  visible: boolean;
  /** An upcoming end on the agency's record, shown to the client only when chosen. */
  notice?: PortalPolicyNotice & { shown: boolean };
};
/** Auto ID cards the agency offers for a policy, drawn from its own policy record. */
export type PortalIdCardOffer = {
  policyId: string;
  accountId: string;
  line: string;
  number: string;
  carrier: string;
  vehicles: number;
  enabled: boolean;
  unavailable: string;
};
/** One printed line: no line breaks or other control characters. */
const line = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .regex(/^[^\u0000-\u001f\u007f]*$/, "Use a single line of text.");
export const PortalCertificateCopyInput = z
  .object({
    id: z.uuid(),
    holderName: line(2, 200),
    line1: line(1, 200),
    line2: line(0, 200).default(""),
    city: line(1, 100),
    state: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/, "Use the two-letter state."),
    postalCode: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9 -]{2,11}$/, "Enter a postal code."),
  })
  .strict();
export type PortalSnapshot = {
  /** Present for a client: what they can get on their own for this account. */
  certificates?: PortalCertificateOffer[];
  idCards?: PortalIdCardOffer[];
  /** Certificates already issued for this account and shared with the client, newest first. */
  issuedCertificates?: PortalIssuedCertificate[];
  portal?: {
    site: string;
    url: string;
    uploads: boolean;
    mail?: boolean;
    readOnly?: boolean;
    brand: PortalBrand;
  };
  agencyName: string;
  client: { name: string; email: string } | null;
  actor: { name: string; role: string } | null;
  accounts: PortalAccount[];
  policies: PortalPolicy[];
  documents: PortalDocument[];
  pendingUploads?: PortalUpload[];
  requests: PortalRequest[];
  members: PortalMember[];
  grants: PortalGrant[];
};

/** Public agency-owned identity. No arbitrary markup, remote assets, or styles. */
export const PortalBrandInput = z
  .object({
    site: z
      .string()
      .regex(/^[a-z][a-z0-9-]{2,39}$/)
      .refine(
        (v) => !["team", "api", "admin", "manifest", "sign-in"].includes(v),
      ),
    name: z.string().trim().min(1).max(80),
    shortName: z.string().trim().min(1).max(24),
    accent: z.enum(["saffron", "ocean", "forest", "plum"]),
    logo: z
      .string()
      .max(90000)
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
      .nullable(),
    supportEmail: z.email().max(254),
    supportPhone: z.string().trim().max(40),
    privacyUrl: z
      .url()
      .max(2048)
      .refine(
        (v) =>
          new URL(v).protocol === "https:" &&
          !new URL(v).username &&
          !new URL(v).password,
      ),
    termsUrl: z
      .url()
      .max(2048)
      .refine(
        (v) =>
          new URL(v).protocol === "https:" &&
          !new URL(v).username &&
          !new URL(v).password,
      ),
    published: z.boolean(),
  })
  .strict();
export type PortalBrand = z.infer<typeof PortalBrandInput> & {
  version: number;
};
export const PortalBrandUpdate = PortalBrandInput.extend({
  version: z.number().int().nonnegative(),
});
