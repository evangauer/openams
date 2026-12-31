# Hosted client portal candidate

The agency-branded portal is an optional Firebase capability alongside the fictional
local evaluation. The implementation is prepared for an invited-client pilot. Local
tests do not establish hosted delivery, recovery, capacity, or production acceptance.

## Configuration and branding

Set these in both the API and web runtime, using the existing hosted identity setup:

```dotenv
AMS_AUTH_MODE=firebase
AMS_APP_URL=https://insurance.example
AMS_PORTAL_ENABLED=1
AMS_PORTAL_AGENCIES=fictional-agency-id
```

The rollout is off by default and accepts explicit agency IDs only. An incomplete
hosted configuration refuses startup. Local roles and demo entry stay unavailable.
The portal uses the deployment's identity tenant, named database, App Check, MFA policy,
private storage, and agency quotas. Apply `apps/api/src/firebase/firestore.indexes.json`
to the selected database, including the upload composite indexes. Browser rules remain
deny-all. Credential and mail-budget expiry fields support TTL cleanup.

Eligible staff open **Client portal** from the AMS sidebar. An administrator publishes
branding in **Portal settings**: name, short installed name, four color palettes, PNG
logo, support details, and HTTPS privacy/terms links. Images are limited to 64 KB and
1024 pixels. Arbitrary markup, SVG, CSS, remote images, and scripts are refused.
Addresses are reserved transactionally, immutable, and live at `/portal/<address>`.
Updates require the current version; publication and closure are audited.

Branding applies before sign-in, to browser metadata, icons, the installation manifest,
and optional transactional mail. No service worker stores private pages or documents.
`AMS_SOURCE_URL` supplies the public source location shown separately from agency
branding; point modified builds to their corresponding source. The default is the
upstream repository. Custom agency domains, DNS/TLS automation, native store binaries,
and push notifications are later distribution work, not requirements for this path-based pilot.

## Identity and account boundaries

Administrators and managers invite or revoke a contact for an active account. An
invitation alone cannot open an account: the client must prove control of the exact
invited email through the identity provider. Acceptance consumes a single-use 24-hour
invitation and binds the grant to provider issuer and subject. Recreating an identity
with the same email does not inherit access. Reinviting the same account/email revokes
its old grant and sessions. MFA and enrollment use the existing authenticator flow
when required by the deployment.

The API checks verified email, provider revocation, recent sign-in, App Check, and MFA.
Client sessions are opaque random tokens stored only as hashes. Cookies are Secure,
HttpOnly, SameSite=Strict, host-only, and agency-specific. Staff cookies and client
cookies cannot substitute for each other. Sessions expire after eight hours; account
switching rotates the token without extending expiry. Grants expire after one year.
Every request rechecks the provider and current grant; there is no positive verification
cache. Suspended/pending agencies close; read-only agencies retain sign-in, viewing,
export, account selection and sign-out. Archived or consolidated accounts cannot reopen.

The public address chooses branding; the server derives the agency and account from
the authenticated grant. Clients select only their own accepted accounts. Denied
snapshots clear displayed records and open conversations.

## Service workflow and exports

Clients request certificates, changes, ID cards, claim assistance, billing help, account
updates, quotes, or general help. Staff assign and respond in the service inbox.
Completion and requests for information require a public client update. Internal notes
are visibly marked staff-only and excluded by the server from client snapshots, exports,
and mutation retries. They do not notify clients. All account contacts with accepted
grants share the account's client-visible conversations and documents.

