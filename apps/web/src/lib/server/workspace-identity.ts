import "server-only";
import { AmsRoleSchema, ConnectedAppAccessRulesSchema } from "@openams/contracts";
import { z } from "zod";

/** The parts of the API's /identity/me that connected-app launches rely on. */
export const verifiedIdentity = z.object({
  uid: z.string().min(1),
  email: z.string().min(1),
  membership: z.object({
    tenantId: z.string().min(1),
    name: z.string(),
    agencyName: z.string(),
    role: AmsRoleSchema,
    active: z.boolean(),
  }).nullable(),
  access: z.object({
    state: z.enum(["active", "read_only", "pending", "suspended"]),
    /** The agency's own connected-app rules (external access control). */
    apps: ConnectedAppAccessRulesSchema.nullable().optional(),
    appsUnavailable: z.boolean().optional(),
  }).nullable(),
});
