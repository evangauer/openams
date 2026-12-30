# Client portal

The portal is a two-sided service workspace inside OpenAMS. Clients see their account,
policies, certificates, shared documents, and request conversations, send files with a
request or a reply, and can get what the agency allows on their own: a certificate for a
new holder and auto ID cards. Agency staff work
from the **Client portal** tool in the OpenAMS workspace: a service inbox to assign
requests, reply with files and change status, plus shared documents, what each account's
clients see and can do on their own, and client access.

The local evaluation runs against persisted fictional OpenAMS records. An optional
[hosted portal candidate](hosted-client-portal.md) adds verified client identity,
Firestore persistence, agency branding, and installable web-app metadata. It remains
off by default and requires staging acceptance before real client use. Payments and
carrier integrations are on the roadmap below; neither is connected today.

See the [white label and production plan](portal-production-plan.md) for agency branding,
hosted client access, mobile distribution, implementation stages, and launch criteria.

## Run

Use the repository's Node 24 version and installed dependencies:

```sh
nvm use
npm ci
npm run dev:portal
```

- Client: http://127.0.0.1:4600/portal
- Agency: http://127.0.0.1:4600/#portal (Tools → Client portal in the workspace, where it
  can be pinned to the sidebar; the older `/portal/team` address leads here)

The launcher binds both servers to loopback. It uses `.local/portal` for SQLite,
uploaded files, and development sessions, separate from the standard local AMS data.
`AMS_LOCAL_DIRECTORY`, `AMS_WEB_PORT`, and `AMS_LOCAL_PORT` can override these defaults.
The first launch seeds fictional records, two example conversations, a shared
declarations page for each of the client's policies, the certificate form OpenAMS draws,
two certificates made on it that the client can download, one of which they may make out to
new holders, two listed vehicles with ID cards offered, and a policy with a coming
cancellation the client isn't shown yet. Restarts retain changes, including revoked access
and document visibility. Starting a newer version on an older evaluation adds what is
missing, as far as its sample accounts and policies are still in use, and leaves the rest
alone.

The client side opens under the agency's own name and mark, as a published portal does:
the fictional agency's identity in the local evaluation, the agency's published branding
when hosted. The staff side keeps the OpenAMS workspace identity. The two sides are
separate addresses and do not link to each other. Each client page has its own address,
such as `/portal#certificates`, so Back and Reload keep their place and a link can open one.

## Temporary phone preview

`scripts/portal-preview-gateway.mjs` can share the fictional client experience through
an HTTPS reverse proxy. It is a temporary evaluation link, not hosted client identity.
Keep the local portal running. Build the web workspace and start its production server
on another loopback port; the gateway serves that optimized interface while forwarding
only client API calls to the local portal server. This avoids publishing development
endpoints or depending on development hot reload in a mobile browser.

Start that production server with the evaluation's own `AMS_LOCAL_ENABLED=1`,
`AMS_PORTAL_LOCAL_ENABLED=1`, `AMS_LOCAL_API_URL` and `AMS_LOCAL_TOKENS` so the page
carries the fictional agency's name and mark. A production build reads those details
and nothing else: the local roles and routes stay off in it.

Run `node scripts/portal-preview-gateway.mjs <private-config-file>`. The ignored, private
JSON configuration contains `upstream` (local portal origin), `uiUpstream` (production
interface origin), `port`, `publicOrigin` (exact HTTPS origin), `expiresAt` (epoch
milliseconds), and independent `entryToken` / `cookieToken` values generated from 32
cryptographically random bytes encoded as base64url. Both upstreams must use HTTP on
`127.0.0.1`. Point the external proxy only at the gateway's loopback port.

The entry path `/preview/<entryToken>` sets a Secure, HttpOnly cookie and redirects to
`/portal`, removing the token from the address bar. The gateway requires that cookie
and an unexpired configuration, checks mutation origins, restricts body sizes, and
forwards only the portal page, its assets, and client API paths, including ID cards and
certificate copies. It strips arbitrary incoming forwarding/authentication headers, adds
Secure to the client session cookie, and marks every response `no-transform` so the proxy
in front passes pages through unaltered.
Staff APIs, staff pages, root workspace, and development endpoints are blocked. Keep all
preview state fictional.

The gateway integration test runs with `npm test`, or directly with
`node --test scripts/portal-preview-gateway.test.mjs`.

## Try the complete workflow

1. Choose **Open your portal**. Open a policy or download a shared file. **Certificates**
   lists the ones already made out, ready to download and send again.
