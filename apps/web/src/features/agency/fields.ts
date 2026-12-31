import { POLICY_DETAIL_FIELDS } from "@openams/contracts";
import { human, type AmsKind } from "./model";
export interface FieldSpec {
  key: string;
  label: string;
  type?:
    | "text"
    | "email"
    | "date"
    | "money"
    | "signedMoney"
    | "percent"
    | "long"
    | "select"
    | "member"
    | "account"
    | "policy"
    | "policies"
    | "document"
    | "documents"
    | "check"
    | "address"
    | "lines"
    | "facts"
    | "tags";
  required?: boolean;
  options?: string[];
  /** Display names for options, when the stored value doesn't read well alone. */
  labels?: Record<string, string>;
  default?: unknown;
  hint?: string;
  /** On a new record, tucked under "More details" so the form starts short. */
  more?: boolean;
  /** Takes the full width of the form. */
  span?: boolean;
}
const f = (
  key: string,
  label: string,
  type: FieldSpec["type"] = "text",
  required = false,
  options?: string[],
): FieldSpec => ({ key, label, type, required, options });
/** The same field, folded under "More details" on new records. */
const more = (spec: FieldSpec): FieldSpec => ({ ...spec, more: true });
const span = (spec: FieldSpec): FieldSpec => ({ ...spec, span: true });
const account = f("accountId", "Account", "account", true),
  policy = f("policyId", "Policy term", "policy", true),
  owner = f("ownerId", "Assigned to", "member"),
  notes = f("notes", "Internal notes", "long"),
  moreNotes = more(notes);
