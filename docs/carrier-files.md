# Carrier file inbox

Use **Tools → Documents → Carrier files** as an administrator or manager.
If Documents is pinned, open it directly. Upload a completed export by hand
or pair a folder on the computer that receives files. The inbox is separate
from account documents. It keeps the first filename, original bytes, receipt
time and source, and records who marked a file reviewed and when.

This is a pilot for files your agency is authorized to handle. The connector
does not log in to a download network, poll a mailbox, acknowledge a transaction
to its sender, or require a carrier password. No download software is bundled.
Confirm that your software and agreements allow the export and its use here.
Compatibility with any particular download product is unverified.

**Review is manual.** The inbox does not parse AL3, match clients, file
documents against accounts, or change coverage, policy or financial records.
A receipt only confirms storage. No file is executed or previewed. Treat each
original as untrusted and scan it before opening. There is no automatic expiry
or delete action for received files. Check retention requirements before use.

## Try it with fictional data

1. Use a test workspace. Public demos, hosted previews and fictional demo
   workspaces have the connector disabled. With local evaluation (`npm run dev`),
   select the local admin role in the ordinary workspace. A local pairing works
   only on the same machine. Remote use requires HTTPS.
2. Open **Folder connector → Create and download 90-day key**. Keep
   `openams-connector.json` private, outside your repository, synced folders
   and export folder. Verify the server address before use. Store the file
   where only the connector user can read it. The key is shown only in this
   download. Revoke and reissue it if lost or exposed.
3. On Windows, use Node.js 24.22.1 or a newer 24.x release. Copy
   [carrier-connector.mjs](../scripts/carrier-connector.mjs) from the same
   version of OpenAMS to a private directory with the configuration file.
   No package install, administrator access or service registration is required.
   From that directory in PowerShell, run the following once to create a
   fresh folder and send a fictional transport test. The sample is plain text,
   without any policy data.

   ```powershell
   $exports = Join-Path $PWD ("sample-" + [guid]::NewGuid().ToString())
   New-Item -ItemType Directory -Path $exports | Out-Null
   Set-Content -LiteralPath (Join-Path $exports "fictional.dat") -Value "Fictional transfer test"
   node .\carrier-connector.mjs --config .\openams-connector.json --folder $exports --once
   node .\carrier-connector.mjs --config .\openams-connector.json --folder $exports --once
   ```

4. Expect one confirmation and then one known file with zero pending.
   Refresh the inbox. Download **Original** to compare bytes with the source.
   The download filename uses the first 16 SHA-256 characters and the file
   extension. **Mark reviewed** records review only. Revoke the key at the
   end of the test. The source file is never moved, renamed or deleted.

## Folder operation

Omit `--once` to keep scanning until stopped with Ctrl+C. Use one process
per folder. All existing eligible files are included on first run. Choose a
dedicated, access-controlled folder of completed copies. Avoid shared writable
locations, general Downloads folders and active application data directories.
Keep originals until you reconcile the inbox. Use unique filenames and atomic
renames into the folder where possible. A five-second stability check reduces
partial reads but cannot distinguish a paused writer from a completed file.

- The scan is nonrecursive. It accepts regular files of 1 byte through 20 MiB
  ending in .al3, .dat, .xml, .pdf or three digits such as .001. Extension
  checks do not establish format or safety. Dot-prefixed names, symlinks,
  subdirectories and other extensions are skipped. Avoid hard links and
  filenames longer than 200 characters.
- Each pass checks for stable files, then sends pending copies. The normal
  pause between passes is 25 seconds, increasing to 60 seconds on errors.
  `confirmed` counts matching SHA-256 and byte-count receipts. `known` includes
  files already queued. `deferred` includes changing files, empty files and
  files that would exceed the roughly 256 MiB pending budget. Check `pending`,
  `errors` and `status` as well. A one-shot pass exits nonzero for incomplete work.
- A retry may send the same bytes again. Identical bytes share a single inbox
  entry within an agency even across renamed files, repeated manual uploads or
  a new pairing. Changed bytes under an old name create a separate entry.
- State lives under `~/.openams/connector` in SQLite, scoped to the server,
  key and folder. Pending names and bytes are encrypted with AES-256-GCM using
  a key derived from the pairing secret. Receipt hashes and times remain on
  disk. Protect the profile and configuration, including backups. Reuse the
  same folder and key after an outage. A new key cannot read the old queue.
- A 401 or 403 stops polling. Check expiry, revocation and the issuing
  member's active manager or admin role. Check access and storage limits for
  402 or 413, and wait after 429. A rejected file stays pending. Resolve errors
  before rotating the key, or recover missing files from saved originals.
  After rotation the connector scans the originals again.
- One upload-only key is permitted per agency. The server stores its hash,
  issuer and expiry. Only the machine upload route accepts it. Local backups
  preserve and verify originals and omit grants. Pair again after restoring.
  For hosted recovery, include tenant metadata and document objects, exclude
  or invalidate restored grants, and reconcile exports since the snapshot.
