# Email from the record (pre-release)

Staff can write an email on an account, policy term, contact, document or filed
email, review it, and send it from **their own** Gmail or Microsoft 365 mailbox.
The sent message is then filed on the account. No real provider connection has been
tested yet: automated tests and browser checks use fictional answers. Pilot with
authorized test mailboxes before sending real client email.

## Write, review, send

1. Choose **Write email** on an account, or on a policy term, contact or document.
   Choose **Reply** on a filed email to keep its thread.
   Other screens open the same message already written: a bind request, a market packet
   or follow-up, a loss run request, an endorsement request, a policy delivery and a
   certificate. After it is sent, the record it was written for has the date, recipient
   and reference filled in for the person to save.
2. Start blank or from a template. Templates fill in from the record. A value the
   record does not have stays visible, such as `{{policy}}`, and blocks sending.
3. Add recipients. Suggestions come from the account's contacts and, once a policy
   is chosen, its entry in [Carriers and markets](carriers-and-markets.md).
4. Attach documents already on the account, and set a follow-up date if needed.
5. **Review and send** shows the sender, recipients, attachments and text. Nothing
   leaves until the person presses **Send** there.

Drafts are private to their author. A sent email becomes account correspondence
that everyone with account access can read. Attachments are linked to their
existing documents, not copied. An iPhone (HEIC) photo goes out as a JPEG copy, up to
2,400 pixels a side; the original stays on the account. A follow-up date creates a task
for the sender.

Without a connected mailbox, **Download draft** produces an `.eml` file to open in a
mail program. OpenAMS does not record that as sent. File the sent email on the
account afterwards.

## What "sent" means

| State | Meaning |
| --- | --- |
| Draft | Nothing has left. A refusal by the provider returns the email here with the reason. |
| Sending | Handed to the provider moments ago. |
| Check your Sent folder | The provider did not answer, or the server stopped. The email may or may not have gone. |
| Sent | The provider accepted the email, or its author found it in their Sent folder. |

Acceptance is not proof of delivery. OpenAMS does not track delivery, bounces or
opens; bounces arrive in the sender's own inbox.

OpenAMS never retries by itself. It saves the exact message before contacting the
provider, so an interrupted send can only become **Check your Sent folder**. The
author then chooses **It is in my Sent folder**, which files it, or **It was not
sent**, which returns the draft. If filing fails after sending, the email stays
marked sent and **File it again** files the saved copy without sending.

Unfinished email appears on its account for its author. An unconfirmed or unfiled
email is also linked from every other account the author opens.

## Permissions

Each person connects their own mailbox, separately from
[Incoming mail](mailboxes.md). The two grants are never interchangeable.

- Administrators, managers, members and accountants can write and send. Viewers
  cannot. Only administrators and managers change agency templates.
- Gmail requests `gmail.send` with the person's verified address. This permission
  cannot read mail. Google classes it as sensitive, so an application open to other
  organizations needs [verification](https://developers.google.com/workspace/gmail/api/auth/scopes).
- Microsoft requests delegated `Mail.Send`, `User.Read` and `offline_access`.
  Microsoft remembers consent per person and application. If the same person also
  connected Incoming mail, Microsoft may issue tokens that cover both.
- **Stop sending from** deletes the stored permission. Drafts and filed email stay.
  Remove the application in the mailbox account to end the consent itself.

## Deployment settings

Complete the [Incoming mail settings](mailboxes.md#deployment-settings) for one or
both providers, add the permission above to the same provider application, then set
`AMS_MAILBOX_SEND=1` on the API process. The redirect addresses are the same.
Without this setting nobody can connect a mailbox for sending and drafts still work.
The standard local demo launcher does not pass these settings, and demo agencies
cannot send.

## Backup and recovery

Local backups include drafts, the saved copy of each attempted email and encrypted
permissions. After restoring an older backup, an email sent since then may appear as
a draft again. Check your Sent folder before sending any draft from before the
restore. The ordinary record export includes filed email but not drafts, templates
or permissions.

## Current limits

- Plain text only. Up to 20 recipients in each of To and Cc, no Bcc, 20
  attachments (8 of them HEIC photos) and 100 unfinished emails per person.
- A Gmail message can be 20 MB. Microsoft 365 accepts about 2 MB of attachments
  through this route; download the draft for anything larger.
- One mailbox per provider per person. Shared and delegated mailboxes, scheduled
  sending, mail merge, text messages and delivery tracking are not included.
- Sent mail also reaches Incoming mail if the chosen folder contains it. The copy
  the provider returns can differ from the one filed here, so dismiss it there.

Run `npm run check` and `npm run test:firebase --workspace @openams/api`. Before
rollout, verify consent, a send with an attachment, a refusal, a revoked permission
and a reply against authorized test mailboxes for **both** providers.