export const fields: Record<AmsKind, FieldSpec[]> = {
  workspace: [],
  accounts: [
    span(f("name", "Account name", "text", true)),
    f("type", "Account type", "select", true, ["business", "person"]),
    f("status", "Relationship", "select", true, [
      "prospect",
      "active",
      "inactive",
    ]),
    f("email", "Email", "email"),
    f("phone", "Phone"),
    f("serviceOwnerId", "Account manager", "member"),
    f("producerId", "Producer", "member"),
    more(f("legalName", "Legal entity name")),
    more(f("dba", "DBA")),
    more(f("industry", "Industry")),
    more(f("naics", "NAICS code")),
    more(f("website", "Website")),
    more(f("address", "Mailing address", "address")),
    more(f("tags", "Tags", "tags")),
    more(f("source", "Source")),
    more(f("externalId", "External record ID")),
    moreNotes,
  ],
  contacts: [
    account,
    f("name", "Full name", "text", true),
    f("title", "Title / role"),
    f("email", "Email", "email"),
    f("phone", "Phone"),
    f("primary", "Primary contact", "check"),
    more(f("mobile", "Mobile")),
    more(f("address", "Mailing address", "address")),
    moreNotes,
  ],
  exposures: [
    account,
    f("kind", "Exposure type", "select", true, [
      "location",
      "building",
      "vehicle",
      "driver",
      "payroll",
      "equipment",
      "operations",
    ]),
    f("name", "Description / identifier", "text", true),
    f("address", "Address", "address"),
    f("description", "Details", "long"),
    f("values", "Exposure facts", "facts"),
  ],
  policies: [
    account,
    f("number", "Policy number", "text", true),
    f("line", "Line of business", "text", true),
    f("carrier", "Writing carrier", "text", true),
    f("premiumCents", "Term premium", "money", true),
    f("effectiveDate", "Effective date", "date", true),
    f("expirationDate", "Expiration date", "date", true),
    {
      ...f("billing", "Billing", "select", true, ["direct", "agency"]),
      labels: { direct: "Direct bill", agency: "Agency bill" },
    },
    f("producerId", "Producer", "member"),
    f("commissionBps", "Commission rate", "percent"),
    more(f("carrierNaic", "Carrier NAIC")),
    more(f("mga", "MGA / wholesaler")),
    more(f("taxCents", "Taxes", "money")),
    more(f("feeCents", "Fees", "money")),
    moreNotes,
  ],
  carrierwork: [], // Created and closed by carrier reconciliation.
  carrierchanges: [], // Only reconciled against the verified carrier file.
  downloadreviews: [], // Managers review the verified original in Carrier files.
  marketactivities: [], // Recorded through the opportunity workflow.
  opportunities: [], // Dedicated editor with market submissions and outcomes.
  carriers: [], // Dedicated directory page and editor.
  renewalsheets: [], // Edited on the renewal sheet.
  renewals: [
    account,
    f("title", "Renewal name", "text", true),
    {
      ...f("policyIds", "Expiring terms", "policies", true),
      hint: "A policy you add here leaves the renewal that opened for it by itself. One you take off gets its own again if it still needs one.",
    },
    f("expirationDate", "Expiration date", "date", true),
    owner,
    f("stage", "Stage", "select", true, [
      "review",
      "collecting",
      "marketing",
      "proposal",
      "waiting",
    ]),
    f("nextAction", "Next action"),
    f("followUpDate", "Follow-up date", "date"),
    more(f("waitingOn", "Waiting on")),
    moreNotes,
  ],
  tasks: [
    span(f("title", "What needs to happen?", "text", true)),
    { ...account, required: false },
    { ...policy, required: false },
    owner,
    f("dueDate", "Due date", "date", true),
    {
      ...f("priority", "Priority", "select", true, [
        "low",
        "normal",
        "high",
        "urgent",
      ]),
      default: "normal",
    },
    f("status", "Status", "select", true, ["open", "waiting"]),
    f("description", "Details", "long"),
  ],
  notes: [
    account,
    { ...policy, required: false },
    f("category", "Activity type", "select", true, [
      "note",
      "call",
      "meeting",
      "email",
      "review",
    ]),
    f("body", "What happened?", "long", true),
  ],
  services: [
    account,
    f("type", "Request type", "select", true, [
      "endorsement",
      "cancellation",
      "reinstatement",
      "certificate",
      "billing",
      "document",
      "general",
    ]),
    { ...policy, required: false },
    span(f("title", "Request summary", "text", true)),
    owner,
    f("dueDate", "Due date", "date", true),
    f("status", "Status", "select", true, ["open", "in_progress", "waiting"]),
    f("description", "Requested change", "long"),
    more(f("documentIds", "Supporting documents", "documents")),
  ],
  claims: [
    account,
    span(policy),
    f("dateOfLoss", "Date of loss", "date", true),
    f("reportedDate", "Date reported to agency", "date", true),
    f("description", "Loss details", "long", true),
    f("status", "Claim status", "select", true, [
      "notice",
      "reported",
      "open",
      "closed",
      "reopened",
    ]),
    owner,
    f("followUpDate", "Follow-up date", "date"),
    more(f("claimNumber", "Carrier claim number")),
    more(f("adjuster", "Adjuster")),
    more(f("adjusterEmail", "Adjuster email", "email")),
    more(f("adjusterPhone", "Adjuster phone")),
    more(f("reserveCents", "Recorded reserve", "money")),
    more(f("paidCents", "Recorded claim payments", "money")),
    more(f("documentIds", "Claim documents", "documents")),
    moreNotes,
  ],
  policychanges: [],
  reminders: [],
  correspondence: [],
  documents: [],
  certificatetemplates: [],
  applicationtemplates: [],
  certificateholders: [
    f("name", "Holder name", "text", true),
    f("address", "Address", "address"),
    f("email", "Email", "email"),
    notes,
  ],
  certificates: [
    account,
    f("holderName", "Certificate holder", "text", true),
    f("holderAddress", "Holder address", "address"),
    f("holderEmail", "Holder email", "email"),
    f("policyIds", "Policies to evidence", "policies", true),
    f("requestedDate", "Requested date", "date", true),
    owner,
    f("description", "Certificate requirements", "long"),
  ],
  invoices: [
    {
      ...f("type", "What is it?", "select", true, ["invoice", "return"]),
      labels: { invoice: "Invoice", return: "Return or credit" },
      span: true,
      hint: "A return gives premium, tax or fees back to the client. Enter its amounts as positive.",
    },
    account,
    policy,
    f("number", "Invoice number", "text", true),
    f("issueDate", "Invoice date", "date", true),
    f("dueDate", "Due date", "date", true),
    f("lines", "Invoice items", "lines", true),
    f("commissionCents", "Agency commission", "money"),
    notes,
  ],
  payments: [],
  commissions: [
    account,
    policy,
    f("carrier", "Carrier", "text", true),
    f("transaction", "Transaction", "select", true, [
      "new_business",
      "renewal",
      "endorsement",
      "cancellation",
      "adjustment",
    ]),
    f("transactionDate", "Transaction date", "date", true),
    f("premiumCents", "Transaction premium", "signedMoney", true),
    f("expectedCents", "Expected commission", "signedMoney", true),
    f("producerId", "Producer", "member"),
    f("producerShareBps", "Producer share", "percent"),
    notes,
  ],
  journals: [],
  statements: [],
  producerpay: [],
  accounting: [],
  // Suggestions have their own screen (suggestions.tsx), not the generic editor.
  suggestions: [],
  // Forms and their submissions have their own screens (forms.tsx).
  forms: [],
  formsubmissions: [],
};
/** Where the carrier's confirmation is, for a policy added as already issued. */
export const issuedEvidence: FieldSpec[] = [
  span({
    ...f("sourceReference", "Carrier confirmation", "text", true),
    hint: "What confirms it and where to find it: the declarations page, a binder or an email.",
  }),
  span(f("sourceDocumentId", "Issued policy document", "document")),
];
const returnPremium: FieldSpec = {
  ...f("returnPremiumCents", "Return premium", "money"),
  hint: "What the carrier gives back for the rest of the term. Leave it blank if you don't know yet, and enter 0 if nothing comes back.",
};
/** Who earns one transaction and at what share, whatever their rate is. */
const allocation = [
  f("producerId", "Producer", "member"),
  f("producerShareBps", "Producer share", "percent", true),
];
export const actionFields: Record<string, FieldSpec[]> = {
  "policyChange.review": [
    f(
      "reviewed",
      "I reviewed the endorsement against the current policy",
      "check",
      true,
    ),
  ],
  "policy.nonrenew": [
    f("noticeDate", "Notice received date", "date", true),
    f("sourceReference", "Carrier notice reference", "text", true),
  ],
  "policy.withdrawNonrenewal": [
    f("sourceReference", "Carrier withdrawal confirmation", "text", true),
  ],
  "commission.adjust": [
    f("date", "Adjustment date", "date", true),
    f("premiumDeltaCents", "Premium adjustment", "signedMoney", true),
    f("commissionDeltaCents", "Commission adjustment", "signedMoney", true),
    f("sourceReference", "Carrier adjustment reference", "text", true),
  ],
  "journal.reverseCommission": [
    f("date", "Reversal date", "date", true),
    f("sourceReference", "Correction reference", "text", true),
  ],
  "commission.settle": [],
  "commission.allocate": allocation,
  "invoice.allocate": allocation,
  "policy.issue": [
    f(
      "sourceReference",
      "Carrier confirmation / source reference",
      "text",
      true,
    ),
    f("sourceDocumentId", "Issued policy document", "document"),
  ],
  "policy.endorse": [
    f("effectiveDate", "Endorsement effective date", "date", true),
    f("premiumDeltaCents", "Additional / return premium", "signedMoney", true),
    f("sourceReference", "Carrier endorsement reference", "text", true),
    f("sourceDocumentId", "Endorsement document", "document"),
  ],
  "policy.correct": [
    ...fields.policies,
    f("sourceReference", "Carrier / source reference"),
    f("sourceDocumentId", "Policy document", "document"),
  ].sort((a, b) => Number(a.key === "notes") - Number(b.key === "notes")),
  "policy.void": [],
  "policy.cancel": [
    f("effectiveDate", "Cancellation effective date", "date", true),
    f("sourceReference", "Carrier cancellation reference", "text", true),
    returnPremium,
  ],
  "policy.returnPremium": [{ ...returnPremium, required: true, hint: "" }],
  "policy.reinstate": [
    {
      ...f(
        "effectiveDate",
        "Carrier-confirmed reinstatement date",
        "date",
        true,
      ),
      hint: "Use the date on the carrier confirmation. The cancellation interval stays in history; equal cancellation and reinstatement dates record no lapse.",
    },
    f("sourceReference", "Carrier reinstatement reference", "text", true),
    f("sourceDocumentId", "Reinstatement document", "document"),
  ],
  "policy.renew": [
    f("number", "Renewal policy number", "text", true),
    f("effectiveDate", "New term effective date", "date", true),
    f("expirationDate", "New term expiration date", "date", true),
    f("premiumCents", "New term premium", "money", true),
    // Shown when this term has them, because the next one starts with the same.
    f("taxCents", "Taxes", "money"),
    f("feeCents", "Fees", "money"),
  ],
  "renewal.close": [
    {
      ...f("stage", "Outcome", "select", true, ["renewed", "partial", "lost"]),
      hint: "Partial: some of the policies were renewed and the others were not.",
    },
    f("replacementPolicyIds", "Issued replacement terms", "policies"),
  ],
  "service.complete": [f("resolution", "How was this resolved?", "long", true)],
  "certificate.reissue": [
    f(
      "policyIds",
      "Replacement policy terms (choose explicitly)",
      "policies",
      true,
    ),
    f("requestedDate", "Requested date", "date", true),
  ],
  "certificate.issue": [
    f("documentId", "Reviewed certificate PDF", "document", true),
    {
      ...f(
        "reviewed",
        "I reviewed the final certificate and policy terms",
        "check",
        true,
      ),
      hint: "Records issuance of the reviewed PDF. Delivery to the holder is a separate workflow.",
    },
  ],
  "invoice.post": [
    {
      ...f("date", "Posting date", "date", true),
      hint: "The month this belongs to in your books, usually the invoice date.",
    },
  ],
  "invoice.void": [
    {
      ...f("date", "Void date", "date", true),
      hint: "On or after the posting date, and no later than today.",
    },
  ],
  "payment.reverse": [
    {
      ...f("date", "Reversal date", "date", true),
      hint: "Use a date on or after the original payment and no later than today.",
    },
  ],
  "commission.receive": [
    f("amountCents", "Commission received / returned", "signedMoney", true),
    f("date", "Statement date", "date", true),
    f("statementReference", "Carrier statement reference", "text", true),
    {
      ...f("accepted", "This is all the carrier will pay", "check"),
      hint: "Closes the difference from what was expected. Say why below.",
    },
  ],
};
/** Everyone else completes a policy's details; its identity and money need a manager. */
export const correctable = (role: string) =>
  actionFields["policy.correct"].filter(
    ({ key }) =>
      role === "admin" ||
      role === "manager" ||
      (POLICY_DETAIL_FIELDS as readonly string[]).includes(key),
  );
