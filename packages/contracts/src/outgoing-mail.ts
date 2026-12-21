import type { AmsMailboxError, AmsMailboxProvider } from "./mailbox.js";

/**
 * draft: nothing has left. sending: handed to the provider moments ago.
 * uncertain: the provider never answered, so the person must check their Sent
 * folder. sent: the provider accepted it (or its author confirmed it), which is
 * not proof of delivery. discarded: put away unsent.
 */
export type AmsOutgoingStatus =
  "draft" | "sending" | "uncertain" | "sent" | "discarded";
export interface AmsMailSender {
  id: string;
  revision: number;
  provider: AmsMailboxProvider;
  address: string;
  state: "connected" | "disconnected";
  signature: string;
}
export interface AmsEmailTemplate {
  id: string;
  revision: number;
  name: string;
  subject: string;
  body: string;
}
export interface AmsOutgoingMessage {
  id: string;
  revision: number;
  accountId: string;
  policyId: string | null;
  replyToId: string | null;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  documentIds: string[];
  followUpDate: string | null;
  status: AmsOutgoingStatus;
  updatedAt: string;
  /** The address the last attempt went out from, and when it was made. */
  from: string | null;
  attemptedAt: string | null;
  /** Who says it was sent: the provider's answer, or the author after checking. */
  sentConfirmedBy: "provider" | "author" | null;
  correspondenceId: string | null;
  followUpTaskId: string | null;
  error: AmsMailboxError;
}
export interface AmsOutgoingMail {
  /** This person's unfinished email, across accounts. */
  items: AmsOutgoingMessage[];
  senders: AmsMailSender[];
  templates: AmsEmailTemplate[];
  /** Providers this deployment allows people to send through. Empty: drafts only. */
  providers: AmsMailboxProvider[];
}

/** What a template may use. A name with no value on the record stays visible. */
export const AMS_EMAIL_FIELDS = {
  account: "Account name",
  contact: "Contact name",
  policy: "Policy number",
  line: "Line of business",
  carrier: "Carrier",
  effective: "Effective date",
  expiration: "Expiration date",
  sender: "Your name",
  agency: "Agency name",
} as const;
export type AmsEmailField = keyof typeof AMS_EMAIL_FIELDS;

export function fillEmailTemplate(
  text: string,
  values: Partial<Record<AmsEmailField, string>>,
) {
  return text.replace(/\{\{\s*([a-z]+)\s*\}\}/g, (whole, name: string) =>
    Object.hasOwn(AMS_EMAIL_FIELDS, name)
      ? values[name as AmsEmailField]?.trim() || `{{${name}}}`
      : whole,
  );
}
/** Blanks still waiting for a person. An email with any of these is not sent. */
export const emailBlanks = (text: string) => [
  ...new Set(text.match(/\{\{[^{}]*\}\}/g) ?? []),
];

export const AMS_EMAIL_STARTERS: Omit<AmsEmailTemplate, "revision">[] = [
  {
    id: "starter_information",
    name: "Ask the client for information",
    subject: "Information needed for {{account}}",
    body: "Hello {{contact}},\n\nWe need the following to keep working on your insurance:\n\n- {{what is needed}}\n\nPlease reply to this email with the information or attach the documents.\n\nThank you,\n{{sender}}\n{{agency}}",
  },
  {
    id: "starter_renewal",
    name: "Start a renewal with the client",
    subject: "Your {{line}} policy expires {{expiration}}",
    body: "Hello {{contact}},\n\nYour {{line}} policy {{policy}} with {{carrier}} expires on {{expiration}}. Before we review the renewal, please tell us about any changes to your operations, property, vehicles, payroll or drivers.\n\nNothing about your current coverage changes because of this email.\n\nThank you,\n{{sender}}\n{{agency}}",
  },
  {
    id: "starter_submission",
    name: "Send a submission to a market",
    subject: "Submission: {{account}}, {{line}}, effective {{effective}}",
    body: "Hello,\n\nPlease review the attached submission for {{account}}. We are looking for {{line}} terms effective {{effective}}.\n\nLet us know if you need anything else to quote.\n\nThank you,\n{{sender}}\n{{agency}}",
  },
  {
    id: "starter_lossruns",
    name: "Request loss runs",
    subject: "Loss run request: {{account}}, policy {{policy}}",
    body: "Hello,\n\nPlease send currently valued loss runs for {{account}}, {{line}} policy {{policy}}, for the current term and all prior terms you have.\n\nThank you,\n{{sender}}\n{{agency}}",
  },
  {
    id: "starter_documents",
    name: "Send policy documents",
    subject: "Documents for policy {{policy}}",
    body: "Hello {{contact}},\n\nThe documents for your {{line}} policy {{policy}} are attached. Please review them and tell us if anything needs to be corrected.\n\nThank you,\n{{sender}}\n{{agency}}",
  },
];