2. Request a certificate, policy change, ID card, claim help, billing help, account update,
   new coverage, or a general conversation. Certificate requests collect the holder,
   address, and needed-by date; claims collect the policy and loss date. **Attach a
   file** sends a photo or document with the request.
3. Open the workspace, then Tools → **Client portal**. Find the request, assign it, and
   post a client update; **Attach a file** files it to the account and shares it with the
   client. **Waiting on client** asks the client for information.
4. Refresh the client view or wait for its next refresh. Reply to the request, with or
   without a file, or send a file alone; it returns to **Received** in the agency inbox.
   The conversation retains both sides' messages, and each file a client sends is its
   own message there.
5. Upload a file from the client Documents page. It is an actual immutable AMS document.
   In the team Documents page, share or unshare a file and verify client download access.
   **Share with client** next to a file on the account's own page does the same.
6. In **Client access**, invite a fictional contact to a specific account. Open the
   single-use link in a separate browser profile to test the client boundary.
   Revoke that access and refresh the client view: the session is no longer accepted.
7. As the client, choose **Get a certificate**, enter a new holder and issue it. The PDF
   downloads at once, appears in Certificates and Documents, and is filed in the workspace
   under Certificates as an issued copy. On an iPhone or iPad, choose **Send or save**
   instead: it opens the device's own menu to email, message, print or save the PDF.
   Choose **Get an ID card** to download cards for the listed vehicles.
8. In the workspace, open Client portal → **Policies & self-service**. Turn the certificate
   or the ID cards off and reload the client view: the client is offered a request instead.
   Hide a policy, or show the coming cancellation, and reload again.
9. As the client, request a certificate the team has to prepare. In the workspace, open the
   request and choose **Make the certificate**. Issue it, share it, and answer the request.

