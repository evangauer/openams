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
previews. Set `NEXT_PUBLIC_DEMO_URL` at build time to link those previews to an HTTPS demo.
The option's earlier name, `availableWithoutPlan`, is still accepted and read back as
`openWhilePending`; an entry that sets both to different values is refused.

An entry may set `icon`, the sidebar icon: one of `blocks` (the default), `store`,
`sparkles`, `map-pin`, `megaphone`, `badge-check`, `calculator`, `chart-column`, `mail`
or `phone`. It may also set `preview`:

```json
{ "preview": { "description": "What the app does, in up to 240 characters.", "demoUrl": "https://demo.example/tour" } }
```

In a pending agency's workspace, a registered app that the person can't open is then
listed, locked, under "Apps (Preview)" with that description and the optional HTTPS demo
link. Without `preview`, an app the person can't open isn't mentioned. The preview never
loads the app's page or issues an assertion.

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
application origin as the audience. Assertions expire after 60 seconds. Consume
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
