# Certificates: make, issue, deliver and reissue

Staff make a certificate of insurance from the policies on record, read the finished PDF
and issue it. OpenAMS does not bind coverage, contact a carrier or decide that anyone is
an additional insured, and issuing a certificate sends it to nobody. An agency must have
authority to use its form and to issue each certificate.

## 1. Choose a form

**Certificates → Certificate templates** holds the blank forms an agency makes its
certificates on. An administrator or manager adds them:

- **Your own form.** Upload the blank, fillable PDF the agency is licensed to use, such as
  its ACORD 25, with its name, its edition and the license or permission behind it.
  OpenAMS includes no ACORD forms or wording.
- **The OpenAMS form.** A plain one-page certificate for up to six policies that OpenAMS
  draws itself, ready to use. It is not an ACORD form. Some states and some certificate
  holders accept only approved or ACORD forms; New York, for example, publishes
  [the certificate forms it has approved](https://www.dfs.ny.gov/apps_and_licensing/insurance_companies/certificates_approved).
  Check before relying on it.

A form is private to the agency, fingerprinted, and never changes once added. A new
edition is added as a form of its own. **Stop using** blocks new certificates and
unfinished drafts on a form; certificates already issued keep their PDF and history.

An uploaded PDF needs 1–300 text boxes and checkboxes (AcroForm), at most ten pages, and
must be under 5 MB. When it also carries scripts, links, attachments, buttons, signature
boxes, rich text, combed boxes or a second copy of its form for Adobe software (XFA),
OpenAMS keeps a copy without them, and the form's history says so. What the form prints
stays, including text typed or stamped onto the page. It refuses, with the reason:

- a PDF locked against changes, or one that needs a password;
- a PDF that only Adobe software can fill (XFA with no standard fields);
- a form with dropdowns, option buttons, password boxes or file pickers.

Forms are untrusted files. Each is read and filled in a process of its own, two at a time,
with a ten-second limit and a 128 MB heap. A form that needs more is refused, and nothing
else stops. These are resource limits, not a malware scan.

## 2. Match its fields once

The OpenAMS form comes matched. For an uploaded form, **Match its fields** suggests what
fills each box from the names in the PDF: the insured, the agency, the holder, one part of
an address or its whole last line, an insurer and its NAIC number, a policy's number, dates
and limits by line, or
[vehicles, properties and equipment](policy-contents.md#fill-certificates-and-applications)
listed on it.

**Those names can be wrong.** Open the numbered copy, which prints each field's number in
its place, and check every field against the list before you save. A person always ticks
checkboxes and signs. **What fills it** changes the matching later; the change applies to
certificates made afterwards.

The agency's name, mailing address, phone and email come from **Settings → Agency details
and calendar**, and an insurer's NAIC number from the policy.

## 3. Make and issue one

Choose **New certificate**, or start from where the request came in:

- **Request certificate** beside a lienholder, mortgagee or other interest on a policy
  starts with their details, the vehicle or property and the loan number.
- **Make the certificate** on a certificate service request, and on a request from the
  [client portal](client-portal.md), starts with the client and what they asked for. A
  client's note is shown beside the form and is never printed unless someone types it in.

1. Choose the client, which of their policies in force it should show, and the holder: one
   from before or a new name and address. Tick a policy's additional insured or waiver box
   only when the policy or an endorsement already provides it.
2. **Change any field on the form** shows the other boxes, with what the records say in
   them. A box stays empty when they don't settle on one value, such as two policies of the
   same line. The holder and the description are entered in one place, and the form follows.
3. **See the certificate** fills the real PDF. Nothing is saved yet. Go back as often as
   needed.
4. Read it, with any notes above it: a policy that is set to cancel, since a certificate
   prints the whole term; chosen policies or listed vehicles the form doesn't show; and, on
   a form nobody has matched, a holder or description that isn't on it.
5. Confirm it says what the policies provide and that you have authority to issue it, then
   **Issue certificate**. What is issued is exactly the PDF you read. Or **Save as draft**
   and finish it later.

A draft keeps your ticks and what you typed. The date and everything the records fill are
read again when you open it, and what you typed over a client's or a policy's details goes
once those have changed.

**Same policies, another holder** starts the next one right away. It keeps who signs and
what you typed about the policies, the insured or the agency. The holder, the description,
the ticks and anything else said for the first holder start empty.

Text prints at 8 points and shrinks to 6 when it has to. In a box with several lines, a
number too long for one line continues on the next, and a long list of limits runs on
instead of taking a line for each. Text that still doesn't fit, or that the PDF's font
can't print, is refused by the name of its field and never cut short. The issued PDF is a
plain page with no form left in it, so it says the same on every phone and computer. It is
not digitally signed.

The server checks everything that could stop an issue before it saves anything: the form,
the client, each policy's version, and that every policy is active today. If a record
changed while you were working, it asks you to load the latest details and check again.
Issuing keeps a copy of the policies as they were. If the connection drops, trying again
continues the same certificate and never makes a second one.

**Certificate holders** keeps names and addresses to use again. A certificate being made for
one uses the details on file at the time. Changing them does not rewrite certificates
already made.

A certificate made in another system can be kept here too: choose **Made somewhere else?
Record it here**, attach its reviewed PDF and record it as issued.

## 4. Deliver it

An issued certificate has not gone to anyone. Each way of delivering it is a separate
choice:

- **Email it** opens a [message from your own mailbox](outgoing-email.md) to the holder
  with the issued PDF attached. Nothing leaves until you review it and press **Send**.
- **Share** puts it in the client's [portal](client-portal.md), under Certificates and
  Documents.
- **Allow** lets the client make copies of it for other holders. See
  [Copies a client issues](#6-copies-a-client-issues-in-the-portal).
- **Answer their request** goes back to the portal conversation it was made for.

Without a connected mailbox, **Download email draft with PDF** on the certificate (when the
holder has an email) creates an `.eml` with the same attachment and `X-Unsent: 1`. Import
it into an email program that supports such files, or attach the downloaded PDF to a
message. OpenAMS does not send that draft.

**Record delivery** after it actually happens, with the recipient, channel, time and
reference. This is a staff statement, not proof from a provider. The server records who
said so, when, and the fingerprint of the PDF. Downloading a PDF or an `.eml` never records
a delivery. Delivery history only grows, and a voided certificate gets no new deliveries.
For a linked open service request, **Also complete** closes it and attaches the issued PDF
in the same step.

## 5. Renew or reissue

- **New certificate for another holder** starts from the same policies, as they are today.
- **Create renewal / reissue request** links a new certificate to the old one, with its
  holder and a reason, and asks which policies the new one shows. The old PDF, signature,
  delivery history and ticks are not carried over.

An issued certificate is never edited. Reissuing does not void the old one or tell its
holder. Both are for a person to do.

## 6. Copies a client issues in the portal

With the [client portal](client-portal.md), an administrator or manager may let a client
make copies of one specific issued certificate for new holders, right after issuing it or
under Client portal → **Policies & self-service**. This is a standing choice for that
certificate, not a general right to issue.

A copy refills the same form with the fields staff reviewed. Only two things change:

- **The holder.** The boxes matched to the holder's name and address, whether that is one
  box or one for each part. On a form nobody has matched, a single box that holds the name
  and address and nothing else.
- **The date**, in the box matched to it. On a form nobody has matched, in a field named
  `date`, `Date Top` or `certificate date`.

The client enters a name and a mailing address, each a single line of text. A holder the
form can't print, or a suite it has no box for, is refused before anything is recorded.
Allow as many certificates as you like: those that would print the same copy are one
choice for the client, and two that show the same coverage in different words say who each
was first made for.
Every copy is a certificate of its own, with its own PDF, policy snapshots and history,
recorded as the portal contact's work; the original stays as it was.

A certificate can be offered only if a copy can't say something staff did not review. It
is refused when:

- the holder's name and whole address aren't in boxes of their own;
- another box mentions the original holder's name, street or email;
- anything gives the certificate holder a status of their own: wording about additional
  insureds, waivers of subrogation, loss payees, mortgagees or lenders, or a box for one
  of these that is ticked or answered, even with a single letter such as "Y". A copy would
  extend that status to whoever the client names.

Copies also stop, and the client is offered an ordinary request instead, when the form is
no longer used, the account or a policy on the certificate changed after it was reviewed,
a policy is not active or is set to cancel, or the certificate's owner is no longer an
active teammate. Staff then issue a fresh certificate and decide again. The client isn't
told about a cancellation nobody has shown them. Hiding a policy from the client pauses
copies until it is shown again. Voiding a copy or unsharing its PDF holds: repeating the
client's request does not hand it back.

## API, storage and deployment

- `POST /ams/certificate-templates`: raw PDF plus its name, edition and authorization
  (administrator or manager).
- `POST /ams/certificate-templates/standard`: adds the form OpenAMS draws.
- `GET /ams/certificate-templates/:id/content`: the blank form.
  `GET /ams/certificate-templates/:id/numbered`: the same form with its fields numbered.
- `POST /ams/certificate-templates/:id/preview`: the filled PDF. Nothing is saved.
- `POST /ams/certificates/make`: the request, its PDF and, with `reviewed: true`, its
  issuance. It takes one command UUID and the versions of the account and policies that
  were read. The boxes matched to the holder must name the holder in the request. `typed`
  lists the fields a person filled in, so a reopened draft can tell them from what the
  records said.
- `POST /ams/certificates/:id/prepare`: a PDF for an existing draft.
- `GET /ams/certificates/:id/email-draft`: a draft message with the PDF attached. It sends
  nothing.
- Commands: `template.map`, `template.revoke`, `certificate.issue`, `certificate.void`,
  `certificate.deliver`, `certificate.reissue`. Public commands cannot forge a form's
  details or a generated PDF's.
- Record kinds: `certificatetemplates` and `certificateholders`, beside `certificates`.
- Forms live under `ams-documents/{tenant}/templates/`. Generated PDFs use the existing
  private document storage. No new cloud service, secret, public storage rule, index or
  environment variable is required.
- An interrupted save can leave a PDF in storage that no record points to. It never issues
  a certificate. Inspect such files under the normal storage-retention procedure.
- Back up the database and all document objects before upgrading. Older versions do not
  understand the newer records: roll back code and a matching backup together.
- Record exports include form details and certificate history, not PDF bytes. Download
  those separately or use full storage backups.

## Verification

`npm test` makes fictional forms, uploads, matches and fills them, and checks the printed
values, the cleaned copies, every refusal above, roles and agency boundaries, repeated and
interrupted requests, issuing, delivery, reissue and the copies a client issues. The same
suite runs against Firestore and Cloud Storage with
`npm run test:firebase --workspace @openams/api`.

To write the fictional test PDFs outside Git and look at them:

```sh
mkdir -p /tmp/openams-certificate-evidence
OPENAMS_CERT_EVIDENCE_DIR=/tmp/openams-certificate-evidence node --test apps/api/tests/certificates.test.mjs
```

Run it from the repository root after building the contracts and the API. These PDFs are
labelled as test data and are not certificates of coverage. Try each of an agency's own
forms before using it: automated tests cannot establish its license, wording, layout or the
issuer's authority.
