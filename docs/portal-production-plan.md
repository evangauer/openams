# White label client portal and production plan

Build one configurable portal that each agency presents as its own service. The
recommended first release is an agency-branded website that clients can add to their
phone's home screen, connected to OpenAMS. A shared app-store application can use the
same client API later. Agencies receive configuration and releases, not separate code forks.

This is a proposed implementation plan, based on the local build reviewed November 29,
2026. The initial distribution and AMS integration choices remain product decisions.
The current portal is a working fictional-data evaluation; this plan does not mark it
ready for real client information.

## The experience to deliver

A fictional Harbor Agency client opens `https://clients.harbor.example`, sees Harbor's
name and logo before signing in, verifies their identity, and sees only accounts Harbor
has authorized them to manage. Invitations, sign-in messages, the installed phone icon,
support details, and service notifications all carry the same agency identity.

The agency owns the client relationship. Carrier names and approved logos belong on
the corresponding policies, documents, and verified payment or claim destinations.
A policy's carrier must not silently change the identity of the whole portal. A portal
owned by a carrier could be a later product configuration with its own access model.

| Distribution | What the client sees | Recommendation |
| --- | --- | --- |
| Agency web app | Agency domain, name, logo, colors, and home-screen icon | First release; works through a browser and can be installed from it |
| Shared app-store app | One product name in the store; the selected agency's experience inside | Later, if store discovery or native capabilities justify it |
| Separate app-store app per agency | An agency-specific store listing, package, icon, and release lifecycle | Optional future offering, with agency-owned submission and review work |

