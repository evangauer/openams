import { z } from "zod";
import type { AmsMember } from "./index.js";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const date = z.iso.date();
const task = z.enum([
  "check_terms",
  "check_endorsement",
  "check_cancellation",
  "check_schedule",
  "check_identity",
  "check_duplicate",
]);
const staffTask = z.enum([
  "check_terms",
  "check_endorsement",
  "check_cancellation",
  "check_schedule",
]);
const note = z.string().trim().min(1).max(500);
export const carrierInstructions: Record<z.infer<typeof task>, string> = {
  check_terms: "Verify the policy terms",
  check_endorsement: "Verify the recorded endorsement",
  check_cancellation: "Check cancellation and reinstatement history",
  check_schedule: "Check the scheduled endorsement",
  check_identity: "Verify the policy and insured",
  check_duplicate: "Check the earlier download",
};
export const carrierWork = z
  .object({
    source: z.enum(["carrierchanges", "downloadreviews"]),
    sourceId: id,
    row: z.number().int().min(0).max(49),
    category: z.enum([
      "endorsement",
      "cancellation",
      "new_business",
      "renewal",
      "reinstatement",
    ]),
    // Only a verified link to an existing account can be used for a staff assignment.
    link: z.object({ accountId: id, policyId: id }).strict().nullable(),
    openedOn: date,
    dueDate: date,
    holdDate: date.nullable(),
    ownerId: id.nullable(),
    route: z.enum([
      "service",
      "producer",
      "default",
      "reviewer",
      "manager",
      "manual",
      "unassigned",
    ]),
    task,
    status: z.enum(["open", "working", "review", "closed"]),
    instruction: z.string().max(500),
    response: z
      .object({
        type: z.enum(["ready", "help"]),
        note,
        by: id,
        at: z.iso.datetime(),
      })
      .strict()
      .optional(),
    outcome: z.enum(["matched", "dismissed", "cleared", "released"]).optional(),
  })
  .strict();
export type CarrierWork = z.infer<typeof carrierWork>;

// Explicit allowlist for the assignee. No source identifiers, figures, review
// notes, manager instructions or raw file fields belong in this projection.
export const carrierAssignment = z
  .object({
    id,
    version: z.string().regex(/^[a-f0-9]{64}$/),
    status: z.enum(["open", "working"]),
    accountId: id,
    policyId: id,
    task: staffTask,
    dueDate: date,
  })
  .strict();
export type CarrierAssignment = z.infer<typeof carrierAssignment>;
export const carrierHandoff = z
  .object({ ownerId: id, dueDate: date, note })
  .strict();
export const carrierResponse = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start") }).strict(),
  z.object({ type: z.literal("ready"), note }).strict(),
  z.object({ type: z.literal("help"), note }).strict(),
]);
export type CarrierResponse = z.infer<typeof carrierResponse>;

export function canHandleCarrierWork(
  member: AmsMember | undefined,
  work: Pick<CarrierWork, "link" | "task">,
) {
  return (
    !!member?.active &&
    (member.role === "admin" ||
      member.role === "manager" ||
      (member.role === "member" &&
        !!work.link &&
        staffTask.safeParse(work.task).success))
  );
}
