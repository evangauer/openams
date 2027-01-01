<img alt="OpenAMS: open-source agency management for independent insurance agencies" src="brand/readme/header-dark.svg" width="100%">

<p align="center">
  Your book. Your data. Software your team actually likes using.
</p>

<p align="center">
  <a href="https://openams.com">OpenAMS Cloud</a> ·
  <a href="https://demo.openams.com">Public demo</a> ·
  <a href="docs/self-hosting.md">Self-host</a> ·
  <a href="ROADMAP.md">Roadmap</a>
</p>

---

> **Status: OpenAMS Cloud is open.** There are three ways to use OpenAMS today:
>
> - **[OpenAMS Cloud](https://openams.com).** The maintainers host, update and back
>   up OpenAMS for your agency, with 14 days free to start. See
>   [pricing](https://openams.com/pricing).
> - **[The public demo](https://demo.openams.com).** A fictional agency you can
>   click through without signing in. It holds fictional records only and resets.
> - **Self-host.** Run the same code in your own Google Cloud project with no
>   license fee. You operate it: backups, updates and security are yours. Follow the
>   [self-hosting runbook](docs/self-hosting.md) and complete the
>   [launch checklist](docs/firebase.md#launch-checklist) before you store real
>   client data.
>
> The [carrier file inbox](docs/carrier-files.md) accepts completed exports for review. OpenAMS
> records changes from them by itself only for the types a manager
> [turns on](docs/carrier-files.md#let-openams-record-chosen-types).
> [Access keys](docs/access-keys.md) let an AI assistant read records and do everyday data entry.
> Carrier network pickup, a bundled ACORD catalog, a versioned REST API and webhooks, and
> self-hosting on Docker Compose with PostgreSQL are still planned.
> The [roadmap](ROADMAP.md) separates what exists from what is planned.

<p>
  <img alt="My day in OpenAMS: tasks that need you, renewals in motion, premium and the team" src="docs/screenshots/my-day.webp" width="49%">
  <img alt="An account in OpenAMS: next steps, coverage, people and account details" src="docs/screenshots/account.webp" width="49%">
</p>

<sub>The fictional demo agency in the Desert dusk color scheme (Settings → Appearance). Screens will change as the first milestone lands.</sub>

## What OpenAMS is

OpenAMS is an agency management system (AMS) for U.S. independent property and
casualty agencies. It keeps accounts, contacts, policies, renewals, servicing
work, documents and commissions in one place.

Most agencies run on an AMS that is old, closed and expensive to leave. OpenAMS
is built to be:

- **Simple to use.** A new CSR should be productive in their first day, not after weeks of training.
- **Open.** Licensed under AGPLv3. Read the code, run it yourself and keep a full copy of your data.
- **Low cost.** Self-hosting has no license fee. [OpenAMS Cloud](https://openams.com/pricing) is the hosted version run by the maintainers, for agencies that don't want to run servers.
- **Built to connect.** An AI assistant can work in your book today with an [access key](docs/access-keys.md). A documented REST API and webhooks are planned, so carriers and raters can connect without a partner program.

## Try it locally

The local client portal build is available with `npm run dev:portal` at
http://127.0.0.1:4600/portal, with its team inbox at `/portal/team`.
See the [client portal guide](docs/client-portal.md) for workflows and implementation boundaries.

You need Node.js 24.22.1 or a newer Node 24 release (`nvm use` reads `.nvmrc`).

```sh
git clone https://github.com/evangauer/openams.git
cd openams
npm install
npm run dev
```

Open http://127.0.0.1:4500 and choose **Explore demo agency** to look around a
fictional agency with accounts, policies, renewals and tasks already in it. You can
also continue as a local test role (admin, member, accountant or viewer) to work in an
empty agency. To try an import, continue as admin and open **Settings → Import agency records**. For each record type, **Fictional
sample** downloads a sample CSV (a made-up book of 8 accounts, 12 policies, contacts,
notes and tasks). Choose that file as the CSV file, then **Validate without importing**
to see a dry run before anything is saved.

Choose the whole list, up to 50,000 rows. A plain client list is enough: it needs
names, but no ID column, and policies can name their client. If the list doesn't say
who is a client or a prospect, a person or a business, you're asked once. For a CSV
with different headers, review the suggested field for each column and choose which
columns to ignore. Dates like `3/14/2026` and amounts like `$1,250.00` are read as
they are. The browser sends only the mapped rows when you validate. Rows that can't
be imported are listed with the reason. You can download them to correct, and choose
to import the others without them. Use one source name for all the files from one
system. Import accounts first, then policy terms, then dependent records. Imported
terms start as drafts. A manager can accept the ones that agree with their source rows
together, right after the import or from the [migration
comparison](docs/migration-reconciliation.md#accept-imported-terms).

To check a whole mapped book on your computer, compare the files with counts and
base premium from the source system. Try these totals from the fictional sample:

```sh
npm run check:import -- --dir apps/web/public/samples --expect-accounts 8 --expect-policies 12 --expect-premium 131315.00
```

The checker uses an empty in-memory database. It cannot see existing records in
your workspace. The workspace dry run reports matching terms with different
premiums as errors. Review those differences before importing. See the
[CSV preparation guide](skills/migrate-book/SKILL.md) for formats and batch splitting.

After import, open **Reports → Migration reconciliation** to compare saved rows,
premiums, ownership and document metadata with mapped source files. The
[reconciliation guide](docs/migration-reconciliation.md) also covers checking
the agency JSON export and rehearsing local recovery.

Records and uploaded files persist in `~/.openams/local` (set
`AMS_LOCAL_DIRECTORY` to use another folder). Both servers bind to 127.0.0.1 only.
Nothing is sent to carriers, mailboxes or payment providers.

[Opportunities and market submissions](docs/opportunities.md) track each line of
new business from intake through outcomes and follow-up. Track outstanding items,
prepare a separate packet for each market and compare selected quotes in a client
PDF. Use **Market follow-ups** to record activity, link the packet used and set
the next review date. **Record sale** turns a won quote into the issued policy, an
active client and a scheduled renewal in one save. **Proposal to bind** tracks the
client’s choice, conditions, request and written confirmation first.
[Post-bind servicing](docs/opportunities.md#service-an-issued-policy) connects
the issued term to delivery, outstanding requirements, endorsement requests and
renewal preparation. **My day** shows each person their due reviews.
The [pipeline report](docs/opportunities.md#report-on-results-by-period) gives the
hit ratio for any period, wins and losses by producer, source, line, loss reason
and carrier, and lost business by the month it next expires.
The [carrier and market directory](docs/carriers-and-markets.md) keeps each
carrier, wholesaler and MGA's contacts, submission address, lines and commission
terms in one place, and shows them wherever that market is named.
In the fictional demo, open **Tools → Opportunities → Taproom expansion →
Prepare submission** to try it. Nothing is sent automatically.

[What a policy covers](docs/policy-contents.md) is entered once: coverages with limits
and deductibles, vehicles, drivers, property, lienholders and form numbers. The same
entry carries from the application to the policy and its next term, and fills the
certificates and applications an agency has mapped.

[Rent rolls and statements of values](docs/policy-contents.md#rent-rolls-and-statements-of-values)
use the account's buildings. Import buildings and units from CSV or paste
rent roll rows from a spreadsheet. Review rental income before saving and
download separate building and unit schedules.

[Renewals open by themselves](docs/opportunities.md#renewals-that-open-by-themselves)
90 days before a policy expires, or on the schedule an agency sets.
[Renewal marketing](docs/opportunities.md#market-a-renewal) starts in **Renewals**
or on a serviced policy. Review exposures and loss runs, compare the incumbent
and other markets against the expiring premium, then track each line through an
issued replacement or a documented loss. A single case can have both outcomes.

[Direct delivery](docs/carrier-files.md#receive-direct-deliveries) lets an
authorized sender push completed files into the inbox. Managers can check a
sender's expected list for missing files and investigate conflicting retries.

[Download reconciliation](docs/carrier-files.md#reconcile-an-issuance-download)
connects a stored carrier transaction to a confirmed new-business proposal or
renewal. Managers can compare terms, place discrepancies on hold and record
a resolution before staff record issuance. Only the policy number and position
come from the supported AL3 layout. Staff verify terms against the original.

[Policy changes from carrier files](docs/carrier-files.md#check-and-record-policy-changes)
checks new business, renewals, endorsements, cancellations and
reinstatements in a change file against the policies. Managers can review premium differences, scheduled
changes and duplicates in one queue. Changes that agree with their policy
and are not on it yet are reviewed and recorded together, each as its own
policy save. A manager can let OpenAMS record chosen types by itself. Every rule
is off until then, and anything in doubt waits for a person. With an agency-supplied
[download layout](docs/carrier-files.md#read-changes-from-a-download), OpenAMS
reads those changes from a stored download instead of staff typing them. If
a manager turns it on, each file is read and checked as it arrives, so
differences reach their owners without anyone starting a run. No layout is
included. [Declarations and notices](docs/carrier-files.md#file-documents-to-their-policies)
that arrive as PDF files are matched to their policies by number and term dates, and a
manager files them together.

[Download exceptions](docs/carrier-files.md#manage-download-exceptions)
brings unresolved changes and issuance holds into one daily queue. OpenAMS
assigns policy checks to eligible staff. Managers see overdue work and staff
replies, then resolve each item in its original review.

[Application form preparation](docs/application-forms.md) fills compatible,
agency-supplied PDFs using mappings approved for each edition, including limits,
vehicles, drivers, property and lienholders. Producers can save answers, review
the filled PDF and include it in a market packet. OpenAMS distributes no
licensed ACORD forms.

Optional [Incoming mail](docs/mailboxes.md) supports read-only Gmail and Microsoft
365 connections with a shared review and filing queue. Managers can enable
[automatic sync and recovery](docs/mailboxes.md#automatic-sync-and-recovery)
for an approved folder on a configured deployment. The local demo leaves live
connections disabled.

[Email from the record](docs/outgoing-email.md) lets staff write, review and send from
their own Gmail or Microsoft 365 mailbox, then files the sent message on the account.
Sending is off until a deployment enables it; drafts can be downloaded either way.

[Hosted forms](docs/forms.md) let clients send you their information and files from a
link. In the demo agency, open **Tools → Forms**: a sample form is live with two
submissions waiting to be filed.

```sh
npm run check    # release hygiene, typecheck, tests and production build
npm run check:import -- --dir apps/web/public/samples   # offline CSV migration pre-check
npm run backup -- create ~/.openams/local ~/openams-backup   # local backup
```

## Host it for your agency

Each OpenAMS deployment is one agency's system, in a cloud project the agency owns.

1. **Deploy** to your own Google Cloud project with
   [the self-hosting runbook](docs/self-hosting.md). It's written so that you, or an AI
   coding agent you supervise, can follow it step by step, and it ends with
   `npm run verify:deployment` to check the result from outside.
2. **Set up your agency.** Sign in with the administrator email you chose during
   deployment and enter your agency's name and time zone. Nobody else can sign up.
3. **Invite your team** from the Team page, then **import your book** from CSV with a dry
   run before anything is saved.

See [self-hosting options](docs/self-hosting-options.md) for what works today and
what remains to be implemented for Supabase or Docker Compose with PostgreSQL.

Complete the [launch checklist](docs/firebase.md#launch-checklist) before you store real
client data, and review [security and compliance facts](docs/security-and-compliance.md)
for what OpenAMS builds in versus what the deployment operator configures.

Coding agents can also load the skills in [`skills/`](skills/) (or install this
repository as a Claude Code plugin) for offline CSV book preparation that never shows
rows to the agent (`migrate-book`), connecting an assistant with an
[access key](docs/access-keys.md#start-here-four-stages) from a read-only first check to
a person-approved import (`connect-assistant`), supervised deployment (`self-host`) and
connected-app development (`connected-app`).

## Project layout

```
openams/
├── apps/
│   ├── api/        # Agency records API: accounts, policies, renewals, tasks, money
│   └── web/        # Next.js agency workspace
├── packages/
│   └── contracts/  # Shared record schemas and permissions (zod)
├── brand/          # Logo, colors, type and social assets
├── docs/           # Architecture and contributor documentation
├── scripts/        # Local launcher, CSV/app/deployment checks and backup/restore
└── skills/         # Agent skills: CSV migration, assistant setup, self-hosting, connected apps
```

See [docs/architecture.md](docs/architecture.md) for how the pieces fit together.

## Contributing

Issues and ideas are welcome. Evaluation releases are scoped in
[docs/evaluation-releases.md](docs/evaluation-releases.md). See [CONTRIBUTING.md](CONTRIBUTING.md) for how
outside code contributions will work, and [SECURITY.md](SECURITY.md) to report a
vulnerability privately.

See [Product feedback](docs/product-feedback.md) to configure a shared product inbox for suggestions.

## License

OpenAMS is licensed under the [GNU Affero General Public License v3.0](LICENSE).
Running OpenAMS for your own agency carries no extra obligation. If you run a
modified version as a network service for others, you must share those changes.