export const actionLabels: Record<string, string> = {
  "accessKey.create": "Created an access key",
  "accessKey.revoke": "Revoked an access key",
  "account.startWorkflow": "Start workflow",
  "account.bulkAssign": "Assign account team",
  "policy.issueMany": "Accept draft terms",
  "account.consolidate": "Consolidate accounts",
  "account.undoConsolidation": "Undo account consolidation",
  "policyChange.apply": "Apply due endorsement",
  "policyChange.review": "Review against current policy",
  "policyChange.withdraw": "Withdraw scheduled endorsement",
  "policy.nonrenew": "Record nonrenewal notice",
  "policy.withdrawNonrenewal": "Withdraw nonrenewal notice",
  "commission.adjust": "Create linked adjustment",
  "commission.settle": "Close the difference",
  "journal.reverseCommission": "Reverse commission receipt",
  "policy.add": "Add issued policy",
  "policy.service": "Start policy servicing",
  "service.progress": "Record service activity",
  "policy.issue": "Record issued policy",
  "policy.endorse": "Record endorsement",
  "policy.cancel": "Record cancellation",
  "policy.returnPremium": "Record return premium",
  "policy.reinstate": "Record reinstatement",
  "policy.correct": "Correct details",
  "policy.void": "Void · entered in error",
  "policy.renew": "Create next term",
  "template.approve": "Approved application template",
  "template.map": "Mapped certificate fields",
  "opportunity.download": "Review carrier download",
  "opportunity.binding": "Record proposal or binding review",
  "opportunity.market": "Record market activity",
  "opportunity.prepare": "Prepare opportunity document",
  "opportunity.close": "Close opportunity",
  "opportunity.sell": "Record sale",
  "opportunity.reschedule": "Change opportunity follow-up",
  "renewal.open": "Open renewal",
  "renewal.market": "Renewal marketing",
  "renewal.review": "Renewal premium review",
  "renewal.close": "Close renewal",
  "task.complete": "Complete task",
  "task.reopen": "Reopen task",
  "service.complete": "Complete request",
  "certificate.issue": "Record issued certificate",
  "certificate.void": "Void certificate",
  "certificate.reissue": "Create reissue request",
  "invoice.post": "Post invoice",
  "invoice.void": "Void invoice",
  "payment.record": "Record payment",
  "payment.recordMany": "Record payment",
  "payment.reverse": "Reverse payment",
  "commission.receive": "Reconcile commission",
  "commission.allocate": "Set producer share",
  "invoice.allocate": "Set producer share",
  "producerpay.approve": "Approved producer statement",
  "producerpay.pay": "Paid producer statement",
  "producerpay.void": "Voided producer statement",
  "accounting.configure": "Changed accounting setup",
  "accounting.close": "Closed the books",
  "accounting.reopen": "Reopened the books",
  "accounting.export": "Exported to QuickBooks",
  "statement.post": "Post matched rows",
  "statement.match": "Match statement row",
  "form.publish": "Published form",
  "form.pause": "Paused form",
  "formSubmission.receive": "Form submission received",
  "formSubmission.file": "Filed form submission",
  "formSubmission.dismiss": "Dismissed form submission",
  "formSubmission.reopen": "Reopened form submission",
  archive: "Archive record",
  restore: "Restore record",
};
/** An action as its button and dialog name it for this record. */
export const actionLabel = (action: string, initial?: Record<string, unknown>) =>
  action === "commission.settle" && initial?.accepted === false
    ? "Reopen the difference"
    : actionLabels[action];