Policies past draft are visible to the account's contacts unless the agency hides them, and
a coming cancellation or non-renewal stays private until the agency shows it
([what clients see](client-portal.md#what-clients-see-of-their-policies)). Review both under
**Policies & self-service** before inviting anyone.

Documents require explicit sharing. Each download rechecks the account, share, storage
prefix, byte count and hash, then records an access audit. Clients can export their
account details, policies, document metadata and public conversations as JSON, including
while the agency is read-only. Files are downloaded individually. Internal AMS notes,
commission, storage keys, invitation capabilities and staff-only notes never enter that export.

Requests do not bind coverage, report claims to carriers, or move money. Asking for a
certificate does not issue one: staff make it, or the client copies one the agency allowed
([certificates](certificates.md#6-copies-a-client-issues-in-the-portal)). The portal inbox
is linked from the AMS workspace; automatic conversion into native service tasks and
carrier/payment integrations are separate work.

## Agency-branded mail

### Choose who gets new request emails

An agency administrator can open **Client portal → Portal settings → Choose
recipients**, even before publishing the portal or turning on mail. Saving
recipients leaves both of those settings alone.

- **All eligible team members** is the default. It includes active administrators,
  managers and members, including people who join later.
- **Selected team members** limits unassigned requests, replies and checked files
  to the people you choose. Select one to 100 people and click **Save recipients**.
  Review the list when the team changes. If nobody selected is still eligible,
  check the Service inbox until you choose a replacement. The list never expands
  to everyone on its own.
- If the request has an active service owner, only that person gets follow-ups
  and files on that request. If the owner loses that role, the unassigned list
  applies again. Assignment and email preferences leave inbox access unchanged.

The worker checks current membership, routing and the verified email address
before sending, including on retries. Changing the list does not resend past
alerts. Invitations, client updates and the support address for replies are
independent of this setting.

### Enable mail

Mail is separately opt-in in the API:

```dotenv
AMS_PORTAL_MAIL_ENABLED=1
AMS_PORTAL_MAIL_DAILY_LIMIT=1000
# Supply these through the runtime secret manager, never Git:
AMS_SMTP_URL=<SMTP transport>
AMS_MAIL_FROM=<verified sender address>
AMS_PORTAL_OUTBOX_KEY=<base64-encoded 32-byte encryption key>
```

The configured sender address stays fixed. Agency display names, colors and support
reply-to supply the branding. Templates contain no policy numbers, client names,
request titles, message bodies or attachments. SMTP requires validated TLS. Sign-in
mail has durable mailbox and agency limits and a bounded deadline; an uncertain send
asks the client to check the inbox before another attempt. It never silently falls
back to a second sender after an attempted branded send. With mail off, invitations
are copied for direct delivery and Firebase supplies its configured sign-in template.

Invitation and service events are written in the same transaction as the action.
Invitation capabilities are encrypted with agency/grant-bound authenticated encryption.
Workers resolve recipients from current grants and membership, recheck access, and use
transactional leases. Definite transient failures back off, up to five attempts.
Unknown acceptance, a stalled transport, or a worker lost during submission becomes
**Acceptance uncertain** and requires review. Provider acceptance is never called inbox
delivery. Invitations require replacement rather than replaying a lost capability.

**Email delivery** shows the latest 100 events/sends. Administrators and managers can
record a provider outcome with a delivery reference. These are explicitly staff-reported;
no automatic bounce webhook is claimed. Reported bounces/complaints suppress further
portal mail to the address, including sign-in attempts, until an audited review permits
future sends. Existing notifications are not replayed by that review. A newer suppression
cannot be cleared from an older report. Pilot operation requires a named person to
monitor provider delivery/complaint logs; automated provider receipts remain later work.

Keep the outbox key in the same protected recovery policy as runtime secrets. Drain
queued invitations before rotation, or replace invitations whose old key is unavailable.
Never copy a live key or a queued invitation into a local fixture.

## Quarantined uploads

Uploads are separately opt-in. Self-hosters can use a local ClamD service:

```dotenv
AMS_PORTAL_UPLOADS_ENABLED=1
AMS_PORTAL_CLAMD_HOST=127.0.0.1
AMS_PORTAL_CLAMD_PORT=3310
```

The TCP connection accepts only loopback addresses. A hosted deployment can instead set
`AMS_PORTAL_SCANNER_URL=https://scanner.example` to an isolated HTTPS scanner service.
The Firebase adapter obtains an identity token for that exact origin. `/scan` receives
only raw bytes and returns `status` (`clean` or `infected`), `engine` (version/signature
revision), and an ISO `signatureTime`. Responses are limited to 4 KB; redirects, invalid
results and requests exceeding 45 seconds fail closed. The service must require IAM
invocation, accept only the application runtime, and have a separate identity without
data or secret permissions. Do not give an untrusted-file scanner the app's identity.

An `infected` answer can carry a `reason` when no virus was found: `encrypted` for a file
a password keeps the scanner out of, or `limits` for one that holds more than it may go
through. The client and the team are then told how to send it instead. ClamD's own
`Heuristics.Encrypted` and `Heuristics.Limits.Exceeded` alerts are read the same way.
OpenAMS ignores any other reason; keep the name of a detected virus inside the scanner.

Configure bounded scans, encrypted/archive
rejection, signature refresh, process health checks and adequate memory using the
[ClamAV deployment documentation](https://docs.clamav.net/manual/Installing/Docker.html).
Many carrier PDFs are encrypted only to stop edits and open without a password. Have the
scanner check a decrypted copy of those as well as the original. Time it on long color
scans at the 20 MB limit: they are the slowest files clients ordinarily send.
The application requires a valid scanner version and signatures no older than 72 hours,
checks every file using INSTREAM, and fails closed on stale signatures, errors or timeouts.

Authorization precedes buffering at both the web proxy and API. Files are limited to
20 MB and verified against supported file signatures. Ingestion reserves storage for
both quarantine and permanent copies, then writes a durable journal. Files remain
unavailable while queued/scanning. The worker rechecks current access and publishes
only clean bytes. Document metadata, its share, a request named after the file, audit and
optional notification commit together. A file the client sent from a conversation joins
that conversation as its own message in the same commit instead of opening a request;
the conversation is checked against the client's account when the upload is accepted
and again at publication, and one that is gone or full by then leaves the file as a
request of its own, so a clean file always reaches the team. This uses no new collection,
setting or index. A revoked grant or archived account during a scan prevents
publication. Concurrent workers and late completions cannot bypass the active lease.

Interrupted writes and scanner outages retry safely. A Cloud Storage request with no
answer after 8 seconds is sent again on another connection, at most twice, and the first
answer counts. Five failed processing attempts close the job.
Incomplete/rejected/cancelled bytes are eligible for cleanup after 48 hours; quota is
released only after confirmed deletion. A denied deletion retains its reservation and
retries. Published files retain their permanent storage charge. Restored jobs cannot
operate on a different bucket namespace. Do not add a lifecycle rule to permanent
`ams-documents/` files. One that deletes `portal-quarantine/` objects after 30 days is
safe, and clears the rare copy a late request leaves there once its file is published.
The UI shows up to 50 incomplete/rejected upload records from the past two weeks.

## Background work, recovery and operating limits

Schedule authenticated POSTs to `/api/internal/portal` at least every five minutes.
The API verifies Google-signed OIDC for `AMS_SCHEDULER_SERVICE_ACCOUNT`, with the exact
audience `${AMS_APP_URL}/api/internal/portal`. Neither a browser session nor a token for
another worker audience is accepted. Both workers are bounded and rotate across the
explicit rollout. Logs contain counts and oldest pending age, not addresses, filenames,
message content or credentials. Alert on missing worker runs, persistent failures,
uncertain sends, upload deferrals and pending work older than the agreed service target.

Back up the agency data and private objects consistently with `portal_agencies` and all
subcollections, `portal_sites`, identity configuration and access audit. Restore into a
separate database and bucket with application and workers stopped. The offline
`preparePortalRestore` helper in `apps/api/src/firebase/portal-recovery.ts` accepts only
an explicitly different `restore-*` database and bucket. It closes branding, revokes
restored grants, removes restored credentials and cancels queued sends/uploads while
retaining requests, shares and historical audit. It neither copies objects nor proves
the backup works. Reconcile restored storage and reissue access after validation;
never resume sending a restored mail queue. A cloud restore drill is still required.

Full snapshots retain limits of 500 portal records and 4 MB per portal collection
read, 1,000 core records per snapshot collection, and 256 KB or 500 messages per
conversation. Staff access management uses a separate paginated query. New grants
support indexed exact-email lookup. Searching legacy grants can require several
pages. An independent local browser run exercised two fictional agencies with
1,053 documents and 507 grants, and 1,001 documents and 506 grants. Managers
searched, revoked and reissued invitations without fetching a snapshot or a
policy or document list. Validate client snapshot and conversation capacity
before expanding the pilot. Requests, grants, shares and audit are retained;
retention/deletion schedules require an agency policy and reviewed export procedure.

## Acceptance still required

Deploy the exact candidate to an isolated staging environment and verify real App Check,
MFA, identity/email delivery, sender alignment, indexes/rules/IAM, scanner resource limits
and signature updates, background scheduling/alerts, and restore/rollback. Complete a
real-phone installation and a client-to-staff service scenario. Name support, incident,
delivery-review and recovery owners. Review approved branding, legal links, source access,
retention, pilot capacity, and the limited feature set. Keep production closed until that
candidate has evidence and a named release approval.

Local checks:

```sh
npm run typecheck
npm test
npm run build --workspace @openams/web
# Java 21 and Firebase CLI 15.37.0; demo project and local emulators only:
npm run test:firebase-auth --workspace @openams/api
# Optional real local ClamD, in addition to the protocol/failure fixtures:
AMS_TEST_CLAMD_PORT=3310 node --test apps/api/tests/portal-scanner.test.mjs
```

### Idle worker cost

An instrumented local run of both workers with two empty fictional agencies
issued six empty queue queries, two cursor reads and zero writes per complete
sweep. Each additional enabled agency adds three queries per sweep (mail events,
mail deliveries and uploads). A partial sweep persists its cursor for fairness.
Historical account grants are paged for mail fanout, so expansion cost grows
with that account’s history. One event supports 100 distinct active recipients.
These operation counts are from local code instrumentation. Scheduler latency,
billed reads and resource usage require measurement in a deployed environment.

### Upload capacity

The preview gateway, web upload handler and API each admit two concurrent
portal uploads per process. A third upload receives HTTP 503 and can retry
with the same command ID. Each file is limited to 20 MiB. The API retains
its slot through the storage write even if the browser disconnects. Each
upload worker instance separately admits two scan-and-publish operations
and holds those slots until the underlying operations settle. Quarantine
and permanent-file verification read at most 20 MiB per object.

A local two-process run through the web proxy and API used four legitimate
20 MiB files. Two completed immediately and two completed on retry. Ten
concurrent manager reads succeeded in 17–38 ms. Peak summed resident memory
sampled at 100 ms was 853 MiB with the development web server and SQLite.
This measures local behavior only. Validate the release image's memory limit,
concurrency, scan latency and staff response times in the target environment.
