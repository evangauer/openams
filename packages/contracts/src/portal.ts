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
export const PortalReplyInput = z
  .object({
    id: z.uuid(),
    version: z.number().int().positive(),
    body: z.string().trim().min(1).max(10000),
  })
  .strict();
export const PortalUpdateInput = z
  .object({
    id: z.uuid(),
    version: z.number().int().positive(),
    status: PortalStatus,
    ownerId: id.nullable(),
    body: z.string().trim().max(10000).default(""),
  })
  .strict()
  .refine(
    (x) => !["waiting", "completed"].includes(x.status) || Boolean(x.body),
    "Add a client update when asking for information or completing a request.",
  );
export const PortalInviteInput = z
  .object({
    accountId: id,
    name: z.string().trim().min(1).max(120),
    email: z.email().max(254),
  })
  .strict();
export type PortalMessage = {
  id: string;
  author: string;
  audience: "client" | "team" | "event";
  body: string;
  at: string;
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
export type PortalDocument = {
  id: string;
  accountId: string;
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
};
export type PortalMember = { id: string; name: string; role: string };
export type PortalSnapshot = {
  agencyName: string;
  client: { name: string; email: string } | null;
  actor: { name: string; role: string } | null;
  accounts: PortalAccount[];
  policies: PortalPolicy[];
  documents: PortalDocument[];
  requests: PortalRequest[];
  members: PortalMember[];
  grants: PortalGrant[];
};