For a renewal, staff can [route a request to an expiring policy](renewal-handoffs.md#start-from-incoming-work)
and assign an internal review. The portal conversation keeps its own owner and
status. Routing does not send a client update.

## What clients see of their policies

Clients see the carrier, number, dates, premium and coverages of each policy on their
account that is past draft. Client portal → **Policies & self-service** lists them for one
account at a time, starting with the accounts whose clients can sign in. Administrators,
managers and members can:

- **Hide a policy.** It leaves the client's pages and their export, and they can't make a
  certificate or download ID cards from it. Files already shared stay shared, including
  certificates that list it; unshare those under Documents. A renewal starts as the term
  before it was left, so it stays hidden until someone shows it. After that, each term is a
  choice of its own.
- **Show a coming cancellation or non-renewal.** One recorded on a policy stays private
  until someone shows it. The client then sees the date on that policy. A later notice on
  the same policy is a new decision, and starts private again.

Once a policy has ended, its status says so to the client whether or not the notice was
shown.

## What clients can do on their own

Both are the agency's standing choice per record, made under **Policies & self-service**,
and both stop on their own when the records behind them change.

- **A certificate for a new holder.** An administrator or manager may let a client
  reissue a certificate that staff made and issued. A copy refills the same form with
  every field staff reviewed; only the holder and the certificate date differ. It runs
  through the same reissue, preparation, issuance and delivery steps as staff work,
  attributed to the portal contact, and is filed under Certificates and the account's
  documents. Copies pause when the account or a policy on the certificate changed after
  review, a policy is hidden, set to cancel or no longer active, or the form is no longer
  used; the client is then offered a request, and what they typed goes with it. A
  certificate cannot be offered when its wording names its original holder or gives the
  certificate holder a status of their own (additional insured, waiver, loss payee), or
  when the holder's name and address aren't in boxes of their own on the form: a copy would
  then say something staff did not review. Those always go through a request. See
  [certificates](certificates.md#6-copies-a-client-issues-in-the-portal).
- **Auto ID cards.** For an active auto policy with its vehicles listed (year, make,
  model and VIN), staff may offer cards. They are drawn from the agency's policy record
  each time the client downloads them, one card per vehicle, and say that the agency
  issued them from its record. A carrier, policy number, VIN or insured name too long
  to print in full is never shortened; such a policy cannot offer cards. Nothing is
  sourced from or sent to a carrier. Whether
  agency-issued cards are acceptable proof depends on the state and the carrier; the
  agency decides which policies to offer them for.

The client's **Certificates** page keeps every certificate whose PDF is shared with them,
whether staff made it or they did, with its holder, its coverage and the date it was
issued. They can download one again, or send it on from an iPhone or iPad, and start a new
one for the same holder. When a policy on a certificate changed or ended, or the agency
voided it, the page says not to send it again.

**Overview** highlights the nearest active term ending within 90 days that
has no linked next term visible to the client starting on its end date.
Select the date to see all current terms ending that day, or clear the search
to see other dates. All policies remain available in **Policies**, nearest
current end first. A cancellation or non-renewal the agency has chosen to
show takes priority over the date shortcut. Multiple notices open together,
earliest first.

In **Policies**, search by line, carrier, policy number or end date, including
a month such as `Feb 2027`. Open a policy to see its shared files and open
requests. Requests waiting for a reply come first. Completed conversations
remain in **Requests**, where clients can also search by policy number.

An end date does not promise a renewal. **Ask about renewal** is available
for each active term in that 90-day window without a visible next term or
notice. It opens an editable message. Only **Send request** submits it to
the agency. If that policy becomes unavailable while the client is typing,
the draft stays open until the client chooses another destination or closes it.
The policy detail shows when the agency record was edited and lets the client
ask for a status check. The edit date does not indicate a carrier check.
Before inviting a contact, review what **Policies & self-service** shows for
the account, its shared documents and its conversations. The invitation covers
the account as a whole.

Staff sections load independently. Client access lets managers and administrators
page through grants, search by exact contact email or account, and revoke a grant
even when the agency is read-only. Each contact on an account can see the same
shared files and client-visible conversations. Revoking one contact leaves other
contacts’ grants intact. Only the visible staff inbox polls every 15 seconds. Client access, account
selection, documents, and self-service use separate pages. Documents show the newest files
first and can be narrowed to one account; people who can add files can also share them
from the account's own **Files** list. Other document and inbox filters and counts
refer to the displayed page. New activity appears first in the inbox.
Firestore requests saved before activity indexing remain accessible in subsequent
pages, sorted within each historical page. Updating a request adds it to the recent
activity index.

Client access supports exact email lookup and filtering by account. New grants use
the email index. In Firestore, older grants can lack an indexed email. Continue
through the historical pages to find all matches. The account filter uses the stored
account ID across both generations. Revoked contacts and expired links remain
visible. Reissuing an expired link checks the current grant inside the same
transaction that replaces it.
Conversation updates use record versions to protect newer work.

## Local evaluation boundaries

- Client sessions are separate from staff sessions. Clients cannot call staff APIs.
- A server-side grant determines the agency and account. No client-supplied account
  or tenant ID is accepted for client reads, requests, replies, or uploads.
- Policy and account responses use explicit field projections. Internal notes,
  commissions, storage keys, and records belonging to other accounts are excluded.
- Documents are private by default. Only explicitly shared files and a client's own
  uploads are visible. Authorization is checked again for every download.
- Invitation tokens are single-use, stored hashed, and expire after 24 hours. Sessions
  expire after 12 hours; grants after 30 days. Revocation invalidates existing tokens.
- The browser stores the session in an HttpOnly, SameSite=Strict cookie, scoped to the
  portal API. Invitation secrets are removed from the URL before exchange.
- Staff portal access is limited to administrator, manager, and member roles. Viewer
  and accountant sessions cannot manage invitations or client service.
- Requests and messages are durable SQLite data. Writes use a shared serialized
  connection, transactions, version checks, retry receipts, and a portal audit table.
- File uploads use the existing AMS file verification and immutable storage. The
  original AMS audit records attribute uploads to the portal contact.
- A file sent from a conversation is the same kind of upload with a destination. It is
  refused before anything is stored unless that conversation belongs to the client's
  account and has room. It is filed under the account as correspondence, shared with
  the client, and added to the conversation as its own message. A reply cannot name a
  document; only an upload adds a file. In the hosted portal the file waits in
  quarantine first: both sides see it as being checked, and the message, the share and
  the team notification are written together once the scan passes. A file that fails
  its scan never becomes a document or a message.
- Local demo entry is disabled outside the explicit local portal launcher. The
  optional hosted adapter uses verified identity and its own secure session cookies.

Portal conversations live in the Client portal tool's service inbox. They are not
silently copied into the existing AMS service-request list. Policy changes, account edits, and
claim reporting remain requests for staff review, not automatic record or carrier changes.

## Competitive baseline and next build stages

Reviewed November 29, 2026, against vendor documentation:

- [Vertafore InsurLink](https://help.vertafore.com/AMS360/content/aanext_gen/utilities/insurlinksetupworkflow.htm)
  establishes policy visibility, documents, client access controls, change requests,
  auto ID cards, claims, and certificates as the core agency-portal workflows.
- [Applied CSR24](https://www1.appliedsystems.com/globalassets/all-documents/resources/brochures-data-sheets/applied-csr24_en-us.pdf)
  adds agency branding, mobile service, document access, certificate processing,
  policy servicing, and payment options.
- [GloveBox ClientHub](https://gbu.gloveboxapp.com/knowledge/exploring-gloveboxs-clienthub)
  emphasizes simple access to policies and documents, service requests, certificates,
  claims, quotes, and configured payment links.

The build covers the shared account, document and request workflow on both sides, files
in the conversation from staff and from clients, certificate copies for new holders and
auto ID cards. Roadmap:

1. **Hosted acceptance:** exercise the implemented identity, persistence, branding,
   attachments and self-service against the deployed candidate. Complete recovery/MFA
   policy, retention, large-agency pagination, and operational acceptance.
2. **Payments, in two steps.** First, carrier pay links: for a carrier-billed policy, the
   agency records where the client pays that carrier and the portal sends them there,
   stating plainly that the carrier takes the payment. Second, agency-billed invoices
   paid through a payment processor the agency connects, posted to the existing invoice
   and receipt records only on the processor's confirmation.
3. **Servicing integration:** link portal requests to native AMS services/tasks and
   renewal intake, and connect claim notices to the existing claim-review workflow.
4. **Text channel:** invitations, sign-in codes and nudges by text message.
5. **Certificates and ID cards, further:** holder lists a client can reuse, a link or
   code a holder can use to verify a certificate, agency-chosen wording options, and
   cards for fleets described without individual vehicles.
6. **Broader customer workflows:** claim start by carrier, Spanish, e-signature, renewal
   questionnaires, finer client permissions and notification settings, an accessibility
   audit, and actual agency/client trials.

## Design and validation

The source design is OpenAMS's brand theme and its `docs/screenshots/my-day.webp`
reference. The generated [portal concept](portal-design/concept.png) establishes the
client information hierarchy. The implementation reuses the existing doorway mark,
Instrument Sans, white surfaces, warm canvas, saffron navigation, and outline icons.

Intentional differences from the concept are driven by actual product behavior:

- A time-neutral greeting avoids displaying “Good morning” at night.
- Real local record names, policy terms, and carriers replace illustrative image text.
- An ID-card action requests a document; it does not pretend an official card exists.
- A refresh action and claim-help action support the two-sided workflow.
- The agency's own name and mark replace the image generator's approximate logo.
- Responsive navigation and smaller type at narrow widths retain usable controls.

Run `npm run check` for repository checks. `apps/api/tests/portal.test.mjs` covers
account/agency isolation, private fields, file access, request retries, concurrent
updates, invitation reuse, expiry, revocation, roles, and audit persistence.

The initial local validation passed the repository check: release hygiene across all
407 tracked paths, typechecks, 181 API tests, web tests, and the production build.
One existing Firebase-specific test was skipped; hosted Firebase acceptance was not run.
The final small presentation changes also passed the web typecheck and browser checks.

Playwright Chromium verified the full request → staff assignment/reply → client reply
→ completion loop, actual upload/download, share/unshare, invitation exchange, and
revocation. It also checked cookie attributes and cross-origin mutation rejection.
The built-in browser host was unavailable, so Playwright was the verification fallback.

Visual comparison used the concept at its native 1536×1024 size and screenshots at
1536×1024, 1280×800, 390×844, and 360×800. The concept and final screenshots were
inspected directly. The fidelity review covered:

- **Composition:** the sidebar, quick actions, coverage list, request list, and team
  column retain the concept's hierarchy. The narrower sidebar follows the live AMS.
- **Palette:** the render uses white surfaces, `#f3f1ec` canvas, graphite text, and
  saffron selection/attention states; no image-generated gradient or tint was added.
- **Typography:** Instrument Sans and deliberate control sizes match the AMS's density.
  Quick-action and record text were increased after the first screenshot review.
- **Brand and icons:** the source doorway mark replaces the generated approximation;
  consistent outline icons identify navigation, file actions, policies, and messages.
- **Copy:** the first-viewport copy was checked. All deviations are listed above and
  reflect real records or necessary workflow controls; no extra promotional claims.
- **Responsive behavior:** the hidden mobile sidebar is also hidden from keyboard
  navigation. Desktop columns stack on mobile, drawers remain usable, and no viewport
  has horizontal page overflow. Policy filtering and Escape-to-close were exercised.
- **States:** team status wording is “Waiting on client”; client wording is “Needs
  your reply.” Empty document searches, persisted updates, and revoked sessions render
  their expected state. No framework overlay or page JavaScript error was observed.

The final implementation was visually verified against the concept and existing AMS
reference with the intentional differences above; no outstanding clipping, overlap,
missing assets, or unresponsive primary controls were found in the tested viewports.

Local evaluation does not establish production security, carrier acceptance, payment
processing, hosted reliability, or complete competitor feature parity.
