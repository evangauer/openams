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

## Search

Agency-wide search matches the beginnings of words: `roof` finds "Roofing", and every
word typed must match. Words of one or two letters match whole words only. It covers a
note's text, an email's subject, people and body, and a document's name and description.
The account directory uses it too, so searching for something said in a note finds the
account. When there are more than 200 matches of a type it uses the newest and says so.

**Notes & email** (under Tools) searches everything written down or filed across every
account. Each result shows the passage that matched, with the words marked, and who wrote
it or who the email was between. A search carries over from notes to filed email. The
marking uses the same rules as the search (`packages/contracts/src/search.ts`). An email
can match on a person who was only copied; the result then says so.

Search inside one account still matches any part of a word.

## Storage indexes

SQLite (local evaluation) builds its indexes when it opens an existing file. The first
start after an upgrade takes longer for a large file. It has no index of words: a search
for common words is immediate, but one for a word few records contain reads the text and
can take a few seconds among 100,000 notes.

Firestore keeps `accountId`, `recentAt`, `status` and `words` beside each record, and
`accounts` beside each change-log entry. They only narrow a query. The stored record is
still what is returned and checked. Deploy
`apps/api/src/firebase/firestore.indexes.json` **before** the new API release.

An agency created on this release is indexed from its first change. An agency from an
earlier release keeps working by scanning: complete, but slow for a large history, and
lists are not in date order. To index it:

1. Deploy the indexes and wait until they are built.
2. Release the API everywhere. An older process still running would save records without
   the fields.
3. From the built distribution, under a maintenance identity, run
   `node scripts/index-records.mjs PROJECT DATABASE AGENCY`.

It can run while people work, and can be repeated. Indexed reads stay off until it
finishes. **After rolling back to a release without these fields and then upgrading
again, run it again**: records saved in between lack them, and an indexed list would
leave them out.

## Export

**Export agency records** streams every record, so its size is not limited by the
server's memory. If it fails part-way the download fails; it never ends as a shorter file
that looks complete. The web server allows ten minutes for it.

## Current limits

- An import reads all accounts, and all policy terms when it links to them, up to 250,000
  of each. Earlier notes, tasks, contacts and exposures are found by their import key.
- Working records are held in the browser. Opening time grows with them, not with history.
- Notes and filed email are searched separately, one tab each. Attached files are not read:
  a document is found by its name and description.
- Access keys' `query` filter matches any text by scanning, 1,000 records per call.
