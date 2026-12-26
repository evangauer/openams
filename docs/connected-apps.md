# Connected app pages

Hosted sign-in deployments can register externally hosted pages in the agency
navigation. Set `AMS_APPS` to a JSON array of up to eight entries.

```json
[
  {
    "id": "sample-app",
    "label": "Sample app",
    "url": "https://tool.example/work",
    "roles": ["admin", "manager", "member"],
    "openWhilePending": true,
    "authorization": true
  }
]
```

Each entry may also set `position` (below) and `agencies`: `"all"` (the default) shows
the app to every agency for its roles, and `"listed"` shows it only to agencies that have
their own rule for it ([per-agency rules](#per-agency-rules)). Without external access
control there are no per-agency rules, so a `"listed"` app is never shown.
Set `"openWhilePending": true` to grant the app access during `pending`,
`active`, and `read_only` core access states. It defaults to false. Suspension,
membership and role checks, and per-agency app rules still apply. A pending agency
with such an app can open it and manage its team while the core modules are shown as
previews: an OpenAMS card in the sidebar opens an overview of every tool, a few leading
and all colored by family. Resting the pointer on a tool, or moving focus to it, shows its
screenshot at the top of the overview, and so do the buttons under the screenshot; choosing
a tool opens its own preview with a screenshot (apps/web/public/previews, see
[Preview screenshots](preview-screenshots.md)). Set `NEXT_PUBLIC_DEMO_URL` at build time
to an HTTPS demo of OpenAMS to add "Try the live demo" to the overview and a "Try it live"
link that opens the same tool there.
The option's earlier name, `availableWithoutPlan`, is still accepted and read back as
`openWhilePending`; an entry that sets both to different values is refused.

Optionally set `AMS_OVERVIEW_URL` at runtime to the public HTTPS address of a walkthrough
on a separate origin from `AMS_APP_URL`. Leave out credentials, query parameters and fragments.
The overview then shows the introduction and a sandboxed player. It receives no sign-in message
or referrer. The frame uses 16:9 on wide screens and 9:16 on phones. The walkthrough must
allow the workspace origin to frame it. Choose **Explore the tools** above the player or
expand **Explore OpenAMS** below it to see the tool previews,
the optional demo and any activation options available to you. Opening and closing this
section keeps the player in place. Without a valid setting, the overview uses screenshots.

For public preview servers that sleep between visits, the optional server setting
`AMS_PREVIEW_WARMUP_URLS` accepts a JSON array of up to three exact HTTPS URLs, for
example `["https://media.example/tour"]`. List only public pages you operate. A visit
to the hosted workspace starts an anonymous HEAD in parallel with rendering for each
listed URL that is still the configured overview or a registered preview. Use canonical
URLs on the default port without credentials, parameters or fragments. No request headers
from the visitor are copied. No redirects are followed. Each server process waits five
minutes before another successful check, or 30 seconds after failure. Idle deployments
make no periodic requests. Leave unset to disable this behavior.

An entry may set `icon`, the sidebar icon: one of `blocks` (the default), `store`,
`sparkles`, `map-pin`, `megaphone`, `badge-check`, `calculator`, `chart-column`, `mail`
or `phone`. It may set `logo`, shown in place of the icon wherever the app appears (the
sidebar, its card and its preview): a square PNG, JPEG, WebP or SVG image inlined as a
base64 `data:` URL (`data:image/png;base64,…`), at most 16,384 characters. OpenAMS
fetches nothing for it; about 128 pixels square is enough. It may also set `preview`:

```json
{
  "preview": {
    "description": "What the app does, in up to 240 characters.",
    "tagline": "Sample tagline",
    "accent": "#2e5a88",
    "highlights": ["One short point.", "Another short point."],
    "embedUrl": "https://media.example/walkthrough",
    "action": { "label": "Turn on Sample app", "url": "https://tool.example/start" },
    "demoUrl": "https://demo.example/tour"
  }
}
```

In a pending agency's workspace, a registered app that the person can't open then gets a
card in the sidebar, above the OpenAMS card: its icon on a tile of its `accent` color, its
label, and its `tagline` (or "App preview"). The card opens its preview page, which shows:

| Field | Required | Shown as |
| --- | --- | --- |
| `description` | yes | The text under the title, 1 to 240 characters. |
| `tagline` | no | The line above the title (1 to 40 characters) instead of "App preview"; also the line under the app's name on its card. |
| `accent` | no | The card's color, as `#rrggbb`. The icon on it is black or white, whichever reads better. Without it the card takes the sidebar's own colors. |
| `highlights` | no | One to four short points (each 1 to 80 characters) under the description. |
| `embedUrl` | no | The preview's visual: a public page in a sandboxed frame. |
| `action` | no | The primary button: `label` (1 to 40 characters) opens `url` in a new tab. |
| `interest` | no | The primary button instead: `label` (1 to 40 characters) opens `url` in a pop-up that may learn who is interested ([Showing interest](#showing-interest)). Not with `action`. |
| `demoUrl` | no | A secondary "Explore the demo" link, opened in a new tab. |

Text is trimmed. Every URL is at most 1,024 characters, `https` and without credentials.
`embedUrl` also has no fragment and its origin is not the workspace's own; plain HTTP
loopback is allowed for development, as for app URLs. An entry with any other field in
`preview` is refused.

Without `action`, the primary button activates OpenAMS for the agency (administrators
only), as on the OpenAMS previews. Use `action` for an app that is switched on separately
from activating OpenAMS; the button opens the page in a new tab with no opener or referrer.

The frame for `embedUrl` spans the width under the preview's copy on wide screens (16:10,
at most 620 pixels tall), is 4:3 at middle widths, and takes most of a phone's height
(440 to 640 pixels), so a page that fits itself to the frame it is given shows near full
size. It is lazy-loaded, with
`sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"`
and `referrerpolicy="no-referrer"`. Point it at a page made to be shown to anyone, such as
an animated product tour: OpenAMS sends it nothing (no assertion, no messages, no context
about the person or the agency), and its origin joins the page's `frame-src` policy only
while the app is registered. Without `preview`, an app the person can't open isn't
mentioned. The preview never loads the app's own page or issues an assertion.

Set `AMS_APP_URL` to the canonical workspace URL and supply a dedicated PKCS#8
PEM P-256 key as `AMS_APPS_SIGNING_KEY`. The signing key belongs in your
deployment's secret store. Leave `AMS_APPS` unset to disable the feature. Every
connected page needs a separate origin. Plain HTTP loopback is for development.

To check a list before you deploy or send it, run
`npm run check:apps -- apps.json --app-url https://app.example.org` (or set `AMS_APPS` and
`AMS_APP_URL`). It applies the same rules as startup and prints the list as OpenAMS will
store it, or the reason it would be refused.

The frame appears at `#app/<id>`. It requests an assertion by posting
`{ openams: 1, type: "token.request", requestId }` to the configured workspace
origin. Check that replies come from that origin and the parent window.
`token.response` returns the request ID, token, and expiration, or an error.
The workspace sends `{ openams: 1, type: "context", theme, appearance? }` when the frame
loads and again when the workspace theme or color scheme changes. `theme` is `"light"`
or `"dark"`. Apps may ignore the optional `appearance.colors` palette. Its values are
CSS colors from the current workspace, and any unavailable colors are omitted.

| Color | Workspace role |
| --- | --- |
| `ink` | Primary text |
| `muted` | Secondary text |
| `canvas` | Page background |
| `surface` | Card and panel background |
| `line` | Borders and dividers |
| `accent` | Accent fills |
| `onAccent` | Text and icons on an accent fill |
| `accentSoft` | Subtle accent background |
| `link` | Link text |
| `positive` | Success and positive status |
| `danger` | Errors and destructive actions |

A frame can request `open` with `target: { kind: "account", id }` for a visible
account or `toast` with plain text up to 200 characters.

## Entry links

An app registered with `"entryLinks": true` can send people straight to itself through
the workspace's sign-in: for example, a site the app runs links to
`/?entry=sample-app#agency=Fixture&email=owner@example.test&name=Sam%20Lee&tz=America/New_York`.
After sign-in (and agency setup, if the person has none) the workspace opens the app at
`#app/sample-app`, once, if the person can open it in that agency. The sign-in card names
the app with its `label` and `icon`. `agency`, `email`, `name` and the IANA time zone `tz`
prefill sign-in and setup as described in
[Hosted identity](hosted-identity.md#links-that-prefill-sign-in-and-setup).

A link for an app that isn't registered with `entryLinks` loses its entry parameters and
is otherwise ignored, as is a waiting entry once its app stops taking them. Only the app
the link names ever receives its handoff.

Links can omit `handoff` and let the app link the person by the
[verified email in the assertion](#what-an-assertion-shares). When the app already knows
the person's agency, `tenant=<tenant ID>` (letters, digits, `_` or `-`, up to 128
characters) opens the app in that agency if the person is an active member. With a plain
link and a hint for any other agency, the workspace ignores the hint.

To send a signed handoff, add `handoff=<opaque-token>` in the fragment. If the link's
`email` differs from the signed-in user's, the host offers to sign out and leaves the
handoff unused. A person with agencies chooses which one the app is for (or creates
one); the choice names the app by its `label`, and an agency the `tenant` hint names is
marked as already linked. The host preserves the handoff in session storage during
sign-in and setup. Once the user asks for a sign-in link, a copy also waits in local
storage, so a link that opens in another tab of the same browser (the usual case on a
phone) still finds it; the copy is taken once, only by the email it was kept for, and
removed when the handoff is used, dismissed or an hour old. The host binds the handoff to
a hinted agency where the user is an active member, or to the agency the user chooses or
creates. It sends the handoff as the optional `handoff` field in both the successful
`token.response` and the `context` message, only to the named app and only in that agency.
After verifying and redeeming the handoff, the iframe sends
`{ openams: 1, type: "handoff.done" }` to the workspace origin. The host keeps the
handoff available until acknowledgement, dismissal, or expiry after 60 minutes.
The host also accepts `handoff` and `tenant` in the query for older links. Use the fragment for
new links so the token is absent from HTTP requests and ingress logs.

The handoff is opaque to OpenAMS: the app must verify it on its own server, bind it to
the agency in the assertion, and accept it once.

The application server verifies ES256 against the workspace public key from
`/.well-known/jwks.json`. Pin the trusted issuer and key and verify the
application origin as the audience. Assertions expire after 60 seconds and are
issued at most 30 times a minute per person. Consume
each `jti` exactly once at the application exchange. Keep assertions out of URLs
and logs. Verify application permissions independently of the identity
assertion. Honor the assertion's `access` claim for application writes.
Apps with `openWhilePending` receive `access: "active"` and a separate `core_access`
claim with the agency's core state.

Each person arranges their own sidebar under Settings, connected apps included: they
can reorder everything, move an app under Tools, or bring it back. Their layout is kept
on their device. An app a person has never seen joins the end of their sidebar.

An optional integer `position` from 1 to 128 only suggests where an app starts for
someone who hasn't arranged their sidebar. Positions start at one and clamp to the end;
apps without one follow the standard pages.

## Per-agency rules

With [external access control](external-access.md), the outside system can set rules
for one agency with `PUT /api/internal/access/v1/agencies/{agencyId}/apps`. A rule can
move an app or narrow the roles registered for it, never add an app or widen its roles.
Rules must name registered apps; others are refused. An empty role list
turns the app off for that agency, and apps without a rule keep the deployment's
settings (or stay hidden, for `"listed"` apps).

OpenAMS never calls out to fetch rules: they are stored with the agency's access state,
recorded in its audit trail, and checked again whenever an assertion is issued. A change
applies to the next assertion and to the sidebar the next time the workspace loads. Existing assertions expire normally. Applications that establish their
own sessions must enforce their own session lifetime. If stored rules can't be read,
every connected app is off for that agency until the rules are replaced. Turning
external access control off ignores stored rules.

Rules decide who can open an app, not who can see that it exists: every registered app's
label and URL are part of the workspace page.

## Setting the app list at run time

By default the list is `AMS_APPS` and changes only when the deployment restarts. A
deployment with [external access control](external-access.md) can instead let that same
outside system replace the list while OpenAMS runs. Set `AMS_APPS_SOURCE=external`; it
needs `AMS_ACCESS_CONTROL=external`, `AMS_APP_URL` and `AMS_APPS_SIGNING_KEY`, and
startup fails without them.

- `GET /api/internal/access/v1/apps` returns `{ apps, revision, managed }`. `managed` is
  false when the list is `AMS_APPS` only.
- `PUT /api/internal/access/v1/apps` with `{ "apps": [ ... ], "expectedRevision": 3 }`
  replaces the whole list. Entries follow the same rules as `AMS_APPS`, including
  `openWhilePending`, which is stored and read back only when it is `true`, and
  `entryLinks`, `icon` and `preview`, which are stored and read back only when set. An
  OpenAMS release older than an option refuses a list that uses it, so update OpenAMS
  before the outside system starts sending a new option. With
  `expectedRevision`, a list that changed since it was read is refused with 409
  `apps_conflict`. Without `AMS_APPS_SOURCE=external` the answer is 409 `apps_not_managed`.

The list is stored in this deployment's database. Until one is stored, `AMS_APPS`
applies, so an existing deployment keeps its apps when it turns this on. An empty list
is a list: it removes every app. A stored list that can't be read turns every connected
app off until it is replaced. A change reaches the sidebar, the page's frame policy and
new assertions within 30 seconds; assertions already issued expire normally.

Whoever can set this list decides which outside origins receive signed assertions about
your users, so turn it on only when you trust the access caller with that. The signing
key never leaves the deployment's secret store, and `/.well-known/jwks.json` is served
as soon as the key is configured, before any app is registered.

## Showing interest

An app that people ask about before they can use it can set `preview.interest`
(`{ "label": "I'm interested", "url": "https://site.example/interest" }`) instead of
`action`. The preview's primary button then carries that label, with "Shares your name,
email, agency and role with <app>." under it. Pressing it opens `url` in a pop-up over the
preview, framed with `sandbox="allow-scripts allow-same-origin allow-forms allow-popups
allow-popups-to-escape-sandbox"` and no referrer. The page's origin joins the workspace's
`frame-src` policy while the app is registered.

With both `embedUrl` and `interest`, the walkthrough comes first (16:9 on wide screens,
9:16 on portrait phones). The interest button and sharing notice sit directly below it.
Expand **Explore [app name]** for the description, highlights and optional demo link.
Watching the walkthrough or reading these details does not load the interest form or
share your identity with it.

### Optional preview pages

Set `AMS_PREVIEW_PAGES` on the web service to add an introduction above an app’s
walkthrough. If the app offers an interest form, its button and sharing notice appear
in the introduction. Otherwise, Explore features opens the details below the video
without sharing a user’s information. Apps with a direct action keep their existing
link layout. The page can show places where agencies use
the product, attributed quotes and answers to common questions. Up to five badges
appear at once. Longer lists rotate one badge at a time. Screen readers and visitors
who prefer reduced motion get the full list without animation.

The workspace allows autoplay in this video frame and the OpenAMS tour. The
player should start muted, respect reduced motion and keep a play button available
if the browser prevents playback. The interest form has no autoplay permission.

```json
[{
  "id": "sample-app",
  "label": "Sample app",
  "page": {
    "heading": "Capture a request.",
    "emphasis": "Assign it once.",
    "places": [{ "code": "SC", "name": "Sample City" }],
    "quotes": [{ "quote": "A useful example.", "attribution": "Fictional agency", "place": "SC" }],
    "questions": [{ "question": "How can I try it?", "answer": "Watch the sample tour." }]
  }
}]
```

All text is public and rendered as plain text. Include only approved copy. Omit
`places` or `quotes` when there is no verified material. A page requires a matching
app ID and label, two headline parts, and one to four questions. It supports up to
twelve places and two quotes. Each place needs a unique code. A quote can use
`place` to reference a listed code and display its badge and full name beside the
attribution. The setting accepts up to four distinct apps. Invalid
configuration leaves the normal previews in place. This setting cannot add an app,
change access or set any URL.

### Interest form

The `interest.url` follows the `embedUrl` rules, and its origin may be neither the workspace's nor the
app's own `url` origin, so an assertion for the page can never pass for one that launches the
app.

The page asks who is interested by posting `{ openams: 1, type: "interest.request",
requestId }` to the workspace origin. The workspace answers `{ openams: 1, type:
"interest.response", requestId, token, expiresAt }`, or `error` in place of the token. The page
can post `{ openams: 1, type: "close" }` to close the pop-up, and receives `{ openams: 1,
type: "context", theme }` when it loads. Check that messages come from the parent window and an
origin you expect.

The token is signed like a launch assertion (ES256, the same key and JWKS) and lives 60
seconds. Its claims are `iss`, `aud` (the interest page's origin), `app`, `purpose:
"interest"`, `sub`, `agency`, `agency_name`, `role`, `email` (verified), `name` when known,
`iat`, `exp` and `jti`. It has no `access` claim and no authorization grant: it says who
asked, not what they may use. Verify the signature, `iss`, `aud`, `purpose`, `app` and `exp`
on your server, and accept each `jti` once. Any active member of an agency can get one, at most
ten a minute, and only after choosing the button.

## Current authorization

Set `"authorization": true` for an app that needs to confirm, before doing work, that
the person still has access. Its launch assertion then includes an
`authorization_grant` bound to the app, the person, the agency and the person's role,
valid for five minutes.

From the app server, send `POST /api/apps/<id>/authorization` to the pinned workspace
origin with JSON `{ "grant": "<authorization_grant>" }`. The non-cacheable response
contains `access` (`"active"` or `"read_only"`). Apps with `openWhilePending` receive
`access: "active"` and a separate `coreAccess` field with the agency's core state. The check uses the
grant's agency even after the person selects a different one. It is denied when
the grant is expired or invalid, the membership is inactive or its role changed,
the agency is suspended, the agency is pending and the app requires core access,
the agency's rules no longer allow the app for that role, or the app no longer
has the feature. Deny the operation when the check
can't be made, and get a fresh launch when the grant expires.

The grant travels inside the launch assertion, so the browser that launched the app can
see it. Anyone holding it can check that person's app access for five minutes. Keep it with the app
session on the server and out of URLs and logs.

The API process resolves which apps open while pending and answers current authorization checks,
so it needs the same `AMS_APP_URL`, `AMS_APPS`, `AMS_APPS_SOURCE` and `AMS_APPS_SIGNING_KEY`
as the web process. Without them every check is denied.

## What an assertion shares

The assertion goes to the app's origin. It carries the agency ID and name, the person's
user ID, email, name and role, the agency's access state, and the app ID. Register only
apps you trust with that information.

The `email` claim is the person's verified sign-in email. OpenAMS requires a verified
email when issuing a session cookie and when validating a session (the session exchange
and session verification in [identity.ts](../apps/api/src/firebase/identity.ts)).

## Introduce an app at sign-in

A deployment can set `AMS_SIGN_IN_APPS` to a JSON array of up to two public descriptions.
Each entry has the registered `id`, a `summary` of at most 48 characters and, optionally,
a sign-in `title` (60 characters) and `lead` (160 characters). Only registered apps with
entry links or a preview can appear. Marks come from the current app
list. Set an optional `brandName` (up to 48 characters) when the product name differs
from its workspace label. `lettering` can be `dm-sans` or `dm-serif-display` to match
a typographic wordmark. The light version can use the registered preview accent.
An optional `agencyNameHint` (up to 120 characters) tells someone adding an agency
which name to use. The title, lead and hint apply only to an enabled entry link
for that app. The hint is display text and never changes the suggested name.
An absent or invalid setting leaves the standard welcome in place. This setting is
public display text and has no effect on access.

```json
[{"id":"directory","summary":"Profiles and contacts","title":"Open your directory","lead":"Use your directory email."}]
```

## Preassigned offices (optional)

For hosted open sign-up, set `AMS_OFFICE_APP` to one registered app ID and configure
`AMS_TERMS_URL` and `AMS_TERMS_VERSION`. Other deployments keep the usual setup.
Choose one source for current assignments. Keep browser writes denied. Never give
the external app database credentials.

**Live source.** Use this for first sign-in when the verified user ID isn't
known yet. Set these server-only settings together on the identity service.

- `AMS_OFFICE_SOURCE_URL` is the trusted HTTPS endpoint, without query or
  credentials. Redirects are refused.
- `AMS_OFFICE_SOURCE_KEY` is a dedicated random bearer secret of at least 32
  characters shared only with that service. Use different keys per deployment.
- `AMS_OFFICE_SOURCE_SUBJECTS` is a comma-separated list of explicitly enrolled
  subjects. Each is lowercase hex HMAC-SHA256 keyed by that secret over the
  UTF-8 trimmed, lowercase verified email. Keep this list private.

Only allowlisted subjects trigger a POST. The body is `{"subject":"…"}` with
`Authorization: Bearer <key>`. Respond with the same subject, appId and offices
as JSON, omitting email. The source must verify current ownership, return
an empty array for withdrawn access, and fail on uncertainty. Keep IDs and
ordering stable. The identity service checks the live list on review, acceptance
and subsequent access, shares one read across the offices in a membership list,
and refuses access on timeout or invalid responses. Remote verification and
the local transaction are separate operations. Recheck authorization in the
companion on every access. Withdraw assignments at the source before removing
enrollment. Never leave old local assignments when switching sources.

**Local projection.** With all three live settings absent, a trusted deployment
importer can maintain the following server-only Firestore projection at
`officeAssignments/{firebaseUid}`.

```json
{
  "appId": "directory",
  "email": "owner@juniper.example",
  "offices": [
    { "id": "bay-1", "name": "Juniper Bay Agency", "city": "Lake Vale",
      "street": "100 Fern Street", "timeZone": "America/Chicago" }
  ]
}
```

Resolve the verified UID and email before onboarding. Publish the whole list
atomically, up to 20 distinct IDs (letters, digits, hyphen or underscore, 1–128
characters). City and street are optional. Never reuse IDs: an ID's records
stay with it. Each ID has one owner at a time. Other teammates use invitations. Remove a revoked ID immediately
or delete the projection. Access checks use the latest projection, so delays in
the importer delay revocation. Removing an assignment preserves records and
the membership slot. Independent team invitations remain separate.

The companion maps each listing to the agency in the existing verified app
grant using `office_` followed by lowercase hex SHA-256 of UTF-8
`JSON.stringify([appId, officeId])`. A matching identifier alone grants no
access. Verify the grant, role and current assignment before allowing edits.
Use the app authorization check for subsequent requests.

The hosted review submits the selected IDs, current terms version and a digest
of the displayed assignment and identity. The API rereads the assignment and
writes workspaces, memberships and a receipt in one transaction. Receipts under
`identity_users/{uid}/officeConsent/{offer}` include the exact covered list,
terms URL and version, identity and time. Replaying the same selection is safe.
Conflicting selections require reload. Exclusions apply to that offer. Publish
an updated assignment to offer new offices. Existing workspace settings are
preserved. This flow requires no sign-up request from the companion app.

**Changing the owner.** Withdraw the office from the old owner first, then assign the
same ID to the new one. When the new owner accepts, they become an administrator of the
existing workspace, with its records and team. Acceptance is refused while anyone else
is still assigned. An invited teammate who becomes the owner then holds access through
the assignment, so withdrawing it later removes their access. If the same account
changes its verified email, assign the offices to the new address. The membership
follows on the owner's next visit.

**Outages.** While the live source can't be reached, owners are refused. Invited
teammates can open the workspace and read, but changes and scheduled work wait, because
the team can't be verified.

**Rolling back.** Office memberships are stored as inactive with their real state beside
them, so a version without this feature refuses every office owner, current or
withdrawn. Invited teammates keep their access. Returning to this version restores
current owners. Don't reactivate an owner by hand while rolled back.