Home-screen web apps support custom icons and app identity. On supported iPhones and
iPads they can also request push permission after installation and a user action;
email remains necessary for clients who do not install or enable notifications.
See [WebKit's web-app documentation](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
and [Safari 26 home-screen behavior](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/).

Separate store listings are more than a branding toggle. Apple's template-app rules
call for submission by the content provider and explicitly describe a shared app with
a client picker as an alternative. Google also restricts repetitive apps. Approval
must be evaluated for the actual app; an agency developer account alone does not
guarantee it. See [Apple sections 4.2 and 4.3](https://developer.apple.com/app-store/review/guidelines/#minimum-functionality)
and [Google Play's repetitive-content policy](https://support.google.com/googleplay/android-developer/answer/18265346?hl=en).

This product distinction exists in the market: GloveBox describes both its standard
agency-aware experience and a white-label offering, including agency store listings,
icons, and rollout materials. Its setup instructions include domain and developer-account
work. See its [offering](https://gbu.gloveboxapp.com/knowledge/gloveboxs-white-label-product-offering-0)
and [setup guide](https://gbu.gloveboxapp.com/knowledge/gloveboxs-white-label-clienthub-setup).

## What the code provides today

These are source and local-test findings, not evidence of a deployed production portal.

| Area | Present foundation | Work still required |
| --- | --- | --- |
| Client interface | Responsive policies, documents, requests, conversations, and account view | Agency branding across entry, metadata, emails, and installation |
| Agency workflow | Service inbox, assignment, replies, document sharing, access revocation | Connect the work to the team's normal service queue and notifications |
| Client access | Hashed, single-use invitations and account-scoped local sessions | Verify the invited person's identity; hosted sessions, recovery, and access lifecycle |
| Portal persistence | SQLite grants, conversations, shares, retry receipts, and audit | Hosted adapter, bounded queries, indexes, concurrency, and migrations |
| Core AMS identity | Hosted staff sign-in, MFA option, membership, role checks, and revocation | A separate client principal and account-grant model; staff membership is not client access |
| Core AMS storage | Hosted record and object-storage adapters | Wire in the portal; quarantine and scan uploads before making them available |
| Email | Staff sign-in and invitation mail helpers | Agency-branded client templates and durable delivery/retry tracking |
| Operations | Deployment runbooks, health/status interfaces, and limits | Portal staging, production deployment, restore drill, monitoring, rollback, and pilot acceptance |
| Phone URL | Temporary gateway to a fictional local instance | Stable hosting independent of a developer's computer |

Relevant source boundaries:

- [Client contracts](../packages/contracts/src/portal.ts) currently expose `agencyName`,
  without a complete public brand configuration.
- [Portal persistence](../apps/api/src/portal-store.ts) depends directly on SQLite.
- [Portal routes](../apps/api/src/portal-routes.ts) use that concrete store. The snapshot
  loads collections before filtering; production must use account-scoped, paginated queries.
- [Client web proxy](../apps/web/src/app/api/portal/[...path]/route.ts) deliberately
  requires the local portal mode. Removing that guard is not a hosted implementation.
- [Hosted API composition](../apps/api/src/firebase-server.ts) has the core hosted
  adapters and staff identity, but does not compose the portal.
- [Staff identity](hosted-identity.md) currently assumes one agency membership per user.
  Client account permissions must not be implemented by adding clients as staff members.

## Branding architecture

Add a versioned `PortalBrand` configuration owned by the agency, separate from its
legal/operational workspace profile. Agency administrators can preview and publish
changes; publishing is audited and an earlier version can be restored.

| Configuration | Used by |
| --- | --- |
| Display name, portal name, short installed name | Sign-in, navigation, browser title, manifest, notifications |
| Approved logo and icon asset IDs | Header, favicon, home-screen icon, email |
| Accent and surface colors | A fixed, accessible set of theme tokens |
| Public support phone, email, hours, and website | Help, account team, errors, recovery |
| Public privacy, terms, and legal identity | Sign-in and account/legal screens |
| Verified canonical origin and aliases | Links, redirects, email, origin validation, installation |
| Approved sender identity and reply-to | Invitations, sign-in, request updates |
| Carrier references and verified destinations | Policy-specific logos, billing and claims actions |

The public projection contains approved branding only. Sender credentials, internal
staff information, client lists, permissions, and delivery configuration remain private.
Use managed image assets with type/size validation; do not accept executable HTML,
arbitrary CSS, remote script URLs, or unsanitized SVG. Validate color contrast and
provide readable fallbacks for long names and missing logos.

Resolve branding on the server before rendering sign-in. Apply it to the portal page,
loading/error/expired-link screens, metadata, manifest, icons, email templates, and
notification text. A signed-out visitor should never briefly see another agency's
branding. Cache public branding by verified origin and brand version. Never put
client API responses, policy files, or conversations into public or service-worker caches.

OpenAMS need not be the customer-facing marketing identity. Keep software licensing
and attribution separate from visual branding: the repository's [license](../LICENSE)
is AGPL-3.0. Review the hosted distribution and source-notice requirements before launch;
removing a logo is not a licensing decision.

## Identity, accounts, and domains

Use the existing identity provider rather than inventing password storage. Reuse its
verification and session primitives, with portal-specific pages and authorization.
The current local invitation records an email but possession of the link is sufficient
to redeem it; production must bind acceptance to verified control of the invited address.

The intended authorization chain is:

1. A verified origin selects the agency's public identity. It grants no data access.
2. A verified identity establishes the client principal. Identify it by identity issuer
   and subject, not by email alone or an unscoped user ID.
3. An active agency-issued grant connects that principal to a specific agency/account
   and explicit permissions. A matching email in an AMS record is not an automatic grant.
4. Every read, download, and mutation checks the grant, agency, account, and resource.
   A browser-selected account must still be one of the principal's authorized accounts.
5. Revocation, deactivation, account archival/consolidation, and changed permissions
   take effect on subsequent requests according to a documented cache/revocation bound.

Support separate people sharing a business account and one person authorized for
multiple accounts. Keep staff and client session purposes separate, even if one person
holds both roles. Never promote a client into a staff role to reuse an API.

Invitations need expiry, resend/replacement, verified-email matching, replay protection,
and an audit trail. Sessions need secure host-only cookies, CSRF protection, renewal,
sign-out, device/session revocation, and recovery. Choose and test the MFA requirements
for staff and clients before admitting real data. Access grants should have an explicit
business lifecycle rather than inheriting the demo's fixed 30-day lifetime.

For the initial pilot, keep the existing default of one agency per deployment, running
the same release with different configuration. This is a deployment choice, not a code
fork. The design can also support multiple agencies in one runtime, but that requires
explicit hostname routing and additional isolation tests; do not silently enable open signup.

Default agency subdomains can precede custom domains. Activate a custom domain only
after ownership verification and certificate readiness. Reject unknown hosts, verify
authentication return URLs, and bind invitations to the intended agency. Domain removal
and reassignment must revoke the old mapping before a new agency can use it. Keep
cookies host-only; never share a broad parent-domain session across agencies.

A later shared app can accept an agency link/code and open that agency's portal.
A unified login across independently isolated identity tenants would require a deliberate
federation design. Shared distribution does not automatically create a universal identity.

Agency settings and access management belong in OpenAMS. Cross-agency deployment,
domain/certificate provisioning, billing, and fleet management stay outside the agency
application, using documented configuration boundaries as required by [AGENTS.md](../AGENTS.md).

## Implementation sequence and acceptance criteria

All stages below are proposed work. Existing local tests establish useful behavior but
do not satisfy the hosted acceptance criteria.

### 1. Agency identity and installable interface

- Introduce `PortalBrand`, its public projection, and administrator preview/publish.
- Replace hard-coded client-facing names, marks, footer, page title, and description.
- Add host-specific manifest, app icons, and installation guidance. Preserve the current UX.
- Keep the generic product name configurable; choosing a permanent shared brand need
  not delay an agency-domain release.

**Acceptance:** two fictional agencies on distinct test origins use the same build and
show their own identity before and after sign-in, on installed launch, and in error states.
Brand edits cannot inject code or appear on the other agency. Phone and desktop layouts
remain accessible, with keyboard, screen-reader, contrast, and large-text checks.

### 2. Hosted portal persistence

- Extract storage/authentication interfaces from the concrete local `PortalStore` and
  keep SQLite as an evaluation adapter.
- Implement hosted grants, requests, messages, document visibility, retry receipts,
  and audit using the existing hosted data stack and tenant boundaries.
- Preserve transactional version checks, atomic invitation consumption/revocation,
  idempotent mutations, and attribution. Test concurrent requests from multiple processes.
- Query by agency/account and paginate policies, files, requests, and conversations.
  Store messages as bounded records rather than indefinitely growing arrays.
- Add schema versions, indexes, migration rehearsal, and rollback compatibility.

**Acceptance:** the same behavior suite passes against local and hosted adapters;
restart and concurrent-write tests retain data, prevent duplicates, and reject stale updates.
Large fixture sets do not require a full agency scan for a single client's page.

### 3. Verified client access

- Add client sign-in and invitation acceptance through the existing identity provider.
- Implement the principal/grant model above, authorized account switching, and recovery.
- Add client-purpose sessions and the hosted portal proxy; explicitly disable all local
  demo/bootstrap routes in production.
- Complete abuse limits for sign-in, invitation exchange, requests, replies, and uploads.

**Acceptance:** valid invitations work across devices; forwarded invitations fail for
the wrong identity; reused/expired/replaced invitations fail. Clients cannot call staff
APIs or select an ungranted account. Revoked clients lose reads and downloads. Staff/client
role changes, archived accounts, and two-agency attacks are tested in staging.

### 4. Domains and branded communications

- Configure a stable HTTPS staging origin, then the pilot's verified production origin.
- Add agency-branded invitation, sign-in, recovery, and request-update templates.
- Verify sender-domain configuration and reply routing. Model submitted, accepted,
  bounced, and failed mail accurately; do not call provider acceptance inbox delivery.
- Persist notification jobs with the triggering change; use retryable workers,
  idempotency, failure visibility, and recipient/permission checks at send time.
- Avoid client details in email subjects and lock-screen previews. Add optional push
  after the email and in-app notification paths work.

**Acceptance:** the intended agency is consistent in every link/message; mail outages
preserve notifications for retry; duplicate jobs do not duplicate messages. Custom-domain
sign-in and return routing pass on real phones, including an installed web app where an
email opens in a different browser context. A usable in-context completion/recovery path
is required; do not assume browser and installed-app sessions are shared.

### 5. Daily staff servicing and secure files

- Make portal work visible in the normal agency service workflow, with one owner,
  explicit links between native service work and the client conversation, and consistent status.
- Distinguish client-visible replies from internal notes; keep attachments and notifications
  within the conversation's account and grant boundaries.
- Add staged uploads, quarantine/scanning, bounded processing, and a recoverable finalization
  workflow across object storage and database writes. Deny downloads until approved.
- Add document access audits, export/retention/deletion workflows, and cleanup of abandoned
  uploads. Current header/type verification is not malware scanning.
- Fulfill certificate and ID-card requests only with authorized, reviewed documents.
  Carrier payment and claim links must be verified and labelled as external destinations.

**Acceptance:** a client submits a request, the right staff queue receives it, staff reply
and attach an approved file, the client is notified, and the client can download it.
Internal notes stay private. Unshared, quarantined, revoked, and other-account files are
inaccessible even by direct URL. Retries and worker restarts preserve one logical action.

### 6. Operable production release and controlled pilot

- Use separate synthetic staging and production data, secrets, and identities. Run a
  versioned production build without the local preview gateway or developer machine.
- Establish CI/release checks, scoped runtime credentials, backup schedules, a practiced
  database-and-file restore, rollback, and dependency/security review.
- Monitor availability, failed sign-ins, portal errors, notification backlog, upload
  failures, and certificate/domain expiry without logging client contents or tokens.
- Agree the pilot's capacity, response-time target, recovery objectives, and support owner;
  then test those targets with representative account sizes and concurrent users.
- Complete applicable privacy, terms, retention, incident-response, provider-agreement,
  accessibility, and software-license reviews with their responsible owners.

**Acceptance:** the exact release passes a staging workflow, cross-account/agency tests,
an actual-device check, a restore exercise, and rollback verification. Named agency staff
accept the daily workflow. Pilot clients receive clear support and recovery paths. A
working public URL alone does not satisfy this stage.

## Scope of the first production pilot

The pilot should deliver verified access to authorized accounts, current policies,
explicitly shared documents, uploads, service requests, two-way conversations,
staff assignment, notifications, revocation, and consistent agency branding.

Competitor parity extends beyond this pilot. Follow-on work includes self-service
certificates subject to agency rules, carrier-sourced ID cards, payment integrations,
claim submission with carrier confirmations, renewal intake, e-signature, and additional
AMS connectors. Track each as a separate integration with its own permissions and
acceptance evidence. A request for a change must never be displayed as changed coverage;
a billing link must never be displayed as a completed payment.

## Decisions needed before deployment

| Decision | Proposed default | Needed for |
| --- | --- | --- |
| First distribution | Agency-branded installable web app | Stage 1; store work stays optional |
| First system of record | OpenAMS | Stage 2; another AMS would add an explicit connector project |
| First pilot agency and client group | One invited agency and a small named cohort | Workflow acceptance and onboarding |
| Domain and agency assets | Agency subdomain, approved logo/icon, support contacts | Brand publication and HTTPS setup |
| Hosting and mail access | Reuse the supported stack with separate staging/production | Provisioning, verified sender, stable release |
| Identity assurance | Verified invitation plus agreed MFA/recovery policy | Real client access |
| Operations | Named support/security owners, recovery and capacity targets | Stage 6 sign-off |
| Shared product name | Keep configurable | Needed only when launching a shared front door or store listing |

The first implementation slice is Stage 1, demonstrated with two fictional agencies.
Hosted persistence and client identity then establish the foundation for a real pilot.
Work remaining in each stage should retain its acceptance criterion until evidence for
the exact candidate exists; documentation, passing local tests, deployment, and pilot
acceptance are separate states.
