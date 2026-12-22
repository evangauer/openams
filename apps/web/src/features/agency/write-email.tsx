"use client";
import { useState, type SyntheticEvent } from "react";
import { Mail } from "lucide-react";
import { canonicalAccountId } from "./account-identity-model";
import { EmailComposer } from "./email-composer";
import { sentEmail, type EmailStart, type SentEmail } from "./email-model";
import { AccountHistory } from "./history";
import {
  findAccount,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";

export interface WriteEmailProps {
  /** What the email opens with. */
  start: () => EmailStart;
  accountId: string;
  book: Book;
  session: AgencySession;
  /** Puts the filed email into the open workspace. */
  filed: (records: AmsRecord[]) => void;
  /** The email went out, so the record it was written for can be filled in. */
  sent?: (email: SentEmail) => void;
  label?: string;
  className?: string;
}

/** Where the account, its addresses and the filed copy of an email come from. */
export type EmailHost = Pick<
  WriteEmailProps,
  "accountId" | "book" | "session" | "filed"
>;

/** The composer sits in the React tree of the form it opens from, not in its page. */
const contain = (event: SyntheticEvent) => event.stopPropagation();

/** Opens the composer with prepared wording from inside another form. */
export function WriteEmail({
  start,
  accountId,
  book,
  session,
  filed,
  sent,
  label = "Write email",
  className = "agency-button",
}: WriteEmailProps) {
  const [email, setEmail] = useState<EmailStart | null>(null);
  const account = findAccount(book, canonicalAccountId(book, accountId));
  if (!session.outgoingMailEnabled || !account || account.archivedAt)
    return null;
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => setEmail(start())}
      >
        <Mail size={15} aria-hidden="true" />
        {label}
      </button>
      {email && (
        <div className="email-host" onSubmit={contain} onChange={contain} onInput={contain}>
          <AccountHistory accountId={account.id}>
            <EmailComposer
              start={email}
              account={account}
              book={book}
              session={session}
              saved={(records) => {
                filed(records);
                const message = records.find(
                  (r): r is AmsRecord<"correspondence"> =>
                    r.kind === "correspondence",
                );
                if (message) sent?.(sentEmail(message, session.timeZone));
              }}
              close={() => setEmail(null)}
            />
          </AccountHistory>
        </div>
      )}
    </>
  );
}

/** Prepared wording to email from here, or to copy into a carrier's portal. */
export function EmailDraft({
  text,
  start,
  ...email
}: Omit<WriteEmailProps, "start"> & {
  text: string;
  start: Omit<EmailStart, "body">;
}) {
  const [note, setNote] = useState("");
  return (
    <>
      <p>{text}</p>
      <div className="email-actions">
        <WriteEmail {...email} start={() => ({ ...start, body: text })} />
        <button
          type="button"
          className="agency-button quiet"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setNote("Copied. Nothing has been sent.");
            } catch {
              setNote("Select the text above to copy it.");
            }
          }}
        >
          Copy text
        </button>
      </div>
      <small role="status">{note}</small>
    </>
  );
}
