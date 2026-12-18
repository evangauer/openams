---
name: connected-app
description: Build and validate an externally hosted page that opens inside an OpenAMS workspace as a connected app. Covers the AMS_APPS entry, the iframe postMessage handshake, server-side verification of the ES256 launch assertion, and the optional current-authorization check. Use when a developer is building, registering or debugging an OpenAMS connected app.
license: AGPL-3.0-only
---

# Build an OpenAMS connected app

A connected app is a page you host on your own origin. OpenAMS shows it in a frame at
`#app/<id>` and, when the page asks, gives it a short-lived signed assertion saying who
the person is and which agency they are working in. Your server verifies that assertion
and starts its own session.

[`docs/connected-apps.md`](../../docs/connected-apps.md) is the reference. Read it
before writing code. This skill is the build order and the checks.

Use fictional names and `.example` or `.test` hosts in code, fixtures and examples.
Below, `https://workspace.example` is the OpenAMS workspace and `https://tool.example`
is your app.

## What the workspace operator sets

Connected apps need a hosted sign-in deployment with:

- `AMS_APP_URL`: the canonical workspace URL.
- `AMS_APPS_SIGNING_KEY`: a dedicated PKCS#8 PEM P-256 key, kept in the deployment's
  secret store. Never put it in a file in the repository, and never give it to the app.
- `AMS_APPS`: a JSON array of up to eight entries. Unset disables the feature.

The API process needs the same `AMS_APP_URL`, `AMS_APPS`, `AMS_APPS_SOURCE` and
`AMS_APPS_SIGNING_KEY` as the web process, or every authorization check is denied.

Registering an app sends it the agency ID and name and the person's user ID, verified
email, name and role. Operators should register only apps they trust with that.

## 1. Host the app on its own origin

The app's origin must differ from the workspace origin. Serve it over HTTPS. Plain HTTP
on loopback is accepted for development only.

Your page must allow the workspace to frame it, and nothing else:

```http
Content-Security-Policy: frame-ancestors https://workspace.example
```

Do not send `X-Frame-Options: DENY` or `SAMEORIGIN` on the framed page.

## 2. Write and check the entry

```json
[
  {
    "id": "sample-app",
    "label": "Sample app",
    "url": "https://tool.example/work",
    "roles": ["admin", "manager", "member"],
    "authorization": true
  }
]
```

Optional fields (`icon`, `logo`, `position`, `agencies`, `openWhilePending`,
`entryLinks`, `preview`) are described in the reference. An unknown field refuses the
entry.

Check the list with the same rules OpenAMS applies at startup, before it is deployed:

```sh
npm run check:apps -- apps.json --app-url https://workspace.example
```

For a loopback app URL during development, add `--development`:

```sh
npm run check:apps -- apps.json --app-url https://workspace.example --development
```

It prints the list as OpenAMS will store it, or the reason it would be refused. Fix
every refusal, and include the command and its output in your pull request.

## 3. Ask for an assertion from the frame

Pin the workspace origin in the page. Never read it from the message, the URL or the
referrer.

```js
const WORKSPACE = "https://workspace.example";
const pending = new Map();

function requestToken() {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject });
    window.parent.postMessage({ openams: 1, type: "token.request", requestId }, WORKSPACE);
  });
}

window.addEventListener("message", (event) => {
  // Both checks, on every message.
  if (event.origin !== WORKSPACE || event.source !== window.parent) return;
  const data = event.data;
  if (!data || data.openams !== 1) return;

  if (data.type === "token.response") {
    const waiting = pending.get(data.requestId);
    if (!waiting) return;
    pending.delete(data.requestId);
    if (data.error) waiting.reject(new Error(data.error));
    else waiting.resolve({ token: data.token, expiresAt: data.expiresAt, handoff: data.handoff });
  }

  if (data.type === "context") {
    document.documentElement.dataset.theme = data.theme; // "light" or "dark"
    // data.appearance?.colors is optional; any color may be missing.
  }
});
```

Rules for the page:

- Always pass `WORKSPACE` as the target origin of `postMessage`. Never `"*"`.
- Ignore any message that fails the origin check or the `event.source === window.parent`
  check.
- Send the token straight to your server in a `POST` body. Do not put it in a URL, in
  `localStorage`, in logs or in analytics.
- The assertion lives 60 seconds and is issued at most 30 times a minute per person.
  Exchange it once for your own session; do not request one per API call.
- When the page is opened outside the workspace (no parent frame), show a message
  telling the person to open it from OpenAMS.

### Context

The workspace sends `{ openams: 1, type: "context", theme, appearance? }` when the
frame loads and whenever the theme or color scheme changes. `theme` is `"light"` or
`"dark"`. `appearance.colors` may carry `ink`, `muted`, `canvas`, `surface`, `line`,
`accent`, `onAccent`, `accentSoft`, `link`, `positive` and `danger` as CSS colors. Treat
each as optional and keep your own fallback.

### Asking the workspace to do something

```js
// Open an account the person can see
window.parent.postMessage(
  { openams: 1, type: "open", target: { kind: "account", id: accountId } }, WORKSPACE);

// Show a short plain-text notice, up to 200 characters
window.parent.postMessage({ openams: 1, type: "toast", text: "Saved." }, WORKSPACE);
```

A toast is a notice in the workspace, nothing more. Word it for what actually happened
in your app.

## 4. Verify the assertion on your server

The browser is not trusted. Verify on the server before creating a session.

