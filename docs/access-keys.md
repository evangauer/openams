# Access keys and the MCP endpoint

An access key lets a program your agency chooses work in your records without a browser:
an AI assistant that looks things up and does data entry, or a script of your own. The
program connects to OpenAMS over the [Model Context Protocol](https://modelcontextprotocol.io)
(MCP) and uses a small set of tools.

This is a first release. It covers reading records, everyday data entry and imports.
Policy servicing, certificates, accounting and file uploads stay in the workspace
([what is not here](#what-is-not-here)). A versioned REST API and webhooks are still
planned ([roadmap](../ROADMAP.md)).

## Create a key

Open **Settings → Connect an assistant** as an administrator or manager.

1. Name the key after what will use it, for example the assistant and the computer.
2. Choose what it may do: **Read only**, or **Read and write**.
3. Choose when it expires: 30 days, 90 days or 1 year. There are no keys without an end.
4. Copy the key. It is shown once. OpenAMS keeps only its SHA-256 digest, so nobody,
   including whoever runs the server, can show it to you again.

An agency can hold 20 keys. **Revoke** ends a key at once. Creating and revoking keys is
recorded in **Audit history**, without the key.

Keys are not available in demo workspaces, the hosted preview or the public demo.

## What a key can do

- **It acts as the person who created it.** Every request looks that person up again, so
  the key has their current role. It stops working when they leave the agency, are
  deactivated, or are no longer an administrator or manager.
- **Read only means read only.** A read key is not offered the tools that change records
  and is refused if it calls one.
- **Every change says where it came from.** Audit history shows the person and the key,
  for example `Alex Morgan via access key "Office assistant"`.
- **It opens the MCP endpoint and nothing else.** A key is not a sign-in: it cannot open
  the workspace, manage the team, or create or revoke keys.
- **The key alone chooses the agency.** Nothing else in a request can point it at another
  agency's records.

Anyone who holds a key can do what it allows until it expires or is revoked. Keep it where
you keep passwords, give each program its own key, and revoke a key you can no longer
account for.

### Before you give an assistant write access

Records can hold text written by people outside your agency: a form a client filled in, an
email you filed. An assistant reads that text along with everything else and may act on
instructions hidden in it. Start with a read-only key. Use a read and write key where you
want the assistant to enter data, and review what it changed in Audit history.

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
and imported policies begin as drafts.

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
- The endpoint keeps no session and never opens a stream. It answers each `POST` with one
  JSON body, `GET` and `DELETE` with `405`, and any request that carries an `Origin`
  header with `403`, because no web page is a client of it.
- It speaks protocol revision `2026-07-28` (no handshake) and the handshake revisions
  `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`. It offers tools only: no
  resources, prompts, sampling or server-sent notifications.
- The web app forwards only a well-formed key, the client's address for admission limits,
  and the protocol's own headers (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`). No
  cookie or workspace header reaches the API on this path.
