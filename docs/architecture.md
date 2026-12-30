# Architecture

OpenAMS is a TypeScript monorepo with three packages. One deployment serves one
agency, using local SQLite or the hosted Firestore and object-storage adapters.
Both paths share the same record commands and permission checks.

```
browser ──► apps/web (Next.js) ──► /api/agency/* proxy ──► apps/api (Express) ──► repository
                                                                        │
                                                         packages/contracts (shared schemas)
```

## packages/contracts

Zod schemas for every agency record kind (accounts, contacts, policies, renewals,
tasks, service requests, certificates, claims, documents, invoices, statements, hosted
forms and their submissions, and more), plus the role permissions (`admin`, `manager`, `member`, `accountant`,
`viewer`). The API and the web app both import these, so a record that validates in
the browser validates the same way on the server.

## apps/api

- **`service.ts`**: the domain. Every change is a command that authenticates the actor,
  checks permission and record versions, validates references and writes an audit
  entry in the same transaction. Retried commands are idempotent.
- **`repository.ts`**: the storage interface. **`sqlite-repository.ts`** implements it
  with Node's built-in SQLite. A PostgreSQL implementation is planned for Cloud.
  **`firebase/firestore-repository.ts`** implements it on
  Cloud Firestore (everything under `tenants/{tenantId}/…`; writes are buffered and
  committed in one Firestore transaction), and **`firebase/storage-files.ts`** stores
  write-once document bytes in Cloud Storage. `npm run test:firebase --workspace
  @openams/api` runs a SQLite/Firestore conformance suite and the whole API suite
  against the local Firebase emulators (Java 21 and the `firebase` CLI required).
- **`routes.ts`**: the HTTP API, built by `createAmsRouter(dependencies)`. Sign-in,
  storage, team membership and the agency calendar are injected, so self-hosted,
  Cloud and local evaluation differ only in the dependencies they pass.
- **`import.ts`**, **`correspondence.ts`**, **`task-follow-up.ts`**: CSV migration with a
  dry run, saved in sets of up to 50 rows, filing original emails with attachments, and durable reminders.
- **`mailboxes.ts`**, **`mailbox-providers.ts`**, **`mailbox-store.ts`**: optional
  read-only Gmail and Microsoft 365 ingestion, durable sync checkpoints and a
  staff-reviewed queue. Encrypted grants and unfiled originals are separate from
  ordinary agency records. See [Incoming mail](mailboxes.md) for setup and limits.
- **`outgoing-mail.ts`**, **`mailbox-send.ts`**, **`mailbox-authorization.ts`**: email
  written on a record and sent from its author's own mailbox under a separate
  permission. The exact message is saved before the provider is contacted and is
  never resent automatically. See [Email from the record](outgoing-email.md).
- **`chat.ts`**, **`firebase/firestore-chat.ts`**: team and direct conversations
  using local SQLite or hosted Firestore. Shared routes check active agency
  membership and direct-message participants. Immutable messages, retry receipts,
  read markers and presence are separate from client records. Operational backups
  must retain these chat collections; normal client-record exports exclude them.
- **`form-routes.ts`**, **`form-links.ts`**, **`firebase/firestore-form-links.ts`**:
  [hosted forms](forms.md). An agency publishes a form at a public link; a client's
  answers and files arrive without a session and wait as a submission until staff file
  them to an account. The link index is the only thing that maps a link to an agency.
  The question catalog and the answer rules live in `packages/contracts`, so the page
  and the server check answers the same way.
- **`firebase/identity.ts`**: opt-in hosted identity (`AMS_AUTH_MODE=firebase`):
  Firebase email-link sign-in, session cookies, agency creation, invitations and team
  membership. See [hosted-identity.md](hosted-identity.md).
- **`local-server.ts`** and **`local-demo.ts`**: the loopback-only evaluation server and
  the fictional sample agency. The server refuses to start outside development, the
  [hosted preview](hosted-preview.md) and the [public demo](public-demo.md), where
  **`demo-sandboxes.ts`** gives each visitor a private, expiring copy.

## apps/web

A Next.js app. The workspace UI lives in `src/features/agency`. The browser talks only
to `/api/agency/*`, which checks the request origin and session, then forwards an
allowlisted path to the API. The one page for people outside the agency is a hosted form
at `/f/<link>` (`src/features/forms`); it and `/api/forms/*` never read a session. Local evaluation uses per-role test sessions stored in an
HTTP-only cookie scoped to that path. Hosted mode stores a Firebase session cookie in
`__Host-openams_session` and proxies identity calls through `/api/identity/*`.

One deployment serves one agency. In hosted mode the administrator named at install
sets the agency up on first sign-in and invites the team from the Team page; see
[hosted identity](hosted-identity.md).

The [carrier file connector](carrier-files.md) sends completed files to a separate
upload-only endpoint at `/api/carrier-files`. Its key determines the agency. The
review inbox uses the normal authenticated workspace routes.

[Access keys](access-keys.md) open one more machine endpoint, `/api/mcp`, which the API
serves at `/mcp` (`mcp.ts`, `mcp-tools.ts`, `access-keys.ts`). A key determines the agency
and the person it acts as; no cookie or workspace header crosses that path. Its tools call
the same repository, command service and import code as the workspace routes. Keys are
created and revoked through the normal authenticated routes under `/ams/access-keys`.

