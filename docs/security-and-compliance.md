# Security and compliance facts

This page lists what OpenAMS does to protect agency data, what the person running a
deployment has to configure, and what OpenAMS does not claim. It is written for U.S.
independent property and casualty agencies evaluating OpenAMS against the FTC's GLBA
Safeguards Rule and state insurance data-security laws, such as those modeled on the NAIC
Insurance Data Security Model Law.

> **This is engineering documentation, not legal advice.** It describes software
> behavior. Whether a deployment meets your obligations depends on how you configure and
> operate it, and on your own policies. Review it with counsel.

Each statement here links to the document that describes the behavior in detail. To
report a vulnerability, see the [security policy](../SECURITY.md).

## Deployment and data ownership

- **One agency per deployment, in the agency's own cloud project.** By default a
  deployment serves one agency. It is set up once by the administrator email named at
  install, and everyone else joins by invitation. Records, documents and sign-in accounts
  stay in that project. See the [self-hosting runbook](self-hosting.md).
- **Optional open sign-up keeps agencies isolated.** With `AMS_SIGNUP=open`, one
  deployment can host several agencies. Each agency's tenant is derived on the server
  from the signed-in person's stored membership, never from the request. There are no
  cross-agency views, and no outside management endpoints beyond the optional, generic
  [external access control](external-access.md) and read-only
  [status endpoint](instance-status.md). See [hosted identity](hosted-identity.md).
- **Local evaluation stays on your computer.** `npm run dev` binds both servers to
  `127.0.0.1` and stores records under `~/.openams/local`. It uses local test roles
  instead of sign-in and sends nothing to carriers, mailboxes or payment providers. It
  is for evaluation, not for serving a team.
- **Open source.** OpenAMS is licensed under the AGPLv3. You can read the code that
  handles your data and run it yourself.
- **You can take your data out.** An administrator or manager can download every agency
  record as one versioned JSON file, whatever the number of records. Document files are downloaded
  separately. A local installation can be copied and verified with `npm run backup`. A
  hosted deployment is also covered by the database and storage backups below.
