import type { AmsRole } from "@openams/contracts";

/**
 * Plain-language role names and summaries. Each summary mirrors amsCanRead/amsCanWrite
 * in packages/contracts and the team rules in identity-model.ts; change them together.
 */
export const ROLE_GUIDE: Record<AmsRole, { label: string; summary: string }> = {
  admin: {
    label: "Administrator",
    summary: "Runs the workspace: agency setup, the whole team and every record.",
  },
  manager: {
    label: "Manager",
    summary: "Keeps the book and the team running, except administrators.",
  },
  member: {
    label: "Member",
    summary: "Handles day-to-day service work on accounts.",
  },
  accountant: {
    label: "Accountant",
    summary: "Works the money: commissions, statements, invoices and payments.",
  },
  viewer: {
    label: "Viewer",
    summary: "Reads the book without changing it.",
  },
};
