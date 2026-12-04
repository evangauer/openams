# Connected app pages

Hosted sign-in deployments can register externally hosted pages in the agency
navigation. Set `AMS_APPS` to a JSON array of up to eight entries.

```json
[
  {
    "id": "sample-app",
    "label": "Sample app",
    "url": "https://tool.example/work",
    "roles": ["admin", "manager", "member"]
  }
]
```

Each entry may also set `position` (below) and `agencies`: `"all"` (the default) shows
the app to every agency for its roles, and `"listed"` shows it only to agencies that have
their own rule for it ([per-agency rules](#per-agency-rules)). Without external access
control there are no per-agency rules, so a `"listed"` app is never shown.

Set `AMS_APP_URL` to the canonical workspace URL and supply a dedicated PKCS#8
PEM P-256 key as `AMS_APPS_SIGNING_KEY`. The signing key belongs in your
deployment's secret store. Leave `AMS_APPS` unset to disable the feature. Every
connected page needs a separate origin. Plain HTTP loopback is for development.

The frame appears at `#app/<id>`. It requests an assertion by posting
`{ openams: 1, type: "token.request", requestId }` to the configured workspace
origin. Check that replies come from that origin and the parent window.
`token.response` returns the request ID, token, and expiration, or an error.
The workspace also sends a `context` message with its light or dark theme.
A frame can request `open` with `target: { kind: "account", id }` for a visible
account or `toast` with plain text up to 200 characters.

The application server verifies ES256 against the workspace public key from
`/.well-known/jwks.json`. Pin the trusted issuer and key and verify the
application origin as the audience. Assertions expire after 60 seconds. Consume
each `jti` exactly once at the application exchange. Keep assertions out of URLs
and logs. Verify application permissions independently of the identity
assertion. Honor the agency's `read_only` state for application writes.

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
applies to new assertions within 30 seconds and to the sidebar the next time the
workspace loads. Existing assertions expire normally. Applications that establish their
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
  replaces the whole list. Entries follow the same rules as `AMS_APPS`. With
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
origin with JSON `{ "grant": "<authorization_grant>" }`. The response is only
`{ "access": "active" }` or `{ "access": "read_only" }`, never cacheable. It is denied
when the grant is expired or invalid, the membership is inactive or its role changed,
the agency's access is pending or suspended, the agency's rules no longer allow the app
for that role, or the app no longer has the feature. Deny the operation when the check
can't be made, and get a fresh launch when the grant expires.

The grant travels inside the launch assertion, so the browser that launched the app can
see it. Anyone holding it can ask this one question for five minutes, and the answer
reveals only whether that person's access is active or read-only. Keep it with the app
session on the server and out of URLs and logs.

The API process answers these checks, so it needs the same `AMS_APP_URL`, `AMS_APPS`,
`AMS_APPS_SOURCE` and `AMS_APPS_SIGNING_KEY` as the web process. Without them every check is denied.

## What an assertion shares

The assertion goes to the app's origin. It carries the agency ID and name, the person's
user ID, email, name and role, the agency's access state, and the app ID. Register only
apps you trust with that information.
