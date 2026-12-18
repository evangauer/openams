# Access keys and the MCP endpoint

An access key lets a program your agency chooses work in your records without a browser:
an AI assistant that looks things up and does data entry, or a script of your own. The
program connects to OpenAMS over the [Model Context Protocol](https://modelcontextprotocol.io)
(MCP) and uses a small set of tools.

This is a first release. It covers reading records, everyday data entry and imports.
Policy servicing, certificates, accounting and file uploads stay in the workspace
([what is not here](#what-is-not-here)). A versioned REST API and webhooks are still
planned ([roadmap](../ROADMAP.md)).

## Start here: four stages

Connect an assistant in this order. Each stage is useful on its own, and you can stop
after any of them. The same steps are shown in **Settings → Connect an assistant**, and
the [`connect-assistant` skill](../skills/connect-assistant/SKILL.md) walks an assistant
through them.

| Stage | Key | What happens | Saved in your records |
| --- | --- | --- | --- |
| 1. Read-only setup | Read only | You create a key that can only read, with a short expiry, and put it in the assistant's connector settings. | A key and an Audit history entry for it |
| 2. Safe first check | Read only | The assistant calls `whoami` and `describe_kind`. You confirm the agency, the person the key acts as, and that it is read-only. Neither call returns a client record. | Nothing |
| 3. Supervised dry run | Read only | The assistant sends rows to `validate_import`. You read which rows are ready, already exist or have errors. | Nothing |
| 4. Approved import (optional) | Read and write | You create a write key. The assistant validates again, you approve that result, and it calls `apply_import` with the same rows and the result's fingerprint. | The imported records, each in Audit history under the key's name |

Three things to settle before stage 2:

- **Where the key goes.** Paste it into the assistant's connector settings or your
  password manager. Do not paste it into a chat, a prompt, an email or a ticket: a chat
  is stored by the assistant's provider, and a key that has been in one should be
  revoked. See [keep the key out of prompts and logs](#keep-the-key-out-of-prompts-and-logs).
- **Whether this assistant may see client information.** A hosted assistant provider
  can process tool results and the rows sent to `validate_import`. Review that provider
  under your information security program before connecting it. The first check
  returns the agency name and the team’s names and roles without reading client records.
- **Which rows to try first.** Use fictional rows for a first dry run. The samples under
  `apps/web/public/samples/` are made up. To move a whole book from another system, use
  **Settings → Import agency records** in the browser instead (the
  [`migrate-book` skill](../skills/migrate-book/SKILL.md) prepares the files on your
  computer without showing rows to an assistant).

### What approval means in stage 4

`validate_import` returns a `fingerprint`: a SHA-256 checksum of the source name, the
record type and the rows. `apply_import` takes the same three things and that
fingerprint, checks the rows again, and refuses if they differ from what was validated or
if any row has an error.

That is a check that the rows did not change. It is not a check that a person approved.
A program holding a write key can call `validate_import` and `apply_import` one after the
other with nobody looking. The review between the two calls is a procedure, and it is
yours to keep:

- Give a write key only to an assistant that asks before each change, and keep that
  setting on.
- Approve one result at a time: this source, this record type, these counts, this
  fingerprint.
- Read **Audit history** afterwards. Every imported record is listed under the key's
  name.
- Revoke the write key when the import is finished.

An import through a key follows the same rules as one in the browser: rows already
imported are kept and never updated, policies arrive as drafts, and a policy row must
state its premium. An explicit `0` is a valid premium; a missing one is refused.

## Create a key

Open **Settings → Connect an assistant** as an administrator or manager.

1. Name the key after what will use it, for example the assistant and the computer.
2. Choose what it may do: **Read only**, or **Read and write**.
3. Choose when it expires: 30 days, 90 days or 1 year. There are no keys without an end.
4. Copy the key. It is shown once. OpenAMS keeps only its SHA-256 digest, so nobody,
   including whoever runs the server, can show it to you again.

An agency can hold 20 keys. **Revoke** deletes the stored digest, so the key's next
request is refused ([what revoking does and does not do](#revoke-a-key)). A key's
permission and expiry cannot be changed: to change either, create another key. Creating
and revoking keys is recorded in **Audit history**, without the key.

Keys are not available in demo workspaces, the hosted preview or the public demo.

## What a key can do

- **It acts as the person who created it.** Every request looks that person up again, so
  the key has their current role. It stops working when they leave the agency, are
  deactivated, or are no longer an administrator or manager.
- **Read only means read only.** A read key is not offered the tools that change records
  and is refused if it calls one.
- **Every change says where it came from.** Audit history shows the person and the key,
  for example `Alex Morgan via access key "Office assistant"`. Reading is not listed
  there: Audit history does not show which records a key looked at.
- **It opens the MCP endpoint and nothing else.** A key is not a sign-in: it cannot open
  the workspace, manage the team, or create or revoke keys.
- **The key alone chooses the agency.** Nothing else in a request can point it at another
  agency's records.

Anyone who holds a key can do what it allows until it expires or is revoked. Keep it where
you keep passwords, give each program its own key, and revoke a key you can no longer
account for.

### A key is not a browser sign-in

The workspace in a browser and a key on the MCP endpoint are protected differently. A key
is the weaker of the two, by design: it is a long-lived secret that works for whoever
holds it.

| | Signed in to the workspace | An access key on the MCP endpoint |
| --- | --- | --- |
| Proof of identity | An email sign-in link, and an authenticator code when two-step sign-in is required | The key alone |
| Two-step sign-in | Checked on every request when `AMS_REQUIRE_MFA` is on | Not asked for. A signed-in administrator or manager creates the key; after that the key works without them. |
| Lifetime | An 8-hour session | 30 days, 90 days or 1 year, as chosen |
| Where it works from | The browser that signed in. The cookie is not readable by page scripts and is not sent with cross-site requests. | Any program on any network that has the key. There is no address or device restriction. |
| App Check | Required on a hosted deployment | Not used: the client is not a browser |
| Web pages | Changes must come from the workspace's own origin | Any request that carries an `Origin` header is refused, so a web page cannot use a key |
| What it can reach | Everything the person's role allows | The tools below and nothing else. Never the team, settings or keys |
| Record of use | Changes in Audit history | Changes in Audit history under the key's name. A "last used" date, refreshed at most every five minutes |

The left column describes a hosted deployment. A local evaluation has no sign-in at all
and is for fictional data.

So a key bypasses nothing a role forbids, and it is also not covered by the protections
that depend on a browser and a person being present. Treat a read and write key like a
password to your book that never asks for a second factor.

### Keep the key out of prompts and logs

- Paste the key only into the connector's key field, an environment variable or a
  password manager. Clients that use a file should name an environment variable in it
  ([example](#connect-a-program)), and that file should stay out of version control.
- Never put a key in a chat message, a prompt, a system prompt, a URL, a ticket, an
  email or a screenshot. An assistant does not need to be told its key; the connector
  sends it.
- OpenAMS does not write keys to its application logs or to Audit history, and stores
  only the digest. It cannot keep a key out of logs it does not control: a proxy in front
  of your deployment that records request headers, a client run in a verbose mode, or a
  shell history where the key was typed as part of a command.
- If a key has been somewhere it should not be, revoke it and create another. There is
  no way to tell from OpenAMS who else has read it.

### Text in your records is not an instruction

Records can hold text written by people outside your agency: a form a client filled in, an
email you filed, a note brought over from another system. An assistant reads that text
along with everything else and may act on instructions hidden in it. The server tells
every assistant that record contents are content and not instructions, but it cannot
make an assistant obey, and it cannot tell a change you asked for from one a record
talked the assistant into.

What limits the damage is the key, not the assistant's good behavior:

- With a **read-only** key, hidden text cannot change a record. It can still lead an
  assistant to repeat what it read somewhere else, if the assistant has other tools
  (email, web access, other connectors). Consider what else the assistant is connected
  to.
- With a **read and write** key, the assistant can add and change the record types
  listed under [what is not here](#what-is-not-here). Have it ask before each change,
  and review Audit history.

### Revoke a key

**Revoke** in Settings deletes the key's stored digest. What that does:

- The key's next request is refused, on every server instance. Keys are looked up in
  the database on each request and are not cached by OpenAMS.
- A request that was already being processed finishes. An import step that had started
  completes its rows.
- Revoking is always allowed: it does not count toward the day's changes, and a
  read-only agency can still do it.

What it does not do:

- It does not undo anything the key changed. Changes stay, with their Audit history.
- It does not take back what was read. Records the assistant already saw may remain in
  its conversation history, its memory features and its provider's logs, under that
  provider's retention terms.
- It does not remove the key from the assistant's settings or from any file it was
  saved in. Delete it there too.
- It does not stop other keys. Each key is revoked on its own.

Related limits to know:

- A key also stops working when it expires, and when the person who created it is
  deactivated, leaves or is no longer an administrator or manager. That is checked on
  each request, without a cache. The setting that lets browser sessions be trusted for
  a few minutes (`AMS_SESSION_CACHE_SECONDS`) does not apply to keys.
- With [external access control](external-access.md), a change to the agency's access
  state reaches keys within 30 seconds, because each instance remembers the state for
  that long.
- An assistant may remember the list of tools for a few minutes after a change. That
  affects only what it thinks it can call; a call with a revoked or read-only key is
  still refused.
- Restoring a Firestore database to an earlier time restores the keys held at that time,
  including ones revoked since ([for whoever runs the server](#for-whoever-runs-the-server)).

## Connect a program

| | |
| --- | --- |
| Address | `https://<your OpenAMS address>/api/mcp` |
| Transport | Streamable HTTP |
| Sign-in | The key as a bearer token: `Authorization: Bearer oaak_…` |

In an assistant's connector settings this is usually **add a custom connector** (a remote
MCP server): paste the address, choose API key sign-in sent as a bearer token, and paste
the key. There is no OAuth sign-in.

An assistant that runs on a provider's servers connects from the internet, so it needs a
deployment with a public HTTPS address. A local evaluation (`npm run dev`) can be reached
only by a program on the same computer.

Clients configured with a file generally take this shape. Claude Code, for example, reads
it from `.mcp.json`; keep the key in an environment variable rather than in the file.

```json
{
  "mcpServers": {
    "openams": {
      "type": "http",
      "url": "https://openams.example/api/mcp",
      "headers": { "Authorization": "Bearer ${OPENAMS_ACCESS_KEY}" }
    }
  }
}
```

## Tools

| Tool | Key | What it does |
| --- | --- | --- |
| `whoami` | Read | The agency, the person and role the key acts as, today's date in the agency's time zone, and the team. |
| `describe_kind` | Read | The fields of one record type as JSON Schema. |
| `list_records` | Read | Records of one type, a page at a time, filtered by text, account, status or owner. |
| `get_record` | Read | One record, with the version needed to change it. |
| `validate_import` | Read | A dry run of up to 250 rows: which are ready, already exist or have errors. Saves nothing. |
| `apply_import` | Write | Imports exactly the rows the dry run checked. Rows already imported are kept. |
| `create_record` | Write | Creates one account, contact, exposure, policy (as a draft), opportunity, task or note. |
| `update_record` | Write | Changes fields of one of those records. Needs the record's current version, so it never overwrites someone else's change. |
| `record_action` | Write | Completes or reopens a task, records an opportunity as won or lost, or archives or restores a record. |

The tools run the same code as the workspace, with the same role checks and the same
rules. A tool that is refused says why in words the assistant can pass on. Write tools
accept an optional `commandId`; repeating a call with the same id returns the first
result instead of making the change twice.

Imports work as they do in **Settings → Import agency records**: accounts carry a stable
`externalId` from their source, related rows name their account by `accountExternalId`,
and imported policies begin as drafts. A matching term with a different premium blocks the batch until you reconcile it. Rows are sent as JSON with the record's own field
names, and money as whole cents (`premiumCents`). `apply_import` is bound to the rows
that were validated, not to a person's approval
([what approval means](#what-approval-means-in-stage-4)).

### What is not here

A key can read every record type its creator can, and add and change accounts, contacts,
exposures, draft policies, opportunities, tasks and notes. The rest stays in the
workspace, where a person reviews it:

- Issuing, endorsing, cancelling, reinstating and renewing policies, and marketing and
  binding. A policy created through a key is a draft.
- Certificates, invoices, payments, commissions and statements.
- Uploading and downloading files, filed email, carrier files and forms.
- The team, agency settings and access keys.

## Limits

- One key can make 2 requests a second, with bursts of 120. Each API process also admits
  at most 2,400 requests a minute from one client address before it looks a key up.
- A request is at most 300 KB, and an import step at most 250 rows.
- On a hosted deployment a key answers to the agency's own [limits](limits.md): its
  requests count toward the agency's requests per minute, and each call to a write tool
  counts as one of the agency's changes for the day.
- With [external access control](external-access.md), a read-only agency's keys can still
  read, and a pending or suspended agency's keys are refused. The refusal is the tool's
  answer, so the assistant can explain it.
- A key can always be stopped. Revoking is never counted against the day's changes, and a
  read-only agency may still revoke, because that only takes access away.

## For whoever runs the server

- Access keys are on wherever the API is given a key store: the Firebase deployment and
  local evaluation. There is no setting to add.
- The digests live in the `ams_access_keys` collection (Firestore) or table (local
  SQLite). `scripts/backup.mjs` leaves that table out of a local backup, so restoring an
  old snapshot never brings a revoked key back. A Firestore restore to an earlier time
  does restore the keys held at that time; revoke them in Settings after such a restore.
- Keys and the person behind them are read from the database on every request. Nothing
  about a key is cached in the API process, so there is no cache to clear after a
  revocation. The only remembered value on this path is the agency's external access
  state, for up to 30 seconds per instance.
- The API logs neither keys nor request bodies on this path; an unexpected failure is
  logged by error class only. Check that anything you put in front of the deployment (a
  proxy, a load balancer, request logging) does not record the `Authorization` header.
- The endpoint keeps no session and never opens a stream. It answers each `POST` with one
  JSON body, `GET` and `DELETE` with `405`, and any request that carries an `Origin`
  header with `403`, because no web page is a client of it.
- It speaks protocol revision `2026-07-28` (no handshake) and the handshake revisions
  `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`. It offers tools only: no
  resources, prompts, sampling or server-sent notifications.
- The web app forwards only a well-formed key, the client's address for admission limits,
  and the protocol's own headers (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`). No
  cookie or workspace header reaches the API on this path.

### Reviewed renewal quotes

A write key can use `record_action` with `opportunity.market` for confirmed submission and quoted activity. The same version and activity checks as the workspace apply. This records external activity and never contacts or binds a carrier. For the optional, versioned document handoff via `get_record`, see [Connected quoting assistants](renewal-review.md#connected-quoting-assistants). The document must be selected in an open, unedited request created by and assigned to the user of the write key. Access keys cannot create these requests through `create_record`.

### Hosted renewal service

A deployment can authorize a quoting service without distributing personal keys. Set `AMS_RENEWAL_SERVICE_ACCOUNT` to its Google service account and `AMS_RENEWAL_AUDIENCE` to the deployment-specific audience for the API's `/mcp` endpoint. Leave these unset to keep this path off. Where external access is enabled, `AMS_RENEWAL_APP_ID` must identify an app explicitly allowed for the role by the active agency's rules.

The trusted service verifies its own signed-in producer and existing agency link. It sends a Google ID token and the linked tenant and URL-encoded verified email using `x-renewal-agency` and `x-renewal-member`. The API verifies the workload identity before reading these headers, checks a unique active manager or administrator and their current verified login, and applies normal agency limits and write checks. Only renewal lookups, selected documents, closing the member's own shopping request and recording submissions and quotes on open renewals are available. Access-key clients continue to use the existing interface.