| Check | Value |
| --- | --- |
| Algorithm | `ES256` only. Refuse anything else, including `none`. |
| Key | From `https://workspace.example/.well-known/jwks.json`, fetched from the pinned origin and cached. Pin the trusted key; treat a new key as a change to confirm with the operator. |
| `iss` | The workspace origin, exactly |
| `aud` | Your app's origin, exactly |
| `exp` | Not passed. Assertions expire after 60 seconds; allow only a few seconds of clock skew. |
| `app` | Your app's `id` |
| `jti` | Accepted once. Store it until `exp` and refuse a repeat. |

Example with the `jose` package (Node.js):

```js
import { createRemoteJWKSet, jwtVerify } from "jose";

const WORKSPACE = "https://workspace.example";
const APP_ORIGIN = "https://tool.example";
const APP_ID = "sample-app";
const keys = createRemoteJWKSet(new URL("/.well-known/jwks.json", WORKSPACE));

export async function verifyLaunch(token, replayCache) {
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ["ES256"],
    issuer: WORKSPACE,
    audience: APP_ORIGIN,
    clockTolerance: 5,
  });
  if (payload.app !== APP_ID) throw new Error("wrong app");
  if (typeof payload.jti !== "string") throw new Error("missing jti");
  // Atomic insert that fails if the jti exists; keep it until payload.exp.
  if (!(await replayCache.addOnce(payload.jti, payload.exp))) throw new Error("replayed");
  return payload;
}
```

The replay cache must be shared by every instance of your server (a database row with
a unique key, or a store with an atomic set-if-absent), not a per-process map.

Claims you can rely on after verification: `sub` (user ID), `agency`, `agency_name`,
`role`, `email` (the person's verified sign-in email), `name` when known, `app`,
`access`, and for some apps `core_access` and `authorization_grant`.

Then:

- **Key your data by `agency`.** Never accept an agency ID from the browser.
- **Honor `access` for writes.** `"active"` allows changes. `"read_only"` means your app
  shows data and refuses changes.
- **`core_access`** appears for apps registered with `openWhilePending`. Those apps get
  `access: "active"` and the agency's core state separately in `core_access`. If your
  feature depends on the agency's OpenAMS records, check it.
- **Decide your own permissions.** The assertion says who the person is. What they may
  do in your app is your server's decision, using `role` as an input.
- **Own your session lifetime.** A change in OpenAMS applies to the next assertion, not
  to a session you already issued. Keep sessions short, or use the check in step 5.

## 5. Optional: confirm access is still current

With `"authorization": true`, the assertion carries an `authorization_grant` bound to
the app, the person, the agency and their role, valid for five minutes. Before
sensitive work, ask the workspace whether access still stands:

```js
const response = await fetch(`${WORKSPACE}/api/apps/${APP_ID}/authorization`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ grant }),
});
if (!response.ok) throw new Error("access not confirmed");   // deny
const { access, coreAccess } = await response.json();        // "active" or "read_only"
```

- Call it from your server, to the pinned workspace origin. Do not cache the answer.
- **Deny the operation when the check fails or cannot be made.**
- When the grant expires, ask the frame for a fresh assertion.
- Keep the grant with the server-side session, out of URLs and logs. The launching
  browser can see it, and anyone holding it can check that person's app access for five
  minutes.

## 6. Optional: entry links and handoff

An app registered with `"entryLinks": true` can link people into the workspace so that,
after sign-in, the workspace opens the app once:

```text
https://workspace.example/?entry=sample-app#handoff=<opaque-token>
```

- Put `handoff` in the fragment, after `#`, so it stays out of HTTP requests and logs.
- The workspace passes it back as the optional `handoff` field of `token.response` and
  `context`, only to the named app and only in the chosen agency.
- The handoff is opaque to OpenAMS. Verify it on your server, bind it to the `agency` in
  the verified assertion, and accept it once.
- After redeeming it, tell the workspace so it stops offering it:

  ```js
  window.parent.postMessage({ openams: 1, type: "handoff.done" }, WORKSPACE);
  ```

Without a handoff, link the person by the verified `email` claim.

## Test before you ship

Write tests for the refusals, not only the success path. Your server must reject:

- a token signed by another key, or with another algorithm
- the wrong `iss`, `aud` or `app`
- an expired token
- the same `jti` twice
- a write when `access` is `read_only`
- an operation when the authorization check is denied or unreachable

And the page must ignore a message from any origin other than the workspace, and a
message whose source is not the parent window.

To try it end to end, run OpenAMS against the Firebase emulators
(`npm run emulators` and `npm run dev:firebase`, see
[`docs/firebase.md`](../../docs/firebase.md#local-development-against-the-emulators))
with `AMS_APP_URL`, `AMS_APPS` and a development signing key set in that shell. Local
evaluation with `npm run dev` does not use hosted sign-in.

## Checklist

- [ ] App served from its own HTTPS origin, framed only by the workspace
- [ ] `npm run check:apps` passes for the entry, output recorded
- [ ] Workspace origin pinned in the page and on the server
- [ ] Every message checked for origin and `event.source === window.parent`
- [ ] ES256 signature, `iss`, `aud`, `exp` and `app` verified on the server
- [ ] `jti` consumed once in a shared store
- [ ] Data keyed by the verified `agency`; `access` honored for writes
- [ ] Tokens, grants and handoffs kept out of URLs, logs and browser storage
- [ ] Authorization check denies on failure (if used)
- [ ] No signing key, secret, real hostname or real person's details in the repository
