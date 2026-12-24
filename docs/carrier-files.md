# Carrier file inbox

Use **Tools → Documents → Carrier files** as an administrator or manager.
If Documents is pinned, open it directly. Start with **Compare locally** for
a temporary check. To retain originals, use **Upload files → Save to inbox**, one
file or several at once, or pair a folder on the computer that receives files. An authorized sender can
also [push a completed file directly](#receive-direct-deliveries). The inbox is separate
from account documents until someone [files a document to its policy](#file-documents-to-their-policies).
It keeps the first filename, original bytes, receipt
time and source, and records who marked a file reviewed and when.

This is a pilot for files your agency is authorized to handle. The connector
does not log in to a download network, poll a mailbox, acknowledge a transaction
to its sender, or require a carrier password. No download software is bundled.
Confirm that your software and agreements allow the export and its use here.
Compatibility with any particular download product is unverified.

From a received file to an updated policy there are three steps, each
started by a manager: [read the changes](#read-changes-from-a-download),
[check them against the policies](#check-and-record-policy-changes) and
[record each one on its policy](#record-a-change-on-the-policy). OpenAMS
includes no carrier or industry file layout, so reading a download needs a
layout your agency supplies. Without one, enter the changes by hand or send
a change file.

A receipt confirms storage. Staff start [change checks](#check-and-record-policy-changes),
review exceptions and record changes on policies separately. Treat each original as
untrusted and scan it before opening. There is no automatic expiry or delete
action for received files. Check retention requirements before use.

## Check the handoff before pairing

Have the download operator trace a delivery already processed by the current
AMS. Identify the receiving software and version, schedule, completion signal,
and whether the agency can keep receiving closed originals after changing
systems. Trace one exception as well. A manual copy tests format only. Confirm
a supported, independent recurring delivery path before planning a switch.
Leave routing, acknowledgements, holds and resend settings alone.

For a portable, offline count check, build from a trusted checkout with
dependencies installed. Choose an unused output path outside the repository.

```sh
npm run build:carrier-check -- ../OpenAMS-File-Check.html
```

Open the saved HTML file directly in a browser. Try the fictional example
(three transactions, two policy number hints), then change a count to see a
discrepancy. On an approved workstation, the operator can select one authorized,
completed original. Keep it under agency control. Compare the exact original
byte size (not a compressed size) and transaction count independently reported
for the same delivery. Leave unknown values blank. Clear between checks.

The page uses the inbox's limited AL3 reader and displays aggregate counts.
It does not upload or persist selections, query accounts or check policy terms.
Browser and OS file pickers may remember recent locations. If counts differ or
the layout is unsupported, investigate with the operator. Even equal counts
cannot prove byte identity, successful processing or freedom from duplicates.
Use a source checksum and reconcile each transaction before relying on a copy.

## Compare on this device

Choose **Compare locally** and select a completed AL3, DAT or numbered
download up to 20 MiB. If you have the SHA-256 recorded independently at
the source, enter it under **Verify source checksum**. A mismatch stops
the comparison. An identical digest only confirms identical bytes.

Choose one source for matching.

- **Loaded OpenAMS policies** uses the current workspace snapshot, up to
  10,000 terms. Reload the workspace before starting if the book changed.
- **Policy terms CSV** uses only the supplied rows. Include every relevant
  account, carrier, term and linked successor, including changed numbers.
  Missing rows can hide conflicts. This list does not represent historical
  cancellation gaps, reinstatements or nonrenewal notices. Check them separately.

The browser reads the files locally. OpenAMS does not upload these files,
send the entered comparison fields, import records or create a receipt.
**Clear comparison**, **Back to inbox** or closing the dialog discards the
view. The source files remain on the device. The normal app session still
uses the network. Follow your agency's workstation and data handling rules.

A file that is cut short or damaged is read as far as it can be, and the transaction where
reading stopped says so. A comparison with an expected list refuses such a file.

### Local CSV templates

Download header templates in the comparison form. These are comparison
inputs, separate from agency imports. Use UTF-8, the exact column order,
plain text identifiers and YYYY-MM-DD dates. Each CSV is limited to
200,000 bytes. Keep leading zeros and punctuation in policy numbers.
Use only the required fields and keep all sample data fictional in this repository.

The terms CSV supports 1–1,000 rows. Give each term a unique reference and
use stable aliases for accounts, lines and carriers. Use 1–60 letters,
digits, underscores or hyphens for aliases. Reserve `REVIEW` for exceptions.
Use `active`, `expired`, `draft`, `cancelled` or `nonrenewed` as the status.
Leave the last field empty when there is no prior term. Otherwise reference
a listed term on the same account that ends by the next term's start.

```csv
term_ref,account_ref,policy_number,line,carrier_ref,start,end,status,prior_ref
T01,A01,TEST-001,GL,C01,2026-01-01,2027-01-01,active,
```

For a batch check, supply an independent list of expected transactions in
file order, one per transaction, up to 250 rows. Positions start at one
and transaction numbering restarts in each message. Type and date come
from this list. The reader only extracts policy number hints. Use
`renewal` with the new term start and expected prior term reference,
or `endorsement` or `cancellation` with the transaction date and expected
affected term. Use `REVIEW` if no unique eligible term should be found.

```csv
message,transaction,policy_number,transaction_type,effective_date,expected_term_ref
1,1,TEST-001,renewal,2027-01-01,T01
```

An invalid list or mismatched count, position or policy number stops
the whole batch. **Differences** shows unexpected outcomes. **For review**
also includes transactions that correctly remained unresolved. Zero
differences does not mean all rows matched a term. Without the expected
list, enter the type and date manually and choose **Check terms**.

## Compare a stored policy download

Choose **Compare AL3** on an AL3, DAT or numbered file. The preview checks
the stored digest, reads message and transaction boundaries, then looks for
existing policy terms in this agency with the same number. It excludes
archived records. Even a single candidate needs a person to verify the carrier,
account and dates. An unsupported policy group, missing term or
incomplete search stays unresolved.

For supported rows with matching numbers, use the original to choose a
transaction type and date, then choose **Check terms**. Leave uncertain rows
on **Number only**. OpenAMS rechecks the original and current agency records
in one batch. It will not choose between different accounts, carriers or
lines sharing a number.

- **Renewal** uses the new term start to find an active or expired prior
  term ending that day. Check existing successors (including linked terms
  with changed numbers), nonrenewal notices, gaps and overlaps separately.
- **Endorsement** uses the transaction effective date. The start of an active
  term is included and its expiration is excluded.
- **Cancellation** can also fall on expiration. A date shared by two terms
  requires manual review. Check existing cancellations and reinstatements
  before acting on a notice.

These are possible matches only. The count covers the selected transactions.
The comparison does not reconcile changes between rows or verify coverage.
Closing or refreshing the comparison discards the entries. **Mark reviewed**
records a file-level review only. Neither action files a document against
an account, updates a policy, posts a payment or acknowledges a delivery.

Without an agency layout, this experimental reader supports a narrow fixed-width layout. It accepts
printable ASCII groups with a four-character identifier and three decimal
length digits, optionally separated by CR or LF. Messages use 1MHG and 3MTG
with transactions beginning at 2TRG. Only one 285-byte 5BPI group with the
supported F1 and parent header is eligible for a number hint (bytes 31–55,
one-based). This is a pilot assumption tested with synthetic data. Confirm
the layout against authorized specifications and representative exports
before relying on it. No transaction actions, coverage or amounts are decoded.
The reader cannot certify the completeness of a delivery or validate a whole
standard. It rejects broken framing, more than 50,000 groups or more than 250
transactions. Policy lookup stops at ten pages of up to 100 records and
withholds all candidates if another page remains.

## Reconcile an issuance download

Use **Documents → Download reconciliation** as a manager or administrator.
The queue shows confirmed proposals for new business and renewal replacements.
It is separate from **Mark reviewed** and the temporary **Compare AL3** check.
Each transaction needs its own decision. Unmatched transactions and outstanding
deliveries still need a separate check against the source.

1. Record the [client choice and written carrier confirmation](opportunities.md#track-a-proposal-through-issuance).
   Prepare the policy draft, or locate the active issued term. For a renewal,
   use a replacement linked to the expiring policy with no overlap.
2. From **Proposal to bind** or **Renewal marketing**, choose **Reconcile
   carrier download**. Open **Carrier files** and choose **Reconcile download**
   beside a saved AL3, DAT or numbered file. Starting from the inbox also works.
3. Select the message and transaction. The reader supplies its position and
   exact policy number only. Check the insured, transaction type, carrier and
   dates on the original before selecting the proposal and term. Even a single
   candidate requires an explicit choice. If none fits, check the original
   separately. Use the [change queue](#check-and-record-policy-changes)
   for endorsements, cancellations and renewals without a proposal.
4. Enter the carrier, line, dates, premium, taxes and fees from the original.
   Enter zero only for a verified zero. Check the wording, limits, deductibles
   and exclusions against the agreed terms and declarations. Record what you
   checked and where to find the evidence.
5. Choose **Place on hold** for missing or disputed values. Supply a reason,
   next action and follow-up date. The producer can see the hold in bind work.
   Managers can find the review under **Needs attention**. A hold blocks
   recording issuance for that draft and closing the placement as won.
6. Use **Recheck download** after verifying or correcting the discrepancy.
   Correct any inaccurate policy values separately. Clearance requires all
   fields, a coverage assessment and matching policy values. Explain any
   differences from the proposal, additional charges, flagged confirmation,
   coverage differences or prior hold. Changing to another source also
   requires a reason. Prior revisions stay available in **Review record**.
7. **Clear review** records an internal decision. Record issuance separately,
   then use **Proposal to bind → Reconcile and record win** to close the
   placement. A changed applicant or an edited policy blocks use of an old
   clearance. The separate issuance step can advance a cleared draft once.
   A later endorsement does not rewrite a completed review.

Managers and administrators can also use **Renewal marketing → Download
issues** for open renewals with a hold or a clearance that needs another
check. The affected term shows the download assignment, its history and
the reported premium alongside the proposal. This difference compares
the download with the proposal only. Use **Review source** to check the
original transaction and record the decision. Reassigning this work
leaves the renewal owner and premium review task unchanged.

One file digest, message and transaction can be reserved for only one policy
at a time in the agency. If the wrong draft was selected, choose **Recheck
download → Withdraw review**, verify the mistake and record a reason. This
removes the hold and allows a fresh selection while the policy is still a
draft. The withdrawal stays in history. Issued policies and superseded
transactions keep their reservations. A completed win is read-only.

The ordinary manual path remains available for placements without a linked
review. The review never updates policy values, binds coverage, sends a
message or acknowledges a file. Rehearse with fictional data before a pilot.

### Rehearse a premium discrepancy

Use the local **admin** role in an ordinary, empty test workspace. Keep this
[fictional file](examples/Renewals-Workshop.001) on the test machine. The file
contains invented transaction groups for the experimental reader. Never send
it to a carrier or place it in a production pickup folder. This exercise is
independent of the folder connector test below.

1. Create **Foxglove Workshop LLC** and a commercial property term **CP-4923**
   ending December 1, 2027. Record the fictional issuance, then follow
   [renewal marketing](opportunities.md#market-a-renewal). Use **Evergreen
   Fixture** for the chosen quote, **Commercial property** as the line and
   **$5,520.25** as the premium. Use replacement cost with a $2,500 deductible.
   Record a fictional choice, request and matching confirmation in the test
   workspace. Create replacement draft **CP-4924** for December 1, 2027 to
   December 1, 2028, with zero taxes and fees.
2. In **Carrier files** upload the example and save it to the inbox. Choose
   **Reconcile download**. The first transaction has no matching policy. The
   third contains two policy groups and cannot be selected. Choose message 1,
   transaction 2 and the replacement draft.
3. Enter the figures above, deliberately typing **$5,650.50** as the original
   premium. Check the fictional wording and save a hold for today. Look for
   the [highlighted $130.25 difference](screenshots/download-comparison.png).
   Reload and verify **Needs attention** shows the hold and the draft still
   carries **$5,520.25**.
4. Recheck against the fictional transaction, correct the transcription to
   **$5,520.25** and explain the correction. Save clearance and inspect the
   [review history](screenshots/download-cleared.png). The policy should
   still be a draft until you record issuance separately.

## Check and record policy changes

In **Documents → Download reconciliation → Policy changes**, a manager or
administrator can check a batch of new business, renewals, endorsements,
cancellations and reinstatements against the policies. A manager starts each
check, unless the agency has turned on
[reading on arrival](#read-downloads-as-they-arrive). A check saves a
review and any exact links. It changes no policy.

What agrees with its policy and is not on it yet is listed under
[Ready to record](#record-a-nights-changes-together), where a manager records it
together. A manager can also let OpenAMS
[record chosen types by itself](#let-openams-record-chosen-types). Anything in
doubt is [reviewed row by row](#record-a-change-on-the-policy). Recording uses the
same policy actions staff use by hand. Nothing here acknowledges a delivery,
contacts a carrier or moves money.

### A morning with last night's downloads

With a layout loaded and reading on arrival turned on:

1. **My day** says how many changes are ready to record. Choose **Review and
   record**.
2. Look at what stands out: cancellations, and large premium increases, which come
   first in their type. Tick the cancellations you checked. Untick anything you
   want to look into.
3. Tick the confirmation and choose **Record**. Each change is saved on its own
   policy, and one that can't be saved never holds up the others.
4. Under **Not read**, look at each file's original for what OpenAMS couldn't read,
   then mark it reviewed.
5. Under **Documents to file**, look through the declarations and notices that came with
   the download and [file them to their policies](#file-documents-to-their-policies).
6. Work through **Needs attention**: numbers that aren't in the book, carriers or
   lines that differ, and changes that don't fit the policy.

A fictional night of 120 transactions in the repository's tests has 97 that agree,
10 that need a person and 13 that can't be read. In the browser, recording the 97 and
closing the unread list took seven clicks. How long the exceptions take depends on
the exceptions.

### Prepare a change file

Choose **Download template** or start with a fictional example:
[endorsements and cancellations](examples/Policy-activity.changes.csv) or
[a renewal with other changes](examples/Renewal-download.changes.csv).
Use an authorized export or verified transcription. Keep the exact header
and column order in a UTF-8 file ending in `.changes.csv`, up to 200,000 bytes.
A file with more than 50 changes is split into files of 50 when it is received, and
the original stays in the inbox. A row that can't be read is listed with the reason
and its row number, and the other rows are checked as usual. Quote fields containing commas and
double embedded quotes. Preserve leading zeroes and punctuation in numbers.

OpenAMS checks for repeats across the entire delivery before splitting it.
A generated part can include a final `download_review` column to keep a
repeated or unread row in review. Leave that column out of your template.
The original file stays unchanged.

| Column | Expected value |
| --- | --- |
| `policy_number` | The policy number. Capitals, spaces and separators may differ from the number in OpenAMS; leading zeros may not. For a renewal, the number of the new term. For new business, the number the carrier issued |
| `carrier` and `line` | Recorded carrier and line of business |
| `transaction_type` | `endorsement`, `cancellation`, `reinstatement`, `renewal` or `new_business` |
| `effective_date` | Transaction date in `YYYY-MM-DD` form. For a renewal or new business, the day the term starts. For a reinstatement, the day coverage resumes |
| `reference` | Carrier reference identifying this change on the term |
| `premium_delta` | Signed dollar change to two decimal places. Use a minus sign for a credit. Enter a verified zero for a no-cost endorsement. Leave an unknown cancellation or reinstatement amount blank. Leave it blank for a renewal or new business |
| `expiration_date` | Renewals and new business. The day the term ends |
| `term_premium` | Renewals and new business. The full premium for the term, before taxes and fees |
| `prior_policy_number` | Renewals only, and only when the carrier changed the number. The number of the expiring term |

The last three columns are the renewal template. A file with no renewals or
new business may use the first seven columns alone, as earlier files do. In the longer
template, leave the last three blank for every other change.

Use plain text up to 150 characters for the number, carrier, line and reference.
Amounts exclude currency signs and thousands separators. Never enter the
full term premium as an endorsement's change.

For a stored AL3 file, choose **Carrier files → Read policy changes**. With
a [layout](#read-changes-from-a-download) loaded, OpenAMS reads the changes
for you. Otherwise use **Enter a change by hand**: check the insured, select
a supported transaction, verify the details against the original and save a
separate staff entry. For a batch, **Download paired template** supplies the
number plus `source_sha256,message,transaction` for each supported position.
Fill in the other fields and remove unrelated rows. Use one original per file
and one row per position. Check unsupported transactions separately. A number
read before a transaction was cut short can help you find the policy. Get a
complete copy before using that transaction to record a change. OpenAMS
verifies the original digest, one-based position and policy number. Without
a layout the reader cannot supply or validate dates, actions, references or
amounts.

### Read changes from a download

A download layout is a small JSON file that tells OpenAMS where each value
sits in your download files: the transaction type, dates, amounts, carrier
and line. **OpenAMS does not include a layout.** The positions come from the
specification for your files, and using that specification may need a
license or agreement that your agency or its vendor holds. Write the layout
from a specification you are entitled to use and test it on files you are
authorized to handle. Do not add a real layout to this repository.

1. Open a stored AL3, DAT or numbered file with **Carrier files → Read
   policy changes** and choose **Load layout**. The layout is saved for your
   agency and used for every file until a manager replaces or removes it.
   Only managers and administrators can load, see or remove it.
2. OpenAMS lists every transaction in the file. A transaction that read
   completely shows its type, date, reference, carrier, line and amount. Any
   other shows **Not read** and the reason, for example a type the layout
   does not map, a blank date or an unknown line code. Nothing is guessed,
   and a transaction with any doubtful value yields no change.
3. Compare the list with the original, then choose **Save changes for
   review**. This adds a paired change file to the inbox, in files of up to
   50 rows. It changes no policy.
4. Run the file under [Policy changes](#check-and-record-policy-changes)
   and record the changes after review. Handle **Not read** transactions
   from the original. Tick **Show only the … not read** to list just those.

A file may hold up to 10,000 transactions. When part of a file is damaged, only the
transactions in the damaged part are lost: each is listed as not read, and reading goes on at
the next message whose groups can be counted exactly. A file in which no transaction
can be read is refused as a whole.

Unless you turn on [reading on arrival](#read-downloads-as-they-arrive),
reading happens when a manager opens the file. Nothing is acknowledged to
the sender either way. A local backup includes the saved layout. Keep your
own copy of the layout file as well.

#### Read downloads as they arrive

After checking a few files against their originals, a manager can tick
**Read and check each download when it arrives** beside the loaded layout.
From then on, each new AL3, DAT or numbered file is read with the layout as
soon as it is stored, whether it was uploaded, picked up by the folder
connector or sent by a direct sender. The changes it holds are then checked
against the policies.

- What reads completely is saved as a change file named
  `Read-<first ten characters of the checksum>-1.changes.csv`, in files of up
  to 50 rows. It is the same file **Save changes for review** would write,
  so saving by hand afterwards adds nothing.
- The change file appears in **Carrier files** as **Read from download**.
  The download's row shows how many changes were read and how many
  transactions were not.
- Each written file is checked against the policies straight away, exactly
  as **Check selected** does. The check is saved under the manager the
  upload acts for: the person who uploaded the file, or the manager who
  issued the folder or direct key. Matches are linked. What agrees and is not
  on its policy yet waits under **Ready to record**. What is in doubt goes to
  **Download exceptions** with an owner and a due date, and so does every
  cancellation and reinstatement, because someone may need to reach the client.
- An upload waits up to ten seconds for its checks. The scheduled run that also
  sends reminders goes on with the rest, and with anything a restart cut off. A
  check that can't be done is left under **New change files** for a manager.
- **A policy changes on arrival only by a rule your agency turned on.** See
  [Let OpenAMS record chosen types](#let-openams-record-chosen-types). All rules
  are off at first, and then a manager records everything.
- Transactions that were not read are listed under **Policy changes → Not read**
  until a manager marks the original reviewed.
- A file that cannot be read keeps its receipt and shows the reason. A
  resend of a file that was already read is not read again.
- The setting is off until a manager turns it on, and it turns off again
  when the layout is replaced or removed, because a new layout is untested.
  Files that arrived while it was off are read when a manager opens them, or
  when the same file is uploaded again.
- Only managers and administrators can change the setting. Demo workspaces
  have no carrier inbox.

#### Layout format

```json
{
  "name": "Fictional sample layout (invented positions)",
  "fields": {
    "kind": { "group": "2TRG", "start": 31, "length": 3,
              "map": { "REN": "renewal", "END": "endorsement", "CAN": "cancellation" } },
    "effectiveDate": { "group": "2TRG", "start": 35, "length": 8, "format": "yyyymmdd" },
    "carrier": { "value": "Evergreen Fixture" },
    "line": { "group": "2TRG", "start": 65, "length": 5,
              "map": { "CGL": "General liability" } }
  }
}
```

Each field names the four-character group that holds it, the one-based
position of its first character within that group, and its length. A field
is read from the transaction's own group, or from a group that opens the
message when the transaction has none. Spaces and `?` are treated as empty.

| Field | Required | Notes |
| --- | --- | --- |
| `kind` | Yes | Needs a `map` from the file's transaction codes to `renewal`, `new_business`, `endorsement`, `cancellation` or `reinstatement`. Leave out codes the layout should not read |
| `effectiveDate` | Yes | For a renewal, the start of the new term |
| `carrier`, `line` | Yes | Use a `map` from codes to the names recorded on your policies, or `{ "value": "…" }` when every file is the same |
| `reference` | No | The carrier's reference for the change. Without it, the type and date are used |
| `delta` | For endorsements | Signed premium change |
| `expirationDate`, `premium` | For renewals and new business | End of the term and its full premium |
| `priorNumber` | No | The expiring number, when a renewal changes it |

- Date `format`: `yyyymmdd`, `yymmdd`, `mmddyyyy` or `mmddyy`. Two-digit
  years below 70 are read as 20xx.
- Amount `format`: `cents` (digits with two implied decimals) or `dollars`
  (digits with an optional decimal point). Add `"sign": "leading"` or
  `"trailing"` when the file marks a credit with `-`.
- The policy number comes from the built-in reader described under
  [Compare a stored policy download](#compare-a-stored-policy-download).
- A layout is at most 60 KB and each code table at most 300 codes.

#### Rehearse reading a download

Use the workspace from [Rehearse a renewal download](#rehearse-a-renewal-download)
before recording anything, or a fresh one with the same two policies.

1. Upload [Sample-download.al3](examples/Sample-download.al3) in **Carrier
   files** and choose **Read policy changes**. Both sample files are
   fictional and their positions are invented for this exercise. They do not
   describe any carrier's files or any standard.
2. Choose **Load layout** and select
   [Sample-download.layout.json](examples/Sample-download.layout.json).
   Three transactions read completely: the GL-3310 renewal at $2,475.00, its
   $85.00 endorsement and the BA-7702 cancellation. The fourth shows **Not
   read** because the layout does not map its type.
3. Choose **Save 3 changes for review**, run the file and record the three
   changes as in the renewal rehearsal.

### Run the checks

1. Upload the file in **Carrier files** or use the current folder connector.
   Older connector copies may skip this extension. Choose **Refresh**
   after a delivery. **New change files** lists every file nobody has checked yet,
   however long ago it arrived.
2. Review the selection, then choose **Check selected** and keep the page
   open. Files run oldest first. Each saves independently. If a file fails,
   earlier results remain available. Check the error before retrying. For
   one file, choose **Review file → Check against the policies** to preview it first.
3. Record what is [ready to record](#record-a-nights-changes-together), then open
   **Needs attention**. Filter by type, account, number, file or reference.
   Expand a row to compare the recorded event with the supplied values.
   **Matched** means the checked fields agree. Always verify the insured,
   wording, coverages, notices and the completeness of the delivery separately.
4. Open **Review file** from a row to **Place on hold** with a next action
   and follow-up date. Make any verified policy corrections through ordinary
   servicing. Use **Recheck file** after a policy edit or schedule change.
   A recheck refreshes all rows. Holds persist until reviewed. **Resolve
   hold** requires an exact match and a note. **Close exception** records a
   reason without counting a match. A reviewer can reopen a closed exception.
   Prior revisions are read-only.

An endorsement or cancellation requires one issued term on the effective date. The expiration
date is eligible only for a cancellation. Ambiguous terms and numbers shared
across accounts, lines or carriers stay unresolved. A recorded
endorsement must match the reference, date and signed change to the cent.
A scheduled change stays pending until applied. Withdrawals, changes during
a cancellation interval and later reinstatements require review. A return
premium in the file is compared with the one on the cancellation, and an amount
that is not a return within the term premium is shown for a separate check.

Carriers rarely write things the way an agency does, so the check compares what
is meant:

- **Policy numbers and references.** `GL-3310`, `gl 3310` and `GL3310` are the
  same number. `GL-03310` is different. When that number belongs to different
  insureds, carriers or lines on the transaction date, check the original.
  Even an exact spelling cannot choose between them. The check includes the
  day a term expires. An exact spelling can distinguish an unrelated historical
  term outside that date. OpenAMS checks again before saving a change.
- **Carriers.** Any name in the entry of your
  [carrier directory](carriers-and-markets.md). Add the name a carrier uses in
  its files as another name on its entry, then recheck the file.
- **Lines.** Common other names: `GL` and `CGL` for General liability, `BOP` for
  Business owners, `WC` for Workers compensation. `Auto` agrees with Personal or
  Commercial auto, which do not agree with each other.
- **Accounts.** Accounts that were merged count as one.

New business is matched by its number alone, because a change file names no
insured. **Matched** means one issued policy has that number, starts that
day, is not a renewal of another term and agrees on the carrier, line,
expiration date and term premium. A draft that agrees in every one of those
fields is offered for [recording as issued](#record-a-change-on-the-policy).
When no policy has the number, the row waits for a manager to choose the
insured's account. A number that exists with other dates, or under more than
one account, stays in review.

A reinstatement is matched to a reinstatement recorded on the term with the
same reference or date. Both must agree. If the policy has been cancelled
again since, the row stays in review so someone checks the timeline. A
reinstatement for a policy that is not cancelled, or dated before the
recorded cancellation, stays in review and cannot be recorded from the file.
A nonzero amount is shown for a separate check, because a reinstatement
record has no premium field.

The same event or paired transaction can have only one saved match. Repeated
references on the same number and change type within a file are flagged,
even across messages and batches. Check both occurrences against the original.
Once a change uses a source position, another file cannot use it to apply a
different change. OpenAMS checks earlier pending reviews again before recording.
The size of the book doesn't matter: each policy is looked up by its number,
and its endorsements in its own history from the day it was entered. An
endorsement on a policy whose own history has a gap stays in review. If the
agency changes during a run, refresh the records and recheck the affected file.

A renewal is matched to the term it follows. The check finds the one issued
term with the expiring number that ends on the renewal's start date, on the
same account, carrier and line. It then looks for the term that follows it,
linked as its renewal or starting that day under the renewal's number.
**Matched** means that term is issued and agrees on the number, both dates
and the term premium. A draft, a different premium or date, an unlinked
term, a nonrenewal notice or a cancelled expiring term stays in review.

A row that was **Matched** stays matched when its policy changes afterwards: a later
endorsement or cancellation is no new question about an old file. Two things bring it
back. The policy is voided, or the file is checked again and a change someone recorded by
hand no longer agrees. A change that OpenAMS recorded from the file itself stays recorded
even then.

### Record a night's changes together

**Ready to record** lists, from every checked file, the changes that agree with their
policy on the number, carrier and line, fit its dates and are not on it yet. They are
grouped by type.

- **Cancellations** are not ticked. Coverage ends, so tick the ones you checked.
- **Large increases** are flagged and listed first. The limit is the one your agency set
  for renewal increases under **Settings**. A long list shows only these until you choose
  **Show all**.
- **Details** opens a row beside the values in the file.
- A change with anything more to say about it, such as a cancellation with a return
  premium, is left out. Record it from its row.

Tick the confirmation and choose **Record**. Every change is saved on its own policy, under
your name, with a note that says which file and row it came from. A cancellation's note adds
that the file gives no reason. Changes in one file are saved in the order they take effect,
however the file lists them. The file is checked again in the same step, and what was
recorded turns **Matched**. A change that can't be saved is listed with the reason, and the
others are saved.

If the connection drops, choose **Record** again. A change that was already recorded is
found and never saved twice. When two nights hold changes for the same policy, record
them together, or record one and choose **Check again** when the page offers it: the later
file was checked before the policy changed.

### Let OpenAMS record chosen types

A manager can choose **Automatic recording** on the Policy changes page and tick the types
of change OpenAMS may record without asking. Each type has its own rule and all are off at
first. A rule records a change only when it would be listed as ready to record.

- Rules apply to downloads [read as they arrive](#read-downloads-as-they-arrive), and to
  `.changes.csv` files delivered by the folder connector or a direct sender. A change file
  that someone uploads by hand waits for that person.
- Rules look only at files that arrive after they are turned on.
- Anything in doubt waits for a person as before. So does new business that isn't in
  OpenAMS yet, because the file doesn't say who the insured is.
- A renewal needs positive premiums on both terms, continuous dates and the
  same term length. An annual term that crosses leap day still counts as a
  year. For a zero premium or a change in term length, check the original and
  renew from the policy after verifying the terms.
- A renewal with coverages on the expiring policy always waits for an individual
  review. The download supplies the term premium but cannot verify copied limits
  or deductibles. Check the declarations before recording it. If those details
  changed, use **Correct details** on the new term and verify the result.
- The policy's history names **Download rules** as having made the change, never a person,
  and says which file, row and rule. The filter **Recorded by rule** lists them.
- Nobody is told about each one. If you turn on cancellations, look at that list every
  day to reach those clients.

Turning a rule off stops it for the next file. It undoes nothing.

### Record a change on the policy

A row reads **Not on the policy yet** when the check found the policy, the
carrier and line agree and nothing is recorded for the change. To record one by itself,
open **Review file** and choose the record button on that row. The panel shows exactly what
will be saved, including the premium before and after.

| Change | What recording saves |
| --- | --- |
| Endorsement | The endorsement with the file's date, reference and signed premium change. A future date is saved as a scheduled endorsement, as it is by hand |
| Cancellation | The cancellation with the file's date and reference and the reason you enter. A return premium in the file is saved with it, with the commission to give back on a direct-billed policy. Any other amount is shown and not saved |
| Reinstatement | The reinstatement of the open cancellation, with the file's date and reference and your note. The policy becomes active again and keeps the cancellation in its history. A date after the cancellation date leaves a gap in coverage in the history, and the panel says so. A premium amount is shown and not saved |
| Renewal | A new term linked to the expiring one, with the file's number, dates and term premium, recorded as issued with the file's reference. Coverages, taxes, fees, commission rate and producer are copied from the expiring term. If your carrier directory has a renewal commission rate for the carrier, that rate is used |
| New business with a matching draft | Issuance of the draft, with the file's reference. Nothing else on the draft changes |
| New business with no policy | After you choose the insured's account: a new policy with the file's number, carrier, line, dates and term premium, recorded as issued with the file's reference. You enter the commission rate and producer, which start from your carrier directory and the account. The expected commission is recorded with it. The file carries no coverages, taxes or fees |

Check the insured and the values against the carrier document, tick the
confirmation and choose **Record on policy**. OpenAMS saves the change and
rechecks the file, and the row becomes **Matched** with a link to what was
recorded. The policy history shows the change under your name with your note.

For new business with no policy, the row shows **Add policy to an account**
instead of a record button. OpenAMS never chooses the account. If the insured
has no account yet, add the account first.

- The offer disappears when anything is in doubt: a carrier or line
  difference, a draft-only policy, a credit larger than the term premium, a
  date inside a recorded cancellation, another change already recorded for
  that date, or incomplete history. Resolve those through ordinary servicing.
- If the policy changed after the check, the row asks for a recheck first.
- Afterwards, complete the policy from the declarations with **Correct
  details**: coverages, taxes and fees for new business, and anything that
  changed at renewal.
- Recording a renewed term as issued creates the same expected commission as
  issuing any term.

### Fix a policy entered wrongly

An issued policy keeps its history, so it has no Edit button. Two actions on the
policy fix what was entered here. Both need a reason, and neither tells the
carrier anything.

- **Correct details** changes what was typed. Anyone who works on policies can
  complete [what the policy covers](policy-contents.md), taxes, fees, wholesaler,
  document and notes.
  An administrator or manager can also correct the account, number, carrier,
  line, dates, premium, billing, commission rate and producer. Commission still
  expected follows the correction, and a policy that had no rate gets its
  expected commission. Commission already received stays as posted. If the
  carrier changed the policy, record an endorsement, a cancellation or the next
  term instead: a correction is not matched to a carrier's change.
- **Void · entered in error** is for a policy that should not exist. A manager
  uses it. The policy leaves the book, reports and downloads, its number can be
  used again and its history stays. Its expected commission and draft invoices
  go with it. It can't be undone; add the policy again.

A policy on the wrong account is moved by correcting its account, or voided and
added again. Its expected commission and draft invoices move with it. Files stay on
the account they are on. The policy takes a copy of its vehicles, drivers and property
along; the originals stay, so archive them there if they are not that client's. A policy
can't be moved or voided while other work depends on it, and the message lists what: the
next term, a posted invoice, received commission, a claim, a certificate, a
scheduled endorsement, or an open service request, renewal, opportunity or task.
Then choose **Recheck file**: the change is compared with the policy where it
is now.

[Reconcile an issuance download](#reconcile-an-issuance-download) remains
the way to tie a download to a bound proposal and its market history.

### Rehearse a renewal download

Use an isolated local admin workspace. Create **Foxglove Workshop** with two
issued **Evergreen Fixture** policies: **GL-3310**, General liability,
February 1, 2026 through February 1, 2027 at $2,250, and **BA-7702**, Business
auto, for the same dates at $1,800.

1. Upload [Renewal-download.changes.csv](examples/Renewal-download.changes.csv)
   in **Carrier files**, open **Policy changes** and run the file. All three
   rows read **Not on the policy yet**. Both policies are unchanged.
2. Open the endorsement row and record it. The panel shows $2,250.00 →
   $2,335.00. After saving, the row is **Matched** and GL-3310 shows $2,335.
3. Record the cancellation with a fictional reason. BA-7702 becomes cancelled
   effective September 30, 2026.
4. Record the renewal. The panel shows $2,335.00 → $2,475.00. After saving,
   GL-3310 has a second term from February 1, 2027 to February 1, 2028 at
   $2,475, linked to the first, and all three rows are **Matched**.

### Rehearse a change batch

Use an isolated local admin workspace. Create **Foxglove Workshop** and
three issued **Commercial property** policies with **Evergreen Fixture**,
each for January 1, 2026 through January 1, 2027 at $3,000. Record the
following fictional servicing events in 2026.

| Policy | Recorded events | Expected result |
| --- | --- | --- |
| FX-702 | March 10 endorsement END-17 for −$125.25 and April 1 endorsement END-18 for +$150.50 | The credit matches. The file amount of $175.50 is $25 higher for END-18. |
| FX-703 | May 15 cancellation CAN-24 | Matched cancellation |
| FX-704 | June 1 cancellation CAN-27 and June 10 reinstatement REIN-1 | Review the reinstatement |

Run [Policy-activity.changes.csv](examples/Policy-activity.changes.csv).
The [queue](screenshots/changes-queue.png) shows two matches and three
exceptions, including the missing policy UNKNOWN-9. Open [the $25
difference](screenshots/changes-comparison.png), place it on hold and recheck.
Confirm the hold persists and all three policies remain unchanged.

## File documents to their policies

Carriers send declarations, endorsements, bills and notices as PDF files. **Policy
changes** lists each one that arrives under **Documents to file** until a manager files it.
**My day** says how many are waiting.

OpenAMS reads each PDF when it arrives and looks for the numbers of your policies and for
dates, in its name and its text.

- A document that names one of your policies and both dates of one of its terms is ticked,
  and shows the client, policy and term. Look through the list and choose **File**. They
  are filed together.
- Anything less is only a suggestion: a bill without the term's dates, a renewal whose term
  isn't recorded yet, a document that names several policies, or a number that more than one
  account uses. Choose the suggested policy, or find another by client or policy number.
- A scan has no text to read. Choose **Open** to look at it, then find the policy.
- OpenAMS suggests a category from what the document calls itself. Change it if it is wrong.
- **Not for a policy** closes a document that belongs nowhere, such as a commission
  statement. It stays in the inbox.

A filed document is an ordinary document of the policy: it is searched, shared and sent like
one that was uploaded there. It is the original that was received, and like every document in
OpenAMS it can't be removed or moved, so check the client before you file. Record a renewal
before you file its declarations. The new term has to exist to be found.

In **Carrier files**, **File to a policy** opens a single document, including one that arrived
before this list existed. A document that covers two policies can be filed on both. It is
never filed twice on the same one, even if two people try at once.

Nothing is filed without a person, and filing sends nothing to a client.

## Manage download exceptions

With the carrier inbox enabled, managers and administrators can open
**Documents → Download reconciliation → Download exceptions**. **My day**
also shows a summary when work is open. Use **Refresh queue** to pick up
other staff's changes.

### Start the day

1. Check **Overdue** and **Due today**. Open **Manager review** for overdue
   items, missing or inactive owners, staff replies and cases that need a
   fresh comparison. These counts overlap. **Open** counts each case once.
2. Filter by owner or transaction type, or search for a policy, account,
   carrier or reference. Expand a row to see the issue, deadline, assignment
   history and any staff reply.
3. Choose **Review source** to examine the original comparison. A new match
   on recheck or a documented dismissal closes a change exception. Resolve
   holds explicitly. Clearing an issuance review or releasing a mistaken link
   closes that follow-up. Reopening preserves earlier revisions.

Saving a reconciliation creates one follow-up for each change in doubt,
including duplicates and scheduled endorsements. A change that only waits to be
[recorded with the others](#record-a-nights-changes-together) creates none, unless it
is a cancellation or reinstatement. To have someone look into one, place it on hold.
Placing new business or a
renewal on hold also creates a follow-up. Files awaiting their first check
and proposals awaiting their first review stay in the intake and reconciliation
queues. An older exception without an assignment, or a cleared issuance
comparison invalidated by an edit, appears as **Recheck required**. Revisit
the source to create a current assignment if the exception still exists.

### Assign and return a check

OpenAMS tries the account service owner, then the proposal, policy and account
producers, then the agency default owner, the reviewer and another active
manager or administrator. Only eligible active people qualify. An unresolved
identity, conflicting carrier or line, or a duplicate requires management.
If no one qualifies, the case appears under **Needs owner**.

A manager can change the owner or due date with a reason. Only managers and
administrators see that reason. An unchanged recheck preserves the assignment,
deadline and any reply. Replacing the issuance transaction or changing its
reported facts starts a fresh check. Previous replies remain in history.

A hold sets the follow-up deadline. To extend it, edit the original hold
first. Otherwise cancellations are due the day of the check,
scheduled endorsements on their effective date or today if already past, and
other exceptions the next calendar day. Managers can adjust these defaults.
The queue checks the agency date every minute while open and when the tab
becomes visible. Overdue cases stay with their owner and appear in **Manager
review**. Escalation happens in the app. It sends no email.

Assigned members see **My day → My download follow-ups**. They can start the
check, open the policy, then choose **Request help** or **Ready for review**
and leave a note. Both actions return the issue to management. Staff receive
a specific check and due date without access to the download or manager notes.
Returning a check leaves the exception open and any issuance block in place.
A manager can assign another check or finish the source review. These actions
do not change a policy, contact a carrier or acknowledge a file.

### Rehearse a handoff

In the [fictional change batch](#rehearse-a-change-batch), set **Local member**
as the account service owner before running the file. The two exceptions on
FX-702 and FX-704 should go to that member. UNKNOWN-9 stays with management.
As the member, request help with the reinstatement. As the manager, refresh
the queue, inspect the note in **Manager review** and reassign the check.
Open an earlier **Assignment revision** to confirm that the note is retained.

## Receive direct deliveries

Use **Carrier files → Direct delivery** when an authorized system can send
completed files to OpenAMS. The sender schedules transfers and retries. OpenAMS
does not poll a carrier network or change its routing or acknowledgements.

1. As a manager or administrator in a private workspace, open **Manage sender
   keys**. Use a permanent feed ID for each sender, such as `daily-files`.
   Start with a lowercase letter and use up to 48 lowercase letters, digits
   and hyphens. Keep customer and policy information out of identifiers.
2. Choose **Create key and download**. Keep the JSON in a private directory
   accessible only to the sending process. The upload-only key appears only
   in this download. Revoke a lost key. Keys expire after 90 days and require
   the issuing member to remain an active manager or administrator.
3. Save the Node 24 connector next to the configuration and run the displayed
   test command. It sends one fictional AL3 file. Repeat the command, then
   refresh the history. Both runs should return the same checksum and storage
   time, with one receipt and one inbox original.
4. For a completed original, replace `--test` in that command with
   `--delivery batch-001 --file ./daily.al3 --checksum <source-sha256> --transactions 3`.
   Substitute the actual opaque delivery ID, path, source digest and count.
   Omit the count if unknown. The command sends one file and leaves it in place.
5. Use **Find a delivery** with the feed and delivery ID. Check the original
   before starting reconciliation. Identical bytes share the first inbox
   original and its review state, even across feeds. Revoking a key preserves
   history. Reuse the feed ID only for the same sender after rotation.

### When a key stops working

An upload key acts for the manager or administrator who issued it. If that
person is deactivated or moved to another role, or the key passes its 90-day
expiry, the server refuses every file sent with it. A refused file is not
stored and has no receipt. The sender sees 403 for an issuer problem and 401
for an expired key.

Managers and administrators see this without waiting for a missing file:

- **My day** shows that carrier files are being refused, with a button to
  open Documents.
- The inbox shows the same warning above the file list.
- **Direct delivery** lists each paused feed with the reason, who issued the
  key and the last delivery that was stored. The folder connector shows the
  same reason for its key.

To restore a direct feed, choose **Replace key and download** on the paused
feed. This issues a new key under the same feed ID in one step and ends the
old one. Earlier receipts stay with the feed. Give the new configuration to
the sending process, then ask the sender to resend every delivery after the
last stored one **with the same delivery IDs**. A delivery already stored
returns the original receipt, and a missed one is stored once. If someone
else replaced the key first, refresh and use theirs.

For the folder connector, revoke the paused key and pair the folder again as
a current manager or administrator. The connector then scans the saved
originals again.

Nothing here contacts the sender. OpenAMS cannot tell how many files were
refused, only when the last one was stored. Use
[Check expected deliveries](#check-expected-deliveries) with the sender's
list to confirm nothing is missing.

### Sender protocol

Send one HTTPS `POST /api/carrier-files` from a server process without a
browser origin or cookies. Allow HTTP only for loopback testing. Send raw,
uncompressed bytes as `application/octet-stream` with an exact `Content-Length`
from 1 byte through 20 MiB. Use a simple AL3, DAT, numbered, PDF, XML or
`.changes.csv` filename. Change CSV files have a 200,000 byte limit.

| Header | Value |
| --- | --- |
| `Authorization` | `Bearer ` followed by the private configuration key |
| `X-OpenAMS-Pairing` | Pairing ID from the same configuration |
| `X-Delivery-ID` | Stable per feed, 1–128 ASCII letters, digits, underscores, dots or hyphens, starting with a letter or digit |
| `X-File-Name` | Percent-encoded filename without a path |
| `X-File-SHA256` | Lowercase hex digest of the exact original |
| `X-Transaction-Count` | Optional positive count of up to seven digits for AL3, DAT or numbered files |

Verify the JSON fields `deliveryId`, `sha256`, `bytes`, `receivedAt` and
`replayed`. A first confirmation returns 201 and an exact retry returns 200
with `replayed` true. A timeout or 503 leaves the outcome uncertain. Retry
with the same ID, bytes, filename and count. Check 401 or 403 against the key,
pairing and issuer. Investigate a 422 digest mismatch at the source. Stop on
409 and inspect the receipt. A conflicting resend cannot replace the original.
Never assign a fresh ID just to bypass a conflict.

### Check expected deliveries

Download the template under **Check expected deliveries**. Use an independent
UTF-8 CSV of up to 200,000 bytes with 1–100 unique feed and delivery ID pairs.
Keep the columns `feed,delivery_id,file_name,sha256,bytes,transactions` in order.
Use the original filename and byte length. Leave the count blank for formats
other than AL3, DAT and numbered files. A missing expected count for a policy
file requires review.

Only feed and delivery IDs go to the workspace for lookup. The browser
compares the list with receipt metadata. Inspect missing, unconfirmed or
conflicting deliveries, count problems and mismatched names, digests or sizes.
Use **Look up delivery** to inspect a receipt and **Export results** to save
the comparison. Select the list again after a retry. This check covers only
listed deliveries and does not revalidate stored bytes or approve policy updates.

## Try it with fictional data

1. Use a test workspace. Public demos, hosted previews and fictional demo
   workspaces have the connector disabled. With local evaluation (`npm run dev`),
   select the local admin role in the ordinary workspace. A local pairing works
   only on the same machine. Remote use requires HTTPS.
2. From **Carrier files → Folder connector**, confirm the workspace name and
   server. On the receiving computer, use Node.js 24.22.1 or a later 24.x
   release. Select **Download connector**. It provides the standalone
   [script](../scripts/carrier-connector.mjs) from this build. No package
   install, administrator access or service registration is needed.
3. Choose **Create and download 90-day key** once. Store
   `openams-connector.json` beside `carrier-connector.mjs` where only the
   receiving user has access, outside synced folders, the pickup folder and
   any repository. Keep the filenames unchanged. Protect the browser download
   location too. If a key already exists, coordinate with its owner. Reconcile
   pending deliveries before replacing a key. Revoke a compromised key promptly.
4. Open PowerShell or a terminal in that private directory. Copy the displayed
   test command. The server and pairing identifier are public checks against
   a wrong configuration. The secret stays in the JSON file. Verify the
   server independently before running any command. In test mode, the script
   creates and stages one fictional DAT file in a temporary directory, checks
   the upload receipt, repeats the scan locally and removes its temporary state.
   It refuses a supplied folder. It does not scan your exports.
5. Select **Check receipt** and compare the 12 checksum characters against
   the terminal. Each key uses a different sample. Rerunning the command with
   the same key sends the same bytes, leaving one retained inbox entry with
   the first receipt time. The page checks the recorded source, name, length
   and digest for that key even if the entry is on an older page. This
   historical receipt does not report current connectivity. If the command
   failed or the receipt is missing, stop and verify the configuration,
   access and inbox before proceeding.
6. Open **Next step for completed exports** to try one marked fictional file.
   The generated pickup command keeps the server and pairing checks. Confirm
   every expected file arrived, then **Revoke key** when finished testing.
   Revoke does not delete stored originals.

For a recurring pilot, assign an operator to reconcile source deliveries
against inbox receipts and an exception owner to verify transaction outcomes.
Keep the incumbent receiver responsible for acknowledgements. Confirm a
supported export that survives an AMS change before relying on unattended
delivery. If only a manual copy is available, stay with file evaluation.
The connector does not create an export, schedule a background service or
notify you when an expected delivery never arrives.

## Folder operation

Use one process per dedicated, access-controlled pickup folder. Do not watch
a mailbox database, an active output directory or general Downloads folder.
A five-second stability check alone cannot distinguish a paused writer from
a completed file. Use `--once` alone only for a manual pass through already
completed copies. For scheduling, use `--once --require-ready` or omit
`--once` to poll until Ctrl+C. Both unattended modes require a matching
checksum marker before a new copy enters the queue.

After the exporting program reports success and closes its file, run
`--stage` once for that completed export. This local operation needs no key.
It preserves the original, creates a new file with the same name in the pickup
folder and writes a sibling `.ready` marker last. Both names must be unused.
The marker contains the file's lowercase SHA-256 in ASCII, optionally followed
by LF or CRLF. A marker identifies bytes. It cannot establish who supplied
them or whether the exporting program succeeded. Never generate markers by
periodically hashing an active directory.

Try this in the private directory from step 3 before revoking the test key.
Use the generated pickup command from the setup screen for the last line.
The legacy command below still works with a manually verified configuration.
On the command line, `--server` and `--pairing` must be supplied together.
They are required with `--test` and optional for an ordinary scan.

```powershell
$pickup = Join-Path $PWD ("ready-" + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $pickup | Out-Null
$finished = Join-Path $PWD ("fictional-" + [guid]::NewGuid().ToString() + ".001")
Set-Content -LiteralPath $finished -Value "Fictional completed batch"
node .\carrier-connector.mjs --stage $finished --folder $pickup
node .\carrier-connector.mjs --config .\openams-connector.json --folder $pickup --once --require-ready
```

Expect one confirmation. A repeat should report one known file. A missing,
invalid or stale marker defers a new file. If staging was interrupted, keep
the original and reconcile any partial copy before trying a fresh path.
Confirmed or queued bytes never depend on the continued presence of a marker.

**Upgrade** — Continuous pickup now requires markers. Manual and marked
scans use separate queues. Before switching, finish or reconcile pending work
under the previous mode. An older unmarked queue is accessible with the
original key, folder and server using a manual `--once` pass. That pass also
reads other eligible files, so verify all copies are complete first.

- The scan is nonrecursive. It accepts regular files of 1 byte through 20 MiB
  ending in .al3, .dat, .xml, .pdf or three digits such as .001. Files ending
  in .changes.csv have a 200,000-byte limit. Other CSV files are skipped. Extension
  checks do not establish format or safety. Dot-prefixed names, symlinks,
  subdirectories and other extensions are skipped. Avoid hard links and
  filenames longer than 200 characters.
- Each pass checks for stable files, then sends pending copies. The normal
  pause between passes is 25 seconds, increasing to 60 seconds on errors.
  `confirmed` counts matching SHA-256 and byte-count receipts. `known` includes
  files already queued. `deferred` includes changing files, empty files and
  files that would exceed the roughly 256 MiB pending budget. Check `pending`,
  `errors` and `status` as well. A one-shot pass exits nonzero for incomplete work.
- If a running connector loses its pickup directory, `sourceUnavailable`
  and an error flag the affected pass. It can still send previously queued
  copies. Pickup resumes when the original directory returns. A replacement
  with a different filesystem identity is ignored. If the identity changed
  permanently, verify the source before restarting. The directory must exist
  at startup. Use a private directory on a trusted filesystem with stable
  file identifiers. This check cannot secure an adversary-controlled path.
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
- One folder upload key is permitted per agency. Direct feeds have separate
  upload keys. The server stores each key's hash,
  issuer and expiry. Only the machine upload route accepts it. Local backups
  preserve and verify originals and omit grants. Pair again after restoring.
  For hosted recovery, include tenant metadata and document objects, exclude
  or invalidate restored grants, and reconcile exports since the snapshot.


## Parallel pilot

Keep a single authorized receiver while comparing deliveries. Start with
fictional exports in an isolated workspace. Use completed copies only, and
keep a separate delivery log. Compare filenames, digests, transaction counts,
unmatched numbers, repeated deliveries and revisions with the expected batch.
A repeated digest creates just one inbox entry, so counting entries alone
cannot reconcile a batch. Verify the agency can retain its receiver, download
configuration, file access and completion signal independently after a switch.
Do not retire the existing process on the strength of a file receipt.
