/**
 * What a pending agency's workspace says about each OpenAMS tool it shows locked: one
 * sentence, a few points, and a screenshot of the tool in the fictional demo agency
 * (apps/web/public/previews/<view>.webp, docs/preview-screenshots.md). Only what the tool
 * does today: nothing here may claim a message was sent or a carrier was contacted.
 */
export type ToolPreview = { group: ToolGroup; description: string; highlights: readonly string[] };

/**
 * The families the OpenAMS overview colors its tools by, in the order it lists them. Each has
 * one color (connected-app-layout.css), the same in every theme.
 */
export const TOOL_GROUPS = {
  daily: "Daily work",
  clients: "Clients",
  policies: "Policies",
  books: "Money and records",
} as const;

export type ToolGroup = keyof typeof TOOL_GROUPS;

export const TOOL_PREVIEWS = {
  home: {
    group: "daily",
    description: "See what's due today, who owns it, and which client follow-ups need your attention.",
    highlights: [
      "Tasks, renewals and service requests due, in one sorted list",
      "Filter to the work assigned to you, or search by account",
      "In-app reminders and escalations for follow-ups that slip",
    ],
  },
  accounts: {
    group: "clients",
    description: "Keep each client's contacts, policies, documents, and service history together.",
    highlights: [
      "Contacts, policies, files and activity together on each account",
      "Assign account managers and producers to many accounts at once",
      "Find and consolidate duplicate accounts, with undo",
    ],
  },
  inbox: {
    group: "daily",
    description: "Review incoming messages and file correspondence with the right client account.",
    highlights: [
      "Connect a mailbox label or folder with read-only access",
      "Review each message and file it to the right account and policy",
      "Keep the original email and its attachments as account documents",
    ],
  },
  forms: {
    group: "clients",
    description: "Collect client information through shareable forms and review submissions in one place.",
    highlights: [
      "Start from ready-made questions for personal and commercial lines",
      "Share a link, QR code or website embed; clients answer on any device",
      "File a submission to an account as contact, exposures, files and a note",
    ],
  },
  renewals: {
    group: "policies",
    description: "Track upcoming renewals, assign owners, and follow each policy through renewal.",
    highlights: [
      "A renewal case per expiring term, with owner, stage and next action",
      "Move from review to proposal, then close as renewed or lost",
      "Follow-up dates bring the next step onto My day",
    ],
  },
  tasks: {
    group: "daily",
    description: "Assign work, set due dates, and track follow-ups across the agency.",
    highlights: [
      "Assign tasks with an owner, due date and priority",
      "In-app reminders, overdue escalation and repeating follow-ups",
      "Link each task to an account and policy term",
    ],
  },
  services: {
    group: "daily",
    description: "Track client service requests from intake through completion.",
    highlights: [
      "Log endorsements, cancellations, billing and certificate requests",
      "Track each request with an owner, due date and status",
      "Close each request with a recorded resolution",
    ],
  },
  policies: {
    group: "policies",
    description: "See coverage, carriers, effective dates, and policy history in one record.",
    highlights: [
      "Each policy term with carrier, premium, coverages and exposures",
      "Record endorsements, cancellations, reinstatements and nonrenewals",
      "Create the next term at renewal; prior terms stay in history",
    ],
  },
  policychanges: {
    group: "policies",
    description: "Schedule endorsements and other changes by effective date.",
    highlights: [
      "Future-dated endorsements wait here until their effective date",
      "A change won't apply if the policy changed since; review it first",
      "My day flags endorsements that are due to apply",
    ],
  },
  certificates: {
    group: "policies",
    description: "Prepare certificates, track holders, and keep an issuance history.",
    highlights: [
      "Fill your own authorized fillable PDF, then review and issue",
      "Save certificate holders and reuse them on new requests",
      "Track delivery, void and reissue; issued files are never overwritten",
    ],
  },
  claims: {
    group: "policies",
    description: "Record claims and keep the adjuster, reserves, and follow-ups with the account.",
    highlights: [
      "Record losses against the policy term in force on the loss date",
      "Keep claim number, adjuster contact, reserve and payments together",
      "Set an owner and follow-up date for every open claim",
    ],
  },
  documents: {
    group: "clients",
    description: "Keep policy documents and client files with the accounts they belong to.",
    highlights: [
      "Upload PDFs, images, spreadsheets and emails up to 20 MB each",
      "File each one by account, policy and category",
      "Files are never altered; upload a newer version to replace one",
    ],
  },
  financials: {
    group: "books",
    description: "Review commissions, statements, invoices, and payments against your book.",
    highlights: [
      "Expected direct-bill commission is recorded when a policy is issued",
      "Import a carrier statement CSV, match rows, then post receipts",
      "Set producer splits and see each producer's calculated share",
    ],
  },
  reports: {
    group: "books",
    description: "Review your book's premium, renewals, commissions and gaps in servicing.",
    highlights: [
      "Active-term premium and renewal retention from your saved records",
      "Spot accounts without a manager and renewals without a next step",
      "Producer commission allocation and ledger totals at a glance",
    ],
  },
  audit: {
    group: "books",
    description: "See who changed a record and when.",
    highlights: [
      "See who changed what, when, and the reason they gave",
      "Filter the history to a single account",
      "Open any saved revision of a record to see it as it was",
    ],
  },
} as const satisfies Record<string, ToolPreview>;

export type PreviewTool = keyof typeof TOOL_PREVIEWS;

/** The tools the overview leads with: larger tiles, and the ones a phone can flip through. */
export const FEATURED_TOOLS = ["home", "accounts", "renewals", "forms"] as const satisfies readonly PreviewTool[];

/**
 * OpenAMS as a whole, on the page its sidebar card opens in a pending agency's workspace. The
 * same rule as the tools: only what OpenAMS does today.
 */
export const OPENAMS_PREVIEW = {
  tagline: "Agency management system",
  /** Under the name on the sidebar card. */
  cardLine: "Agency management",
  description: "Run the agency from one place: accounts, policies, renewals, service work and commissions, with the whole team working from the same records.",
  highlights: [
    "Tasks, renewals and service requests due today, in one list",
    "Every change recorded with who made it, when and why",
    "Roles for administrators, managers, members and accountants",
  ],
} as const;

/** The screenshot a tool's preview shows. */
export const toolScreenshot = (view: PreviewTool) => `/previews/${view}.webp`;

/**
 * "Try it live": the same tool in the demo deployment (NEXT_PUBLIC_DEMO_URL), which opens
 * the view its fragment names.
 */
export function toolDemoUrl(demoUrl: string, view: PreviewTool) {
  const url = new URL(demoUrl);
  url.hash = view;
  return url.href;
}
