import {
  carrierNames,
  emailBlanks,
  fillEmailTemplate,
  type AmsEmailField,
  type AmsEmailTemplate,
  type AmsMailboxProvider,
  type AmsOutgoingMessage,
} from "@openams/contracts";
import { isHeicName } from "../photo-types";
import { sameAccount } from "./account-identity-model";
import { dateLabel, type AgencySession, type AmsRecord, type Book } from "./model";

type Account = AmsRecord<"accounts">;
/** What the composer opens with: a fresh email, one about a record, or a saved draft. */
export type EmailStart = {
  policyId?: string;
  documentId?: string;
  replyTo?: AmsRecord<"correspondence">;
  to?: string;
  draft?: AmsOutgoingMessage;
};
export type EmailFields = {
  policyId: string;
  replyToId: string | null;
  to: string;
  cc: string;
  subject: string;
  body: string;
  documentIds: string[];
  followUpDate: string;
};
export const MAIL_RETURN_KEY = "openams:mail-return";
export const mailProviderName = (provider: AmsMailboxProvider) =>
  provider === "gmail" ? "Gmail" : "Microsoft 365";

const ADDRESS = /[^\s<>,;"]+@[^\s<>,;"]+\.[^\s<>,;"]+/g;
/** Splits what a person typed, keeping anything that is not an address so they see it. */
export function parseAddresses(value: string) {
  const parts = value.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean);
  const addresses: string[] = [];
  const invalid: string[] = [];
  for (const part of parts) {
    const found = part.match(ADDRESS);
    if (found?.length !== 1) invalid.push(part);
    else if (!addresses.some((a) => a.toLowerCase() === found[0].toLowerCase()))
      addresses.push(found[0]);
  }
  return { addresses, invalid };
}
export const addAddress = (value: string, address: string) =>
  parseAddresses(value).addresses.some(
    (a) => a.toLowerCase() === address.toLowerCase(),
  )
    ? value
    : [value.trim().replace(/[,;]+$/, ""), address].filter(Boolean).join(", ");

const contactsOf = (book: Book, account: Account) =>
  ((book.contacts || []) as AmsRecord<"contacts">[])
    .filter(
      (c) => !c.archivedAt && sameAccount(book, c.data.accountId, account.id),
    )
    .sort((a, b) => Number(b.data.primary) - Number(a.data.primary));
export const policiesOf = (book: Book, account: Account) =>
  ((book.policies || []) as AmsRecord<"policies">[])
    .filter(
      (p) => !p.archivedAt && sameAccount(book, p.data.accountId, account.id),
    )
    .sort((a, b) => b.data.effectiveDate.localeCompare(a.data.effectiveDate));