[Download reconciliation](carrier-files.md#reconcile-an-issuance-download)
checks the stored byte count and SHA-256 digest and reads the exact message and
transaction before accepting an `opportunity.download` command. Within one
agency transaction the server checks the proposal and policy versions, reserves
the source position, saves a restricted `downloadreviews` revision and updates
the proposal's review status. Only administrators and managers can read the
original or the detailed review. Ordinary issuance and win commands enforce
current clearance for linked records. Reviewing a download never writes a
policy or changes the file-level receipt.

[Change reconciliation](carrier-files.md#check-and-record-policy-changes)
runs one `carrier.reconcile` command per selected file. The server reads
the stored change file and any paired original within the agency. It compares
policy terms, cancellations, reinstatements, scheduled endorsements and
applied endorsement history. An agency audit sequence check rejects competing
writes during the scan. The transaction reserves exact events and any paired
AL3 positions, then saves a manager-only `carrierchanges` revision. The
ordinary audit entry excludes the file digest, change details and review notes.
Upload keys cannot run a reconciliation, apart from the arrival check and
the agency's download rules described below. The source, policy and file-level
review status are independent of the reconciliation.

A reconciliation never writes a policy. When a row's policy is found and
nothing is recorded for the change, the server marks the row `recordable`.
`POST /ams/carrier-files/{sha256}/record` with `{ version, rows: [{ index, note }] }`
records chosen rows of one checked file. The server runs one ordinary `policy.endorse`,
`policy.cancel`, `policy.reinstate`, `policy.renew` or `policy.issue` command per row with
the row's values, then one `carrier.reconcile` that links the rows to the recorded events.
Those commands keep their own validation, audit entries and expected commission, and
one that is refused doesn't stop the others. Command IDs are derived from the file, row and
values, so a repeated request finds what was saved. The answer lists what was recorded and
what was not, and `more` when time ran out.

A [download layout](carrier-files.md#read-changes-from-a-download) is agency
data, stored with the carrier inbox and readable only by managers and
administrators. `GET /ams/carrier-files/{sha256}/read` verifies the stored
original and returns each transaction's change, or the reasons it could not
be read. It writes nothing. The web app saves the result as a paired change
file through the ordinary inbox upload, so a layout reading enters review the
same way a hand-prepared file does. The repository contains no layout for
any real file format. Its sample uses invented positions.

When a manager sets `onArrival` on the saved layout
(`POST /ams/carrier-files/layout/arrival`), the upload handler reads each new
download after its receipt is stored, or after a direct delivery is
confirmed. It writes the same change files with source `reader` and the
download's digest as `origin`, then runs the ordinary `carrier.reconcile`
command for each as the manager the upload acts for, and records the counts
on the download's receipt. What is still to be checked is marked on each receipt before the
work starts, so the scheduled run goes on with whatever a restart or a full night cut off. A failed reading or check never fails the
receipt. An upload key still cannot run a reconciliation of its own: only a
file the server wrote from a manager-approved layout is checked, and only
while the setting is on. Neither step writes a policy. Replacing or removing
the layout clears the setting.

`downloadRules` in the workspace profile lists the change types a manager lets the server
record by itself. After an arrival check, the server records the rows those types allow
through the same path as the endpoint above, under the actor `ams_downloads`, and only rows
with nothing in doubt. A changed profile that leaves `downloadRules` out keeps them.

A PDF is marked for filing when it arrives. The server reads its text in the same limited
worker that reads account documents and keeps possible policy numbers, dates and a category
on the receipt, never the text. The web app matches them with the policies it has loaded.
`POST /ams/carrier-files/file` with `{ files: [{ sha256, policyId, category }] }` files up to
100 documents a person chose. Each is one ordinary document `create` command that points to
the stored original, with an ID derived from the file and the policy, so repeating it files
nothing twice. `GET /ams/carrier-files/{sha256}/found` reads one document that has not been
read.

New business in a change file is matched by number only. The server never
creates a policy from a file. When no policy has the number, it marks the row
`creatable`, and the web app lets a manager choose an account and send the
ordinary `policy.add` command.

[Download exceptions](carrier-files.md#manage-download-exceptions) use a
restricted `carrierwork` record keyed by source kind, review ID and row.
Reconciliation writes the review and its assignment revisions in the same
agency transaction. The source controls closure and reopening. Only managers
and administrators can read full records and revisions or use `carrier.assign`.
An active member can use `GET /ams/carrier-work` to list their own open policy
checks. The server returns only the assignment ID and version, status, account
and policy IDs, check type and deadline. `carrier.respond` verifies the current
assignee and version. Its response and stored replay omit the case and the audit
record references. Notes stay in restricted revisions. The dashboard derives
overdue status from the agency calendar without a scheduled job.

## Not built yet

- Outbound invitation email (invitations are recorded; the inviter tells the person)
- PostgreSQL storage with row-level security
- Licensed certificate forms. The [certificate workflow](certificates.md) and [application workflow](application-forms.md) use separate libraries of authorized PDFs. OpenAMS draws one plain certificate form of its own and does not ship ACORD assets.
- Text messages, scheduled or bulk email, direct carrier downloads, payments