- **Who runs it matters.** If someone else operates the deployment for you, they are a
  service provider you must oversee. See the [launch checklist](firebase.md#launch-checklist).

## Technical controls

"Built into OpenAMS" is behavior of the released code. "Configured by operator / agency"
is work the person running the deployment does; the software does not do it for them.
Hosted platform steps below refer to the Firebase deployment in [firebase.md](firebase.md).

| Area | Built into OpenAMS | Configured by operator / agency |
| --- | --- | --- |
| Authentication and MFA | Passwordless email-link sign-in; there are no passwords to store. The server session is an 8-hour `__Host-openams_session` cookie (HttpOnly, Secure, SameSite=Lax). By default each authenticated browser request checks revocation and active membership. The optional session cache can delay those checks by up to 300 seconds. Sign-out requests revocation. Deactivation and authenticator resets also attempt revocation and report whether it succeeded. With `AMS_REQUIRE_MFA`, sign-in requires a TOTP code and session verification checks the second factor. | Turn on `AMS_REQUIRE_MFA` (it is off by default) and enable TOTP in the identity provider. Enable email enumeration protection and restrict authorized domains. Leave `AMS_SESSION_CACHE_SECONDS` unset unless you accept its delay on revocation. See [hosted identity](hosted-identity.md). |
| Tenant and role isolation | The agency is derived on the server from the stored membership. All records live under that agency's tenant, and file keys are checked on read. Five roles (`admin`, `manager`, `member`, `accountant`, `viewer`) are checked in the API on every read and write. An invitation cannot grant a role above the inviter's, and the last active administrator cannot be removed. `firestore.rules` and `storage.rules` deny all direct client access; only the API reads and writes. | Deploy the rules files unchanged. Give each person the lowest role that fits their work. Name a second administrator. Deactivate people when they leave. Keep cloud project IAM to the few people who operate it. |
| Audit trail and retention | Every record change is a command that writes an audit entry in the same transaction as the change. Membership, role and authenticator-reset changes are recorded in the agency's identity audit trail. [Carrier reconciliation](carrier-files.md) revisions are kept and are readable only by managers and administrators. Application logs carry no record contents, tokens or email addresses. | Enable Data Access audit logs for the database, storage, secrets and IAM, and set log retention to 400 days ([runbook](self-hosting.md), Phase 11). Decide who reviews logs and how often. Set your own record-retention schedule; OpenAMS does not delete records on a schedule. |
| Encryption and secrets | Security headers include HSTS. The server uses Application Default Credentials; OpenAMS never needs a service-account key file, and CI rejects them. Optional [mailbox](mailboxes.md) OAuth grants are encrypted with AES-256-GCM under a separate key and bound to the agency, provider and connection. | TLS termination and encryption at rest come from the hosting platform; confirm they meet your policy. Keep per-deployment settings in Secret Manager. Keep the mailbox encryption key apart from database backups. On a local installation, use full-disk encryption. |
| Backups and recovery | A local installation has `npm run backup` to create, verify and restore a copy. The full record export is available to administrators and managers. | Turn on 7-day Firestore point-in-time recovery, daily backups kept 14 weeks, database delete protection and 30-day Cloud Storage soft delete ([runbook](self-hosting.md), Phase 2). Run a restore drill before real data and on a schedule after. |
| Browser and abuse protections | A per-request nonce Content-Security-Policy. `frame-ancestors 'none'` on every page except an embeddable hosted form at `/f/<link>`, which holds no session. Cookie-authenticated changes require a same-origin request. Hosted browser session creation requires App Check with reCAPTCHA Enterprise outside the emulators. Admission limits before authentication, a per-person rate limit, and per-agency request, daily-change and storage limits ([limits](limits.md)). | Enforce App Check only after a successful browser sign-in. Restrict the browser API key. Set `AMS_CLIENT_ADDRESS_DEPTH` on any deployment reachable from the internet, and add a per-client rate limit at the edge. The in-memory limits protect one process; they are not a denial-of-service defense. |
| Search and AI crawler isolation | The workspace web app sends `X-Robots-Tag: noindex, nofollow, noarchive`, and `/robots.txt` disallows AI search, grounding and training crawlers on the whole deployment while allowing web search crawlers to read page headers (`Disallow: /api/`) so crawlers can read the indexing directives on externally linked workspace and intake URLs. | These are directives that well-behaved crawlers honor, not access controls. Sign-in is what protects records. Treat a hosted form link as public: anyone who has it can open the form. |
| Access keys for assistants and scripts | Optional [access keys](access-keys.md) open one machine endpoint (MCP) and never the workspace. A key is shown once and stored as a SHA-256 digest, expires in 30 days, 90 days or 1 year, is read-only unless created otherwise, and acts as the administrator or manager who created it with their current role. The key alone selects the agency. The key and that person are looked up on every request without a cache, so revoking a key, or deactivating its creator, refuses the next request. Requests carrying an `Origin` header are refused. Every change is in Audit history under the key's name. `apply_import` refuses rows that differ from the rows `validate_import` checked. | A key is a bearer secret: it works for whoever holds it, from any network, without two-step sign-in and without App Check. Decide who may create keys, prefer read-only keys and short expiries, keep keys out of chats, prompts and files, and revoke keys that are no longer needed. Review Audit history for changes made under a key; reads are not listed there. Treat the company that runs an assistant as a service provider that receives whatever the key lets the assistant read. Make sure nothing in front of the deployment logs the `Authorization` header. |
| External boundaries | [Incoming mail](mailboxes.md) uses read-only access. Managers can opt a selected folder into background sync. [Email from the record](outgoing-email.md) is off unless a deployment enables it. Each person then grants a separate send-only permission for their own mailbox, and every send needs that person to review and press Send. OpenAMS requests no permission to change or delete mail. The [carrier file connector](carrier-files.md) uses one folder key per agency and separate direct delivery keys per sender. Only the upload route accepts them. The server stores their hashes. [Connected apps](connected-apps.md) receive a 60-second signed assertion they verify against the deployment's published keys (JWKS). Optional [external access control](external-access.md) is a generic interface; OpenAMS never calls out to fetch rules. | Register only connected apps you trust with staff identity and agency name. Complete provider setup and a pilot before using mailbox sync or sending with real correspondence. Protect the computer that runs the folder connector. List each connected service in your vendor inventory. |

Three workflows deserve a note because they involve people outside the agency or
documents that leave it:

- **[Hosted forms](forms.md)** are the one place people outside an agency reach the
  API. They have their own per-client and per-form limits, file-type checks and a
  two-day expiry for uploads that were never sent. A submission waits apart from the
  book until a person files it.
- **[Certificates](certificates.md)** are made on a form the agency supplies and is
  authorized to use, or on a plain one OpenAMS draws. Issuance and delivery are recorded
  as staff attestations.
- **[Carrier files](carrier-files.md)** are stored as received. Treat each original as
  untrusted and scan it before opening.
- **[Access keys](access-keys.md)** let an AI assistant read records and, with a write
  key, enter data. Records can contain text written by outsiders, and an assistant may
  act on it; the server labels record contents as content but cannot make an assistant
  obey. Revoking a key stops further requests. It does not recall what an assistant has
  already read or undo what it changed.

## What OpenAMS does not claim

- **No third-party certification is claimed.** This reference offers no SOC 2 report,
  ISO 27001 certificate or assurance of GLBA compliance. Request evidence for the
  specific deployment you are evaluating.
- **No independent security review is asserted here.** OpenAMS is pre-release. The
  [launch checklist](firebase.md#launch-checklist) asks the operator to obtain an
  independent review or penetration test of their own deployment before real client data.
- **Software is not your program.** OpenAMS does not write or satisfy your written
  information security program (WISP), your risk assessment, staff training, vendor
  oversight, incident response plan or breach-notification duties. Those remain the
  agency's, whichever system it uses.
- **Deployment checks have a limited scope.** `npm run verify:deployment` checks
  response headers. With the project and browser key supplied, it also tests specific
  database and storage requests for denial. Review the checks that actually ran
  alongside the agency’s own policies and configuration.
- **No licensed forms.** OpenAMS distributes no licensed ACORD forms. Applications are
  prepared only on PDFs the agency supplies and is authorized to use. Certificates use
  those too, or OpenAMS's own plain form, which is not an ACORD form and may not be
  accepted everywhere.
- **No carrier, coverage, certificate or money action happens automatically.** OpenAMS
  never contacts a carrier, submits an application, binds coverage, sends a certificate
  or client correspondence, or moves money on its own. Those are actions staff take
  through the agency's own channels and then record. (When configured, a deployment may
  send sign-in and team-invitation emails, run scheduled internal reminder checks and
  warm configured public preview URLs.)
- **No technical proof of human approval for assistant imports.** The import
  fingerprint shows that the rows applied are the rows validated. It does not show that
  a person reviewed them. Review before `apply_import` is a procedure the agency keeps,
  not a control OpenAMS enforces ([details](access-keys.md#what-approval-means-in-stage-4)).
- **No control over an assistant or its provider.** OpenAMS does not govern what an
  assistant does with records it has read, how long its provider keeps them, or whether
  it follows instructions hidden in a record.
- **Platform controls belong to the platform.** Physical security, network
  infrastructure and storage encryption are provided by the cloud provider under your
  agreement with them, not by OpenAMS.

## Before real client data

1. Finish every phase of the [self-hosting runbook](self-hosting.md), including App
   Check enforcement, audit logs, backups and alerts.
2. Turn on two-step sign-in (`AMS_REQUIRE_MFA`).
3. Complete the [launch checklist](firebase.md#launch-checklist): a restore drill, an
   independent security review, tested export and deletion procedures, and the policy
   items to settle with counsel.
4. Add OpenAMS, the cloud provider and every connected service to your written
   information security program and vendor list. Include the provider of any AI
   assistant you give an [access key](access-keys.md).
5. If you will use access keys, decide who may create them and follow the
   [four stages](access-keys.md#start-here-four-stages), starting read-only.

## Where to read more

| Topic | Document |
| --- | --- |
| Reporting a vulnerability | [SECURITY.md](../SECURITY.md) |
| Hosted security model and launch checklist | [firebase.md](firebase.md#launch-checklist) |
| Deploying to your own project | [self-hosting.md](self-hosting.md) |
| Sign-in, sessions, invitations, two-step sign-in | [hosted-identity.md](hosted-identity.md) |
| Request, change and storage limits | [limits.md](limits.md) |
| Read-only mailbox connections | [mailboxes.md](mailboxes.md) |
| Public intake forms | [forms.md](forms.md) |
| Carrier file inbox and reconciliation | [carrier-files.md](carrier-files.md) |
| Certificates | [certificates.md](certificates.md) |
| Connected app pages | [connected-apps.md](connected-apps.md) |
| Access keys and the MCP endpoint | [access-keys.md](access-keys.md) |
