# Certificates: request, prepare, review, issue, deliver and reissue

This workflow records agency work. It does not bind coverage, contact a carrier,
assert additional-insured status, or send email. An agency must have authority to
use its template and issue each certificate. No licensed forms are distributed.

## 1. Authorize an edition

Certificates → Certificate templates lets an administrator or manager upload a
**blank, authorized fillable PDF**, name the form and edition, and record its
license/authorization reference. Each upload is immutable, private to the agency,
and fingerprinted. Revoking an edition blocks future preparation and issuance of
its drafts; issued documents and their history remain available. Upload a new
edition rather than changing an existing template.

Supported forms: standard AcroForms with 1–150 text/checkbox fields, at most ten
pages and 5 MB. Encrypted PDFs, XFA, signature fields, dropdowns, rich text,
combed text and active actions/scripts are unsupported. The renderer runs in a
worker with a ten-second timeout, a 128 MB V8 heap limit and two concurrent jobs
per API process. These are resource limits, not a malware-scanning guarantee.
Every field is cleared or populated explicitly; stored templates are preserved.
Output retains canonical field values and regenerated appearances, with fields
marked read-only. Overlong or unencodable text is rejected, not silently dropped.
The output is not a digitally signed PDF.

**Map fields** says what fills each field: the insured, the holder, the insurers, a policy
number, date or limit by line, or one of the [vehicles, properties and
interests](policy-contents.md#fill-certificates-and-applications) on the policy. An
administrator or manager does this once for each edition and can change it with **Change
what fills it**. A change applies to certificates prepared afterwards. Checkboxes and
signatures stay with a person.

No field mapping is guessed for arbitrary editions. Until an edition is mapped, the editor
uses its field names. Known legacy names and simple names (`insured`, `agency`,
`holder`, `holder_email`, `description`, `date`, `policies`) may receive draft
suggestions, and limits are typed. Users review every field, coverage statement and
signature themselves.

## 2. Request and reuse holders

Save reusable names, addresses, emails and notes under Certificate holders. Create
a certificate request, choose its account and policy terms, and select a saved
holder or enter one-off details. **Request certificate** beside a lienholder, mortgagee or
other interest on a policy starts the request with their details, the vehicle or property
and the loan number. Link an existing certificate service request, or
use **Start certificate request** directly from that service record. The request copies holder details. Editing a
saved holder does not rewrite existing requests or issued evidence. Edit a draft
to change its recipient; changes invalidate its prepared PDF.

## 3. Prepare, review and record issuance

Open a request → Prepare certificate. Select an authorized edition. Mapped fields are
filled from the selected policies as they are now; check them against the issued policy and
complete the rest. Two policies of the same line leave that line's fields blank, and the
screen says when a policy lists more vehicles or interests than the form has places for.
Then prepare a PDF. The API verifies the selected account and policy
versions before rendering and again in the preparation transaction. It saves
write-once document bytes and links their metadata to the draft.

Download and review the actual PDF, then explicitly acknowledge authority and
record issuance. The server rechecks the template's approval, source versions and
active policy terms. If anything changed, refresh and prepare again. Issuance pins
the policy snapshots. Issued certificates cannot be edited; void/reissue preserves
the originals. An externally prepared, reviewed PDF can still be uploaded to the
account and used by the existing Record issued certificate action.

A failed preparation can leave an unreferenced document or private storage object.
It never issues a certificate. Retry with the same request ID to recover a committed
operation; inspect orphan objects under the normal storage-retention procedure.

## 4. Deliver through the agency's channel

**Email certificate** opens a [message from your own mailbox](outgoing-email.md) to the
holder with the exact issued PDF attached. Nothing leaves until you review it and press
**Send**. The recipient, channel, time and reference below are then filled in for you to
confirm.

Without a connected mailbox, **Download email draft with PDF** (for a certificate with a
holder email) creates an `.eml` with the same attachment and `X-Unsent: 1`. Import it into
a compatible email client (client support varies), review the recipient and send
it there, or attach the downloaded PDF to a new message. OpenAMS does not send that draft.

Only after delivery actually occurs, use **Record delivery** with the
recipient, channel, timestamp and supporting reference. This is a staff attestation,
not provider-verified delivery. The server records the actor, timestamp, document
ID and fingerprint. Downloading a PDF or `.eml` never records delivery. Delivery
history is append-only; voided certificates cannot get new deliveries or drafts.
For a linked open service request, explicitly choosing **Also complete** closes it
and attaches the issued PDF in the same transaction as the delivery record. A
concurrent service edit rejects the entire action until it is reviewed again.

## 5. Renewal and reissue

**Create renewal / reissue request** starts a linked request with copied holder
and requirements, and requires explicit policy selection and a reason. It does
not reuse the old PDF, preparation, signature, delivery history or issuance state.
Review the new terms, prepare again, issue and deliver again. The old certificate
remains unchanged; reissue does not automatically void it or notify its holder.
This is a staff-initiated workflow, not a bulk renewal or automatic delivery job.

## 6. Copies a client issues in the portal

With the [client portal](client-portal.md), an administrator or manager may allow a
client to reissue one specific issued certificate to new holders (Client portal →
Self-service). This is a standing authorization for that certificate, not a general
right to issue.

A copy refills the same authorized edition with the reviewed preparation's fields. Only
the one field that holds the holder's name and address is replaced, and a field named
`date`, `Date Top` or `certificate date` takes the day of issue. No other field, policy
date, coverage statement or signature changes. The client enters a name and a mailing
address, each a single line of text; a holder the form cannot print is refused before
anything is recorded. The copy is created with the existing
commands (`certificate.reissue`, a holder update, preparation, `certificate.issue` and
a `portal` delivery), each attributed to the portal contact, so the original stays
unchanged and the copy has its own record, document, policy snapshots and history.

A certificate can be offered only if a copy cannot say something staff did not review:

- The holder's name and address sit together in exactly one field and nothing else is
  in it. A form that splits the holder across fields, or a certificate whose holder is
  also the insured, is not refilled.
- No other field mentions the original holder's name or street.
- No other field speaks about the certificate holder's status (additional insured,
  waiver of subrogation, loss payee, mortgagee, lender), and no such box is checked. A
  copy would extend that status to whoever the client names; those certificates go
  through a request.

