# OpenAMS Roadmap

OpenAMS is building a modern, open agency management system for U.S. independent
P&C agencies. This roadmap is a living document: it separates what exists from
what is planned. The fastest way to influence it is to
[open an issue](https://github.com/evangauer/openams/issues).

_Last reviewed: December 22, 2026._

## Available now

- Accounts (prospects and clients), contacts, addresses and producer/CSR ownership
- Policies with carriers, terms, coverages and premium
- Renewals that [open by themselves](docs/opportunities.md#renewals-that-open-by-themselves)
  before a policy expires, with owner, stage, due dates and follow-ups
- Servicing tasks and requests with assignment and due dates
- [Pipeline report](docs/opportunities.md#report-on-results-by-period) for any period: hit ratio, wins and losses by producer, source, line, loss reason and carrier, and lost business by the month it next expires
- [Carrier and market directory](docs/carriers-and-markets.md): carriers, wholesalers and MGAs with contacts, submission address, lines and commission terms, suggested on submissions and policies and used to group the pipeline report
- Claims reported to the agency, with status, adjuster, reserve and follow-up
- Documents and correspondence filed to the account, with history
- [Search](docs/large-agencies.md#search) across accounts, notes, filed email and the text
  inside files
- [Carrier file inbox](docs/carrier-files.md) for manual uploads, paired folders and [direct sender uploads](docs/carrier-files.md#receive-direct-deliveries) with receipt and expected delivery checks
- [Download reconciliation](docs/carrier-files.md#reconcile-an-issuance-download) for new business and renewals, with manager review, holds and resolution history
- [Download exceptions](docs/carrier-files.md#manage-download-exceptions) with automatic assignment, staff follow-up and an agency queue for overdue work and manager review
- [Policy changes from carrier files](docs/carrier-files.md#check-and-record-policy-changes): new business, renewals, endorsements, cancellations and reinstatements in structured batches are checked against policies and can be recorded on the policy after a manager's review, with premium differences, duplicates and repeat cancellations flagged. New business is added only to an account a manager chooses. OpenAMS records changes by itself only for the types a manager [turns on](docs/carrier-files.md#let-openams-record-chosen-types)
- [Download layouts](docs/carrier-files.md#read-changes-from-a-download): an agency-supplied layout lets OpenAMS read each transaction's type, dates and amounts from a stored download, and [read and check it as it arrives](docs/carrier-files.md#read-downloads-as-they-arrive) when a manager turns that on. A reading or a check changes no policy. No layout is bundled
- CSV import with a dry run before anything is saved, owners named by their sign-in email, and full export
- [Accepting an imported book](docs/migration-reconciliation.md#accept-imported-terms): a manager records issuance for the draft terms that agree with their source rows, in sets of 50 saved whole or not at all
- [Access keys](docs/access-keys.md) for AI assistants and scripts: read-only or read and
  write keys that act as the person who created them, over the Model Context Protocol.
  Reading, everyday data entry and imports only; policy servicing, certificates and
  accounting stay in the workspace
- [Hosted forms](docs/forms.md): public intake forms for 15 lines of business, with
  file uploads, a review queue and one-step filing to an account
- [Application preparation](docs/application-forms.md) for compatible, authorized
  agency-supplied PDFs, including reviewed ACORD applications in market packets
- Certificates with agency-supplied authorized templates, holder management,
  reviewed PDFs, issuance snapshots, external-delivery records and linked reissue
  requests. OpenAMS distributes no licensed forms and does not send the certificate
  ([scope and limitations](docs/certificates.md))
- [Agency-bill accounting](docs/accounting.md): invoices, returns, client, carrier and tax
  payments, and what each policy holds in the trust account
- [Direct-bill commission statements](docs/accounting.md#direct-billed-policies):
  expected vs received, matching and exceptions that need review
- [Producer pay](docs/accounting.md#producer-pay): new and renewal rates, statements and
  what a cancellation takes back
- [Month close and a journal file for QuickBooks](docs/accounting.md#the-books) Online or
  Desktop. The file follows Intuit's published format and hasn't been imported into a
  QuickBooks company yet
- Email filing to accounts: optional read-only Gmail and Microsoft 365 connections
  with a shared review queue, manual sync and opt-in scheduled recovery.
  Provider setup and a pilot with authorized test mailboxes are still required
  ([setup and current limits](docs/mailboxes.md))
- Email from the record: templates, attachments and follow-ups, sent from each
  person's own mailbox after review and filed on the account. Off by default; a
  pilot with authorized test mailboxes is still required
  ([setup and current limits](docs/outgoing-email.md))
- [Client portal](docs/client-portal.md) under the agency's own name, for policies, shared
  documents, requests and files. Off by default; a pilot with invited clients is still
  required ([setup and current limits](docs/hosted-client-portal.md))
- Firebase self-hosting with email-link sign-in, Firestore and Cloud Storage
  ([deployment options](docs/self-hosting-options.md))
- [OpenAMS Cloud](https://openams.com), the hosted version run by the maintainers
- A [public demo](https://demo.openams.com) with fictional data
  ([how it works](docs/public-demo.md))

## Next

None of these exist yet.

- Self-hosting with Docker Compose and PostgreSQL
- Versioned REST API and signed webhooks
- Migration guides from common agency systems

## Later

These aren't supported yet.

- Bank feeds, installment plans and commission split between producers
- Automated pickup and acknowledgement through authorized carrier and IVANS connections
- Coverages, limits and insured details from downloads
- A bundled ACORD catalog, subject to licensing
- Reporting: expirations, retention, production and commissions by period, saved searches and a report builder

## How we prioritize

1. Does it help a real agency do real work faster?
2. Does it keep the agency in control of its data?
3. Can the community build on it?
