# Large agencies

Notes, filed email, documents, reminders and market activity build up for as long as an
agency works. OpenAMS calls these an agency's **history**. No screen loads all of it.

## What loads when

| Records | When they load |
| --- | --- |
| Accounts, policies, renewals, tasks, opportunities, service work, billing | All of them when the workspace opens, with no ceiling. Queues, reports and pickers total them. |
| Notes, email, documents and reminders of one account | When a screen needs that account. The screen waits for the complete set. |
| Notes, filed email and documents across the agency | 50 at a time, newest first, with search on the server. |
| Notes, email and documents a migration check compares | In full, for that check only. |

A count or total is never shown from part of a set. A paged list says "Newest 50" while
there are more, and **Export all matching** reads every match before it writes the file.

Accounts, contacts and carriers open from A to Z. Tasks, renewals, service work and
policies open with the next date first and finished ones last. Everything else opens
newest first. **Export view** keeps the order on screen.

## Search

Agency-wide search matches the beginnings of words: `roof` finds "Roofing", and every
word typed must match. Words of one or two letters match whole words only. It covers a
note's text, an email's subject, people and body, a document's name and description, and
the text inside files and, where recognition is on, scans and photos.

A phone or policy number is found with or without its dashes: `6145550164` finds
"(614) 555-0164", `77001234` finds "7700-1234", and `DEMO-GL-1042` finds "DEMOGL1042". Ten
digits typed together are taken as a phone number, so type a policy number of ten digits
with its dashes. Short groups work too. For example, `12345678` finds `12-34-56-78`.
Including the dashes can narrow the search faster in a large book.

The account directory uses it too, so searching for something said in a note finds the
account. When there are more than 200 matches of a type it uses the newest and says so.

**Notes & email** (under Tools) searches everything written down or filed across every
account. Each result shows the passage that matched, with the words marked, and who wrote
it or who the email was between. A search carries over from notes to filed email. The
marking uses the same rules as the search (`packages/contracts/src/search.ts`). An email
can match on a person who was only copied; the result then says so.

Search inside one account still matches any part of a word.

## Text inside files

Every file filed on an account is read for search, however it arrived: uploaded, attached
to an email, sent through the portal, or produced by OpenAMS. A result shows the passage
that matched and where it is: the page of a PDF, or the sheet of an Excel file.

- **PDF.** The text of each page, and what was typed into a fillable form.
- **Word** (DOCX). The text, tables, text boxes, headers, footers, footnotes and comments.
  Deleted text in tracked changes is left out.
- **Excel** (XLSX). Every sheet, hidden ones included, with notes on cells. Dates and
  amounts are searched the way the sheet usually shows them: `3/1/2026`, `$4,815.20`. A formula
  is searched by its last saved result.
- **Text and CSV.** In UTF-8, UTF-16 or the older Windows encoding.
- **Email** (EML). Subject, people, message and the names of attachments. Filing an email
  also files its supported attachments as documents, which are read themselves. Those
  inside an email that was only uploaded as a document are not.