export const documentsOf = (book: Book, account: Account) =>
  ((book.documents || []) as AmsRecord<"documents">[])
    .filter(
      (d) => !d.archivedAt && sameAccount(book, d.data.accountId, account.id),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** What the recipient gets: an iPhone photo goes out as a JPEG they can open. */
export const attachedAs = ({ name }: { name: string }) =>
  isHeicName(name)
    ? { name: name.replace(/\.hei[cf]$/i, "") + ".jpg", note: `JPEG copy of ${name}` }
    : { name, note: "" };

/** People on the account, then the policy's carrier, each with an address on record. */
export function suggestedRecipients(book: Book, account: Account, policyId: string) {
  const policy = policiesOf(book, account).find((p) => p.id === policyId);
  const carrier =
    policy &&
    ((book.carriers || []) as AmsRecord<"carriers">[]).find(
      (c) =>
        !c.archivedAt &&
        (c.id === policy.data.carrierId ||
          (!policy.data.carrierId && carrierNames(c.data).includes(carrierNames({ name: policy.data.carrier, aliases: [] })[0]!))),
    );
  const rows = [
    ...contactsOf(book, account).map((c) => ({
      name: c.data.name,
      email: c.data.email,
    })),
    ...(carrier
      ? [
          { name: `${carrier.data.name} submissions`, email: carrier.data.submissionEmail },
          ...carrier.data.contacts.map((c) => ({
            name: `${c.name}, ${carrier.data.name}`,
            email: c.email,
          })),
        ]
      : []),
  ].filter((r) => r.email);
  return rows.filter(
    (row, index) =>
      rows.findIndex((r) => r.email.toLowerCase() === row.email.toLowerCase()) === index,
  );
}

export function templateValues(
  book: Book,
  account: Account,
  session: Pick<AgencySession, "actor" | "workspaceName">,
  policyId: string,
): Partial<Record<AmsEmailField, string>> {
  const policy = policiesOf(book, account).find((p) => p.id === policyId)?.data;
  return {
    account: account.data.name,
    contact: contactsOf(book, account)[0]?.data.name,
    sender: session.actor.name,
    agency: session.workspaceName,
    ...(policy && {
      policy: policy.number,
      line: policy.line,
      carrier: policy.carrier,
      effective: dateLabel(policy.effectiveDate),
      expiration: dateLabel(policy.expirationDate),
    }),
  };
}
/** A saved signature replaces the template's own sign-off, so there is never both. */
export function applyTemplate(
  template: Pick<AmsEmailTemplate, "subject" | "body">,
  values: Partial<Record<AmsEmailField, string>>,
  signature: string,
) {
  const signOff = /\{\{\s*sender\s*\}\}\s*\{\{\s*agency\s*\}\}\s*$/;
  const body = signature
    ? signOff.test(template.body)
      ? template.body.replace(signOff, () => signature)
      : `${template.body}\n\n${signature}`
    : template.body;
  return {
    subject: fillEmailTemplate(template.subject, values).replace(/\s*[\r\n]+\s*/g, " "),
    body: fillEmailTemplate(body, values),
  };
}

const senderAddress = (value: string) => value.match(ADDRESS)?.[0] ?? "";
export function startingFields(start: EmailStart, signature: string): EmailFields {
  const { draft, replyTo } = start;
  if (draft)
    return {
      policyId: draft.policyId ?? "",
      replyToId: draft.replyToId,
      to: draft.to.join(", "),
      cc: draft.cc.join(", "),
      subject: draft.subject,
      body: draft.body,
      documentIds: draft.documentIds,
      followUpDate: draft.followUpDate ?? "",
    };
  const subject = replyTo?.data.subject ?? "";
  return {
    policyId: start.policyId ?? replyTo?.data.policyId ?? "",
    replyToId: replyTo?.id ?? null,
    // Answering your own sent email goes to its recipients, not back to you.
    to: replyTo
      ? replyTo.data.direction === "outbound"
        ? parseAddresses(replyTo.data.to).addresses.join(", ")
        : senderAddress(replyTo.data.from)
      : (start.to ?? ""),
    cc: "",
    subject: subject && !/^re:/i.test(subject) ? `Re: ${subject}`.slice(0, 500) : subject,
    body: signature ? `\n\n${signature}` : "",
    documentIds: start.documentId ? [start.documentId] : [],
    followUpDate: "",
  };
}

/** The first thing to fix before this can be reviewed for sending, or null. */
export function emailProblem(fields: EmailFields): string | null {
  const to = parseAddresses(fields.to),
    cc = parseAddresses(fields.cc);
  const invalid = [...to.invalid, ...cc.invalid];
  if (invalid.length) return `Check this address: ${invalid[0]}`;
  if (!to.addresses.length) return "Add at least one recipient.";
  if (!fields.subject.trim()) return "Add a subject.";
  if (!fields.body.trim()) return "Write a message.";
  const blanks = emailBlanks(`${fields.subject}\n${fields.body}`);
  return blanks.length ? `Fill in ${blanks.join(", ")}.` : null;
}

/** What may honestly be said about an email in each state. */
export function emailState(message: AmsOutgoingMessage): {
  label: string;
  detail: string;
  tone: "quiet" | "attention" | "done";
} {
  switch (message.status) {
    case "draft":
      return {
        label: "Draft",
        detail: message.error?.message ?? "Not sent.",
        tone: message.error ? "attention" : "quiet",
      };
    case "sending":
      return {
        label: "Sending",
        detail: "Waiting for your mailbox provider to answer.",
        tone: "quiet",
      };
    case "uncertain":
      return {
        label: "Check your Sent folder",
        detail: `Your mailbox provider did not confirm this email, so it may or may not have gone. Look in the Sent folder of ${message.from} before doing anything else.`,
        tone: "attention",
      };
    case "discarded":
      return { label: "Discarded", detail: "Not sent.", tone: "quiet" };
    case "sent":
      return {
        label: message.error ? "Sent, not finished filing" : "Sent",
        detail: message.error
          ? `This email was sent. ${message.error.message}`
          : message.sentConfirmedBy === "author"
            ? "You confirmed this email is in your Sent folder. It is filed on the account."
            : "Your mailbox provider accepted this email. It is filed on the account. Acceptance does not prove delivery, so watch your inbox for a bounce.",
        tone: message.error ? "attention" : "done",
      };
  }
}
