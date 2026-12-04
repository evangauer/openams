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

For dynamic rules, configure an HTTPS `AMS_NAVIGATION_POLICY_URL` and a dedicated
`AMS_NAVIGATION_POLICY_SECRET`. The server sends a GET with the verified agency ID
in the `agency` query parameter and the secret as a bearer token. Return a JSON
array of objects such as `{"id":"sample-app","position":2,"roles":["admin"]}`.
An empty role list disables an app. Omitted apps retain deployment settings.
Rules can only narrow registered roles. Failure to retrieve valid rules prevents
new launches and token issuance. Open workspaces refresh navigation every 30
seconds. Existing assertions expire normally. Applications that establish their
own sessions must enforce their own session lifetime.

A rule with the reserved ID prefix `tab:` controls visibility of a built-in
navigation item for the listed roles (for example, `tab:reports`). Its position
is ignored. Built-in route and data authorization continue to use workspace
permissions. Team management and billing recovery remain available through
the account menu and access screen.