- **JPEG, PNG and HEIC.** Recognized like a [scan](#scans).

Pictures inside Word and Excel files are not read. A file holding nothing else is
reported as having no text. ZIP market packets are found by name only.

- **When.** Locally, within seconds. On Firebase, in the scheduled reminder run, so a new
  file is searchable after the next one (every 15 minutes in the documented setup).
  Until then the file is found by its name.
- **What a search missed.** Every document search says how many files are still to be read,
  how many scans and photos are still to be recognized, and how many can't be searched fully: pages
  nothing could be read from, password-protected or damaged files, and very long ones. Photos in which no words
  were made out, such as one of a roof, are counted separately. A file's text is kept up to 500,000 bytes, roughly 150
  dense pages. A result says how many of its pages have searchable text.
- **Where it is kept.** Beside the document's record in the agency's own database, never
  in the record, its history or an export. It can always be read again from the file. The
  same roles that can read documents can search their text. Nothing is sent to another
  service.
- **Safety.** Files are untrusted. Each is read in its own worker with a memory limit and
  30 seconds, checked against its recorded fingerprint first. A file that fails for a
  passing reason is tried four times. What an Office file unpacks to is counted while it
  is unpacked, so a small file can't fill the server's memory.

### iPhone photos

An iPhone saves photos as HEIC, which Windows and many carriers can't open. A HEIC photo is
filed exactly as it was taken. **Download as JPEG**, on the document's page and in the client portal, makes a copy at
up to 6,000 pixels a side, without hidden details such as where the photo was taken. Colors
can differ slightly. The copy isn't saved. A [market packet](opportunities.md) includes one by
itself, and an [email](outgoing-email.md) carries a smaller one, up to 2,400 pixels a side.
An iPhone or iPad uploading from its browser sends a JPEG by itself.

The photo is opened on the server by [libheif](https://github.com/strukturag/libheif)
(LGPL-3.0), one at a time, in a process of its own. A 12-megapixel photo takes about 340 MB
of memory for a few seconds, one of 24 about 550 MB and one of 48 up to 800 MB. When a container has less than
that free the copy is refused, with the original still there to download.

### Scans

A scan is a picture, so its text has to be recognized. OpenAMS does this on the same
server that runs it, with [Tesseract](https://github.com/tesseract-ocr/tesseract). The
engine and its English data are installed with OpenAMS: no page leaves the server and
nothing is downloaded while it runs.

- **Which pages.** Pages without text, and pages that are mostly a picture with only a
  line or two of text, such as a signing service's stamp. Sideways and upside-down pages
  are turned. Blank pages count as read. The usual scanner formats work (JPEG, JPEG 2000,
  fax-style CCITT and JBIG2), up to legal size at 600 dpi. Larger pictures are reported as
  unreadable.
- **Photos.** A JPEG, PNG or iPhone HEIC is treated as one scanned page: a phone picture of a signed
  form, or a screenshot. Shadows, a page held at an angle, a sideways phone and small
  pictures sent by text are handled. Pictures over 50 million pixels are reported as
  unreadable without being opened.
- **How good it is.** Clear scans read well. Faint, small or fax-quality ones can have
  wrong letters or numbers. A result found this way says so: check the page before relying
  on a number. A page the engine isn't confident about is reported as unreadable, not
  guessed at.
- **Turning it on.** Local evaluation has it on; `AMS_SCAN_TEXT=0` turns it off. A Firebase
  deployment has it off until `AMS_SCAN_TEXT=1`. It uses up to about 600 MB of memory while
  it runs. The release image peaked at 840 MB with nobody using it, so give the service
  2 GiB. Hosted previews and the public demo never use it.
  While it is off, scans and photos are counted as files that can't be searched fully.
- **How fast.** About two seconds a page on a current laptop. A photo without any words
  can take up to 15, because it is tried each way round. In a Linux container limited
  to one CPU, dense pages took 3 to 13 seconds. The scheduled run spends what is left of its 150 seconds on it, one file at a
  time per agency, and a long scan continues in the next run. For a large backlog, run
  `scripts/read-documents.mjs` with `--scans` from another computer.
- **Safety.** Each file is recognized in its own low-priority process that gets none of the
  server's settings and is ended afterwards. A page that takes over a minute or stops the
  engine twice is left out.

## Storage indexes

SQLite (local evaluation) builds its indexes when it opens an existing file. The first
start after an upgrade takes longer for a large file. It has no index of words: a search
for common words is immediate, but one for a word few records contain reads the text and
can take a few seconds among 100,000 notes.

Policies are found by number, by the term they renew, by the day they expire and by their
scheduled endorsements, and a policy's own changes by the policy. Checking a carrier file
and opening the day's [renewals](opportunities.md#renewals-that-open-by-themselves) take
the same time in a book of any size.

Firestore keeps `accountId`, `recentAt`, `status`, `words` and `links` beside each record, and
`accounts` and `records` beside each change-log entry. A document also has the words of its file
(`textWords`), with the text itself in `document_text`. They only narrow a query. The stored record is
still what is returned and checked. Deploy
`apps/api/src/firebase/firestore.indexes.json` **before** the new API release.

An agency created on this release is indexed from its first change. An agency from an
earlier release keeps working by scanning: complete, but slow for a large history, and
lists are not in date order. An agency indexed before `links` and `records` were added keeps
its indexed lists, but reads every policy and change-log entry to check a carrier file.
An agency indexed before account names were added to `links` keeps its policy and history
indexes, but checks all accounts when matching an import by name. The steps below update
the indexes.

1. Deploy the indexes and wait until they are built.
2. Release the API everywhere. An older process still running would save records without
   the fields.
3. From the built distribution, under a maintenance identity, run
   `node scripts/index-records.mjs PROJECT DATABASE AGENCY`.

4. Files filed earlier are now waiting to be read. The scheduled run works through them. To
   finish a large backlog sooner, run
   `node scripts/read-documents.mjs PROJECT DATABASE BUCKET AGENCY [--scans]`.

It can run while people work, and can be repeated. Indexed reads stay off until it
finishes. **After rolling back to a release without these fields and then upgrading
again, run it again**: records saved in between lack them, and an indexed list would
leave them out.

## Export

**Export agency records** streams every record, so its size is not limited by the
server's memory. If it fails part-way the download fails; it never ends as a shorter file
that looks complete. The web server allows ten minutes for it.

## Current limits

- Imports look up earlier records by import key, policy number and account name. The
  account name index includes legal names, trade names and the original name used to
  generate an import ID. One file can hold 50,000 rows and 50 MB.
- Working records are held in the browser. Opening time grows with them, not with history.
- Notes, filed email and documents are searched separately, one tab each.
- A text of more than about 500,000 bytes or 15,000 different words is searched only up to
  there. A long Excel list can reach that, and its result says so.
- Scans are recognized in English only. Handwriting is not recognized.
- Access keys' `query` filter matches any text by scanning, 1,000 records per call.
