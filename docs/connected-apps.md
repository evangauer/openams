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

An optional integer `position` from 1 to 128 places an app in the visible sidebar.
Positions start at one and clamp to the end. Unpositioned apps follow navigation.

## Per-agency rules

With [external access control](external-access.md), the outside system can set rules
for one agency with `PUT /api/internal/access/v1/agencies/{agencyId}/apps`. A rule can
move an app or narrow the roles registered for it, never add an app or widen its roles.
An empty role list turns the app off for that agency, and apps without a rule keep the
deployment's settings. Register an app with `"agencies": "listed"` to show it only to
agencies that have a rule for it. OpenAMS never calls out to fetch rules: they are stored with the
agency's access state, recorded in its audit trail, and checked again whenever an
assertion is issued. A change applies to new assertions within 30 seconds and to the
sidebar the next time the workspace loads. Existing assertions expire normally.
Applications that establish their own sessions must enforce their own session lifetime.

## What an assertion shares

The assertion goes to the app's origin. It carries the agency ID and name, the person's
user ID, email, name and role, the agency's access state, and the app ID. Register only
apps you trust with that information.