/** What each action did, for histories. The rest already read that way. */
const eventLabels: Record<string, string> = {
  create: "Record added",
  update: "Record updated",
  archive: "Record archived",
  restore: "Record restored",
  "workspace.configure": "Agency settings changed",
  "account.startWorkflow": "Workflow started",
  "account.bulkAssign": "Account team assigned",
  "account.consolidate": "Accounts consolidated",
  "account.undoConsolidation": "Account consolidation undone",
  "policy.add": "Issued policy added",
  "policy.issue": "Policy issued",
  "policy.issueMany": "Policy issued with other imported terms",
  "policy.endorse": "Endorsement recorded",
  "policy.cancel": "Cancellation recorded",
  "policy.returnPremium": "Return premium recorded",
  "policy.reinstate": "Reinstatement recorded",
  "policy.nonrenew": "Nonrenewal notice recorded",
  "policy.withdrawNonrenewal": "Nonrenewal notice withdrawn",
  "policy.correct": "Policy details corrected",
  "policy.void": "Policy voided as entered in error",
  "policy.renew": "Next term created",
  "policy.service": "Policy servicing started",
  "policyChange.apply": "Due endorsement applied",
  "policyChange.review": "Scheduled endorsement reviewed",
  "policyChange.withdraw": "Scheduled endorsement withdrawn",
  "carrier.assign": "Download check assigned",
  "carrier.respond": "Download check updated",
  "carrier.reconcile": "Carrier changes reviewed",
  "opportunity.download": "Carrier download reviewed",
  "opportunity.binding": "Proposal or binding review recorded",
  "opportunity.market": "Market activity recorded",
  "opportunity.prepare": "Opportunity document prepared",
  "opportunity.close": "Opportunity closed",
  "opportunity.sell": "Sale recorded",
  "opportunity.reschedule": "Opportunity follow-up changed",
  "renewal.open": "Renewal opened",
  "renewal.market": "Renewal marketing updated",
  "renewal.review": "Renewal review updated",
  "renewal.checkIn": "Renewal check-in saved",
  "renewal.close": "Renewal closed",
  "task.complete": "Task completed",
  "task.reopen": "Task reopened",
  "task.followUp": "Follow-ups updated",
  "reminder.deliver": "Reminder processed",
  "reminder.snooze": "Reminder snoozed",
  "reminder.dismiss": "Reminder dismissed",
  "reminder.retry": "Reminder retried",
  "correspondence.file": "Email filed",
  "service.progress": "Service activity recorded",
  "service.complete": "Service request completed",
  "certificate.prepare": "Certificate prepared",
  "certificate.issue": "Certificate issued",
  "certificate.deliver": "Certificate delivery recorded",
  "certificate.void": "Certificate voided",
  "certificate.reissue": "Certificate reissue requested",
  "template.revoke": "Template revoked",
  "invoice.post": "Invoice posted",
  "invoice.void": "Invoice voided",
  "invoice.allocate": "Producer share set",
  "payment.record": "Payment recorded",
  "payment.recordMany": "Payment recorded",
  "payment.reverse": "Payment reversed",
  "commission.receive": "Commission reconciled",
  "commission.adjust": "Commission adjustment created",
  "commission.settle": "Commission difference reviewed",
  "commission.allocate": "Producer share set",
  "journal.reverseCommission": "Commission receipt reversed",
  "statement.match": "Statement row matched",
  "statement.post": "Matched statement rows posted",
  "suggestion.vote": "Voted on a suggestion",
  "suggestion.respond": "Answered a suggestion",
};
export const eventLabel = (action: string) =>
  eventLabels[action] || actionLabels[action] || human(action);
