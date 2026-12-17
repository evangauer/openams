import type { AmsRole } from "@openams/contracts";

/**
 * Plain-language role names and summaries. Each summary mirrors amsCanRead/amsCanWrite
 * in packages/contracts and the team rules in identity-model.ts; change them together.
 */
export const ROLE_GUIDE: Record<AmsRole, { label: string; summary: string }> = {
  admin: {
    label: "Administrator",
    summary: "Manages agency setup, the whole team and all records, including carrier download reviews.",
  },
  manager: {
    label: "Manager",
    summary: "Manages agency records, carrier download reviews and team members below administrator level.",
  },
  member: {
    label: "Member",
    summary: "Handles account service and assigned policy checks. Carrier files and review notes stay with managers and administrators.",
  },
  accountant: {
    label: "Accountant",
    summary: "Handles commissions, statements, invoices and payments. Carrier download evidence stays with managers and administrators.",
  },
  viewer: {
    label: "Viewer",
    summary: "Reads the book without changing it.",
  },
};
