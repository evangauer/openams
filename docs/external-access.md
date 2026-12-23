# External access control

Some deployments let an outside system decide whether each agency may use OpenAMS: a
billing system, a compliance review, an onboarding process. With
`AMS_ACCESS_CONTROL=external`, OpenAMS stores an access state per agency, enforces it on
every request, and gives agency administrators a signed link to the outside system's
page. OpenAMS doesn't know what the outside system does. It is **off by default**; a
deployment without it gives every agency full access.

## States

| State | What the agency's people can do |
| --- | --- |
| `pending` | New agencies start here. Sign in, manage the team, and (administrators) follow the link. Records are unavailable. |
| `active` | Everything. |
| `read_only` | View and export everything. Administrators and managers can revoke a client portal grant. Other changes are refused (HTTP 402, `access_read_only`). |
| `suspended` | Sign in, manage the team, and (administrators) follow the link. Records are unavailable. |

The outside system may also set a short plain-text `message` (up to 300 characters) that
the workspace shows, for example a reminder. Each change is recorded in the agency's own
audit trail (`access.changed`). A change applies at once on the instance that received it
and within 30 seconds everywhere else.

Team management (`/identity/*`: invitations, roles, deactivating members, resetting
authenticators) stays available in every state, by design. Removing someone's access must
always work, an agency that isn't `active` sends no invitation email, and anyone who joins inherits the agency's state,
so it can't be used to reach records. Uploads are checked against the state before the
file is read (`POST /ams/upload-check`), so a restricted agency can't make the server
buffer an upload it would refuse.

What OpenAMS does by itself follows the state too. It opens renewals, delivers reminders,
continues carrier downloads and reads files for search only while the agency is `active`.
Otherwise that work waits, and goes on from there once the agency is `active` again.

[Access keys](access-keys.md) follow the agency's state: a `read_only` agency's keys can
read and cannot change anything, and a `pending` or `suspended` agency's keys are refused.
A `read_only` agency may still revoke a key, because that only takes access away.

Endpoints only an outside system calls (this one, the status API, the reminder run)
answer 404 to any caller that isn't the configured service account, the same as when the
feature is off, so their presence isn't disclosed.

## Setting the state

`PUT /api/internal/access/v1/agencies/{agencyId}` with `{"state": "active", "message": null}`,
and `GET` on the same path to read it. Only Google-signed ID tokens for
`AMS_ACCESS_SERVICE_ACCOUNT`, with `https://<your app origin>/api/internal/access` as the
audience, are accepted; anything else gets 404, the same as with access control off.
The endpoint never returns records or member details.

Use `PUT /api/internal/access/v1/agencies/{id}/invitation-lifetime` with
`{ "hours": 168 }` to set the lifetime in whole hours (1 to 720), or send
`{ "hours": null }` to restore the deployment default. The endpoint uses the
same authorization and records each change in the agency audit trail. The access
GET includes `invitationTtlHours`. Shortening the lifetime can close existing
invitations sooner. Lengthening it never extends invitations already sent.

## Connected-app rules

If the deployment registers [connected apps](connected-apps.md), use
`PUT /api/internal/access/v1/agencies/{id}/apps` to set this agency's rules:

```json
{ "apps": [{ "id": "sample-app", "position": 2, "roles": ["admin", "manager"] }] }
```

Each rule names a registered app and can narrow its roles. A `position` only suggests
where the app starts in a sidebar nobody has arranged; each person's own layout wins.
An empty `roles` list turns it off for the agency. Up to eight rules, one per app, each
naming a registered app (others are refused with `unknown_app`). Send
`{ "apps": null }` to return to the deployment's settings. Setting the state leaves the
rules unchanged.

The access GET includes `apps` and `appsRevision`. To avoid overwriting a newer change,
send the revision you read as `expectedRevision`; a mismatch is refused with HTTP 409
(`apps_conflict`) and the current revision. The agency's people see the rules in
`/identity/me`, and each change is recorded in the agency's audit trail (`apps.changed`).
If stored rules can't be read, both report `appsUnavailable: true` and the agency's
connected apps are off until the rules are set again. The same authorization applies.

With `AMS_APPS_SOURCE=external`, the same caller can also replace the deployment's whole
app list at `/api/internal/access/v1/apps`
([setting the app list at run time](connected-apps.md#setting-the-app-list-at-run-time)).

## The link

An agency administrator who chooses **Continue**, **Restore access** or **Manage account**
is sent to `AMS_ACCESS_URL?token=<token>`. A direct first signup continues there once. An
administrator entering through a connected app can use that app first. Choosing
**Activate OpenAMS** from a preview appends the optional query parameter `review=1`
so the outside system can explain its next step. This unsigned hint affects presentation
only. Always verify the signed link before showing any account information. The token is a JWT signed with HS256 using
`AMS_ACCESS_LINK_SECRET`, valid for 10 minutes:

| Claim | Value |
| --- | --- |
| `iss` | This deployment's origin (`AMS_APP_URL`) |
| `aud` | The origin of `AMS_ACCESS_URL` |
| `sub` | The agency id (use it in the `PUT` above) |
| `name` | The agency's name |
| `uid`, `email` | The administrator who followed the link |
| `iat`, `exp`, `jti` | Issued at, expiry, unique id |

The outside system must verify the signature, `aud`, `iss` and `exp`, and should reject a
`jti` it has already seen.

## Settings

| Variable | Meaning |
| --- | --- |
| `AMS_ACCESS_CONTROL` | `external` to turn this on. Anything else (or unset): off. |
| `AMS_ACCESS_SERVICE_ACCOUNT` | The one service account allowed to read and set states. |
| `AMS_ACCESS_URL` | The outside system's https page for administrators. |
| `AMS_ACCESS_LINK_SECRET` | At least 32 random characters, shared with the outside system. Keep it in a secret manager. |

The server refuses to start if access control is on and any of these is missing. On
Firebase App Hosting, add them to `apphosting.yaml` (or an environment-specific
`apphosting.<environment>.yaml`), the secret ones as `secret:` references.

**Turning it on for an existing deployment** makes every agency `pending` until the outside
system sets a state, so set states for existing agencies first.
