# Hosted client portal candidate

The portal has an optional Firebase implementation alongside the fictional local
evaluation. It is a candidate for an invited-client pilot, not a production-readiness
claim. Deployments must complete their own acceptance and recovery checks.

## Enable a staging pilot

Use the existing [hosted identity](hosted-identity.md) and database/storage setup.
In both the API and web process, set:

```dotenv
AMS_AUTH_MODE=firebase
AMS_APP_URL=https://insurance.example
AMS_PORTAL_ENABLED=1
AMS_PORTAL_AGENCIES=fictional-agency-id
```

`AMS_PORTAL_AGENCIES` is an explicit comma-separated selection, not a wildcard.
An absent flag keeps client and staff portal APIs closed. An enabled but incomplete
configuration refuses API startup. Local roles and demo entry are never enabled by it.
The portal inherits the deployment's identity tenant, named database, App Check,
MFA policy, storage, and agency write quota. Apply the Firestore index exemptions
and optional credential-expiry TTL configuration in
`apps/api/src/firebase/firestore.indexes.json` to the selected database.

An agency administrator opens `/portal/team`, then **Portal settings**, and reserves
an address. Published portals live at `/portal/<address>` on the configured origin.
Settings include the agency name, short app name, fixed color palette, PNG logo,
support details, and HTTPS privacy/terms links. Images are limited to 64 KB and
1024 pixels; arbitrary markup, SVG, CSS, remote images, and scripts are not accepted.
Addresses are reserved transactionally and cannot move between agencies. Publishing
and closing are audited. Closing takes effect on subsequent client requests.

Client pages, titles, manifests and icons use agency branding before sign-in. The
manifest supports installation; no service worker stores private data or files.
Shared-origin agency paths are implemented. Custom domains, automatic DNS/TLS
provisioning, native binaries, app-store listings, and push notifications are not.

## Client access

An administrator or manager invites a specific contact to a specific active account.
The staff member copies the returned link and delivers it directly. The application
does **not** claim to have sent an invitation email. The client follows the invitation,
requests an identity-provider email link, and proves control of the invited address.
Inviting the same email to the same account again revokes its previous grant and
sessions before creating the replacement; old invitation links then stop working.
The existing authenticator flow applies when `AMS_REQUIRE_MFA=1`.

The API verifies the provider token, revocation, verified email, a sign-in within five
minutes, App Check, and the configured MFA policy. Acceptance atomically consumes a
24-hour invitation and binds its grant to the identity issuer and subject. Matching
an email in the AMS never attaches an account. Returning clients use their accepted
grants; a recreated identity with the same email does not inherit them.

Client sessions are random opaque tokens, stored only as hashes. Their cookies are
Secure, HttpOnly, SameSite=Strict, host-only, and agency-specific. Staff cookies and
client cookies cannot substitute for one another. Sessions last eight hours; account
switching rotates the token without extending its server-side expiry. Grants expire
after one year or when revoked. Every request checks the current grant and provider
user; disabled identities, changed verified email, provider revocation, and grant
revocation end access. There is no positive session-verification cache.

The public address only chooses branding. The authenticated grant must belong to
that same agency, and the server derives the active account. Clients may select only
their own accepted grants within that agency. Archived/consolidated accounts are
closed. Fresh sign-in selects an active accepted account if the prior account was
archived; account selection never reopens an archived account. A denied snapshot
clears displayed account data and open conversations. External agency access control
is enforced: suspended/pending portals close;
read-only agencies allow reads, sign-in, account selection, and sign-out.

## Persistence and data boundaries

`portal_agencies/{tenant}` holds the brand. Its subcollections hold grants, requests,
document shares, idempotency receipts, and audit events. `portal_sites/{address}`
reserves a public address. `portal_credentials/{sha256}` holds invitations and sessions.
No browser can read these collections directly under the repository's deny-all rules.

Requests/replies, receipts and audit events commit in Firestore transactions. Concurrent
identical retries commit once; reused IDs with different content and stale versions are
refused. Client projections omit internal notes, commission and storage paths. Files
are private until explicitly shared and are checked again at download, including their
account, storage prefix, byte count, and hash.

Current pilot bounds are explicit: up to 500 portal records per collection/query,
4 MB per portal collection read, 1,000 core records per snapshot collection, and
256 KB/500 messages per conversation. Exceeding these bounds returns an error instead
of silently presenting a partial account. Large-agency pagination and message
subcollections are required before broad rollout. Portal audit and request records
must be included in database backups and retention/export procedures.

## Gates still open

- **Uploads:** hosted client uploads are refused in the UI and API. An isolated
  quarantine, malware scanner, promotion journal, and orphan/quota recovery must pass
  before enabling them. Agency-shared existing documents can be downloaded.
- **Mail:** Firebase sends sign-in email under the configured provider template.
  Agency-branded invitation/service mail, durable outbox, retry tracking, bounce handling,
  and delivery acceptance are not implemented. The portal does not send notifications.
- **Service integration:** the portal inbox is separate from native AMS tasks. Requests
  do not issue certificates, bind coverage, report claims to carriers, or move money.
- **Operations:** deployed App Check/MFA, database rules/indexes, backup restoration,
  support/incident ownership, monitoring, legal/source notices, capacity and rollback
  require candidate-specific staging evidence before real client access.
- **Lifecycle:** document export/retention for portal conversations and finer delegated
  client permissions need a product policy and implementation.

## Verification

```sh
npm run typecheck
npm test
npm run build --workspace @openams/web
# Java 21 and Firebase CLI 15.37.0 on PATH; local demo project only:
npm run test:firebase-auth --workspace @openams/api
```

The hosted suite uses actual Auth and Firestore emulators. It checks identity proof,
invitation races, tenant/account isolation, replay, idempotency, concurrent replies,
cookie-purpose separation at the API, account switching, persistent audit, provider
disablement, grant revocation, logout, expiry, branding reservations, and agency
access states. CI runs this suite separately from the normal local suite. Emulator
success does not prove cloud IAM, real mail delivery, App Check, DNS, or restoration.
