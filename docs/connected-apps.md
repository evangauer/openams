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