The server also refuses a copy, and the client is offered an ordinary request, when the
certificate was not prepared from a template, the edition was revoked, the account or
any listed policy has a different version than the one reviewed, a policy is not
active, or the certificate's owner is no longer an active teammate. Staff then issue a
fresh certificate and decide again whether to offer it. Voiding a copy or unsharing its
PDF holds: repeating the client's request does not hand it back.

## API, storage and deployment

- `POST /ams/certificate-templates`: raw PDF plus authorization metadata (manager/admin).
- `GET /ams/certificate-templates/:id/content`: original approved edition.
- `POST /ams/certificates/:id/prepare`: template, fields, request/source versions and UUID.
- `GET /ams/certificates/:id/email-draft`: attachment-bearing draft; no sending.
- Commands: `template.map`, `template.revoke`, `certificate.issue`, `certificate.void`,
  `certificate.deliver`, `certificate.reissue`. Public commands cannot forge
  template metadata or generated preparations.
- Record kinds: `certificatetemplates`, `certificateholders`; certificates gain
  optional holder/lineage/preparation fields and append-only delivery history.
- Template objects live under `ams-documents/{tenant}/templates/`; generated PDFs
  use the existing private document storage adapter. No new cloud service, secret,
  public storage rule, index or environment variable is required.
- Existing records use schema defaults. Back up the database and all document
  objects before upgrading. Older application versions do not understand the new
  record kinds: roll back code and a matching pre-upgrade backup together.
- Record exports include template metadata and certificate history, not PDF bytes;
  download originals and issued documents separately or use full storage backups.

## Verification

`npm test` includes a fictional two-page form and exercises canonical PDF values,
appearances, unsafe input rejection, role/tenant boundaries, idempotent retries,
holder snapshots, preparation/issuance, exact email attachments, delivery and
reissue. The same suite runs against Firestore/Cloud Storage with
`npm run test:firebase --workspace @openams/api`.

To generate the original fictional test PDFs outside Git for visual inspection:

```sh
mkdir -p /tmp/openams-certificate-evidence
OPENAMS_CERT_EVIDENCE_DIR=/tmp/openams-certificate-evidence node --test apps/api/tests/certificates.test.mjs
```

Run from the repository root after building contracts and the API. These PDFs are
labelled as test data and are not certificates of coverage. Acceptance-test each
agency's actual authorized edition before use; automated tests cannot establish
its licensing, wording, layout suitability or the issuer's authority.
