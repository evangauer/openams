# Preparing ACORD applications

An administrator or manager sets up each authorized edition once. Producers then
reuse that mapping from an open opportunity, review the filled PDF and decide
which copies belong in each market packet.

OpenAMS distributes no ACORD forms or licensed field maps. Confirm that your
agency and software arrangement are authorized for the intended use. See
[ACORD's forms FAQ](https://www.acord.org/forms-pages/acord-forms/forms-faq)
and [licensing options](https://www.acord.org/forms-pages/forms-participation-programs).
The approval recorded in OpenAMS is the agency's own confirmation. OpenAMS
does not grant or verify a license.

## Set up one edition

1. Open **Tools → Opportunities**, choose a saved open opportunity, then
   **Prepare submission → ACORD forms → Manage templates**. The library is
   shared within your agency. The first visit opens the upload screen.
2. Enter the printed number and edition. For example, a commercial submission
   might use 125 for applicant information and a separate 126 or 140 for
   liability or property. Confirm with the market which documents it needs.
   Use **TEST** for an original practice PDF.
3. Select an authorized blank fillable PDF, confirm permission and choose
   **Inspect PDF**. Check for client information in the page content, metadata
   and annotations yourself before upload. A filled account document does
   not belong in the template library. File uploads are off in the public demo.
4. Download the blank and compare every field with its printed question.
   Search by field name or page. Assign **Fill from** to the correct agency,
   applicant or request value, a limit by line, or one of the
   [vehicles, drivers, properties and
   interests](policy-contents.md#fill-certificates-and-applications). Keep questions specific to the risk on
   **Manual entry**. Use **Leave blank** for signatures, attestations and
   fields that should never be populated. Give cryptic PDF keys clear labels.
   Mark the answers the producer must review.
5. Record a reference to the agency's authorization, without passwords or
   license keys. Confirm the mapping and choose **Approve edition**. A pending
   upload can be reopened under **Map fields**. Save the approval before
   leaving to keep your mapping changes.

Before using an edition on client records, test it on a fictional account.
Check every printed page, checkbox and repeated field against its source,
including blank and unusually long answers. If anything lands in the wrong
place, revoke the mapping and upload a replacement. Approval locks the mapping
to that PDF. Revocation requires a reason and stops future preparation and
packet inclusion. Previously filed copies remain in the account history.

## Prepare the application

1. In **Application**, save the effective date and operations. Under **What to
   cover**, list the coverages, vehicles, drivers, property and interests, or
   start from a policy on the account. A renewal starts from the expiring
   policy. Add anything else in words. Select any filed intake answers that should be included in the
   shared application summary. These answers also become available to copy
   into manual text fields. Review the scope before selecting them.
2. In **ACORD forms**, choose the edition. Check the suggested values against
   the account. Use **Needs review** to find missing or invalid answers. For
   required checkboxes, explicitly choose checked or unchecked. Enter only
   facts supported by the applicant's information.
3. Choose **Save form draft** after making changes. Mapped values continue to
   follow their source unless you edit them. Edits and copied answers belong
   to this opportunity and edition. **Use source** restores a live mapping.
   **Edited** shows saved overrides. Incomplete drafts can be saved.
4. Choose **Review PDF → Download review PDF**. Inspect every page of the
   actual output. **Edit answers** returns to the draft. When satisfied,
   confirm the review and select **Save to account**. OpenAMS checks the
   source versions and rendered file fingerprint again before filing.
5. Repeat for additional forms. In **Market packet** choose the destination
   and select each reviewed form and original to include. Resolve the
   [packet requirements](opportunities.md#prepare-a-submission) and review
   the full selection. A changed applicant, vehicle, limit or other value the
   form prints, or a changed answer, can require preparing a fresh form.
   Changing markets clears the selection. A packet includes the summary and the
   selected files in a ZIP.

A filed application is an unsigned PDF with no fields left to fill in.
Obtain any required signatures and handle delivery separately. Preparation
never issues a certificate, changes market status, transmits a file or binds
coverage.

## Supported PDFs

Use a standard blank AcroForm up to 5 MB, ten pages and 700 text and checkbox
fields, subject to complexity and record size limits. Blank text fields with
recognizable signature names and read-only fields stay blank. The manager
must identify any additional protected fields. The PDF worker checks the
field tree against the printed widgets and refuses text that cannot fit at
a readable size. The original blank is retained with its fingerprint.

Scans without form fields, encrypted documents, XFA, active actions, embedded
files, rotated or hidden controls, digital signature controls, dropdowns,
radio groups, combed text boxes and unsupported characters can prevent
preparation. Obtain a compatible authorized edition when needed. Form numbers
alone do not establish compatibility with a specific PDF. There is no built-in
catalog, carrier rules engine, electronic signing or automatic delivery.
