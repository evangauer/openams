# Reconcile a migration

Administrators and managers can use **Settings → Migration reconciliation** or **Reports → Migration reconciliation**. Comparing files is read-only. The browser compares local files with the records loaded in this tab. Refresh first if another person has been working in the agency.

## Compare what was saved

1. Keep the source name and the mapped files from [CSV preparation](../skills/migrate-book/SKILL.md). Check source counts and base premium against independent totals from the previous system. A file that omitted a client cannot prove the client was migrated.
2. Import each file through **Settings → Import agency records**, as described in [bring in a whole file](#bring-in-a-whole-file). When the import finishes, check **Saved record comparison**. This also appears when every row of a file is already present. It uses the chosen column mapping. A retry preserves existing data, so a matched ID can still have changed fields. Rows you left out appear as missing. A row that repeats another, or that could not be read, is not in the comparison.
3. For a full comparison, choose the same import source and select the complete files for each type together. Use `accounts.csv`, `policies.csv`, `contacts.csv`, `exposures.csv`, `notes.csv` and `tasks.csv` with template headers. Numbered files like `accounts.batch-001.csv` also work. Avoid selecting both the full file and its batches. The comparison accepts up to 50,000 rows and 50 MB combined. The workspace stops loading above 10,000 records per type.
4. Review missing rows, differences, ambiguous identities and records outside the files. A different policy term may appear as a missing row and a saved term outside the files. The report compares only the selected types. Archived accounts are flagged. Other archived records are absent from the working book. Resolve these through record history before retrying.
5. **Open record** shows the saved item. Check the original and the row number before editing. **Export CSV** includes the entire selection, including rows beyond the first page. Keep the export with agency records. It includes identifiers, file names, differences and premiums in cents. It omits note bodies, attachment storage paths and source contact fields.

The source name is case-insensitive. Account and related record IDs are case-sensitive. A term uses the account, carrier, policy number and effective date. The comparison checks record links and mapped fields, including the import defaults for omitted columns. All policy terms and documents on the selected source’s accounts count toward the corresponding saved totals, including later additions. Review individual differences even when the premium difference is zero. Premium excludes taxes and fees.

## Bring in a whole file

Choose the full list for each record type, up to 50,000 rows and 50 MB. It can have commas, semicolons or tabs between its columns. Each row needs as many columns as the header. Keep the final separator when the last cell is empty. Your browser reads it, and nothing is saved before you choose **Import**.

- **A plain client list** is enough. It needs a column with each client's name, or one for the first name and one for the last. If it has no ID column, each client gets an ID made from their name and ZIP, such as `example bakery 43215`, so importing the list again adds nobody twice.
- **The same client twice in one list** is listed with the rows that need attention. In a list without IDs, two rows with one name are the same client when they share a ZIP or when one of them has no ZIP. A shared phone number or email does not identify a client. If they are two clients after all, add the second by hand before you import policies, or theirs go to the first. If one ID names different clients in the same list, correct every row with that ID before importing them.
- **Clients you already have from this source** are matched by ID, or by name and ZIP when the list has none. The same name with another ZIP or from another source comes in as a new client. The screen flags new clients with the same name as an existing or archived client. If a client ends up here twice, join the two under **Details** on the client's page. An archived one has to be restored first.
- **When a list gains IDs**, check any client whose name and ZIP already match a client from that source under a different ID. Use the external record ID in **Edit account** if they are the same client. Add a different client by hand. When a list loses its IDs, use the client's current name, legal name or DBA. After a rename, update the file or supply the saved ID. Restore archived clients before using them.
- **Policies and other records** can name their client instead of giving an ID. The name has to match one client from the same source, by name, legal name or DBA. Capitals, accents and punctuation don't matter. A name that two clients in the agency share is listed with the rows that need attention, also when one of them is archived. Don't rename one of the two to get past that, or the other gets every policy with the name. Give each row the right client's ID instead. A name that matches nobody from this source is listed too: a client who was added by hand has to be imported too, and the two joined.
- **An ID on a policy or related row** has to match an active client from that source. If the row also names the client, use their current name, legal name or DBA. A supplied ID can distinguish clients who share a name. Similar words alone do not count as a match. OpenAMS checks the name again before saving. If someone edits the client list during that check, refresh and validate again.
- **After joining clients**, records keep their original client IDs. If a name matches more than one ID from the source, include the original client ID in the file so a retry can find the same record. If the import finds that term under a joined account, check the existing term and use its original ID to replay the row. A matching exposure with different values also needs review. Give distinct exposures their own IDs.
- **Client or prospect, person or business** is asked once if the list doesn't say. The answer is used for the rows that leave it blank. Words like Personal, Commercial, LLC, Lead and Former are understood. In a list with a row for each policy, Status is the policy's and not the client's.
- **Where this list is from** is the source name, and how a policy finds its client. Choose it for each file, because two systems can both have a client 1001 or a Sam Example, and a file doesn't show whose they are. Choose **Another system** for one you haven't had a list from, and give it a name that isn't in the menu yet. The first list you import is named after its file until you change it.
- **Dates and amounts** can stay as the previous system wrote them. When dates look like `3/4/2026`, choose whether the month or the day comes first. The screen shows one of the file's own dates in words. Dollar signs, thousands separators, a percent sign on the commission rate and a midnight after a date are read. A note can give only the day it was written, and a ZIP that lost its first zero in a spreadsheet gets it back. Two-digit years are refused. Times without a zone use UTC and keep their seconds. Dates alone and spreadsheet midnight placeholders use noon UTC.
- **Notes and tasks without IDs** use the linked policy number, carrier and effective date when present. This keeps otherwise identical follow-ups on two policies separate.
- **Commission rates** that are all below 1 are read as fractions, so `0.15` is 15%. The screen shows one of the file's own rates and lets you choose percentages instead.
- **Rows that need attention** are grouped by reason with their row numbers, counting the header as row 1. A total or a page number under a list is one of them. One bad row never stops the check of the others. **Download these rows** gives you those rows with your own columns and what to fix in each. Correct that file and import it like any other.
- **Leaving rows out** is your choice. Until you tick it, nothing can be imported while a row has a problem. The screen names each client left out when one client has the same name, because a policy that gives only the name would go to that one.
- **The import** is sent in parts of up to 250 rows and saved in sets of up to 50. If one row of a set is refused, the others are saved and that row is listed. If the server is busy or an answer is lost, the same part is sent again and saved rows are kept.
- **Stop** ends the import after the current part. **Continue import** finishes it. If the page is closed on the way, choose the same file and source name again. Rows already saved are reported as present.

Each record has its own history entry with its row number in the file.

The automated fictional rehearsal loads 1,200 clients and 5,000 terms from two files written the way an older system writes them. It leaves out seven unusable rows, loses answers, stops and continues, corrects the rows left out and accepts the terms. A second rehearsal imports a client list without IDs and its policies by client name, then imports them again and adds nothing. Run both from a built checkout with `node --import tsx --test scripts/first-load.test.mjs`. It also runs during `npm run check`.

## Check ownership and files

- Account and task files flag missing or inactive service and open-task owners. Draft terms need issuance review, one at a time or [together](#accept-imported-terms). These follow-ups can appear even when imported values match.
- An accounts file can name each account's team in the optional `service_owner_email` and `producer_email` columns, and a policies file can name each term's producer in `producer_email`. Use the email each person signs in to OpenAMS with. The dry run refuses a row whose email matches no active team member who can work on accounts, without repeating the address. A blank cell assigns nobody. The comparison flags a saved owner or producer that differs from the file.
- To check owners without putting them in the import, download the optional **owners.csv** template. Supply the account external ID, expected active service owner email and optional producer email. Use the team’s OpenAMS emails. A blank producer skips that comparison. The file never assigns staff.
- Download the optional **documents.csv** template. Supply the account external ID, file name, original byte count and SHA-256. Include all three policy fields for a term file or leave them blank for an account file. Multiple records with the same name and link need manual review. This check compares metadata only. It neither uploads nor retrieves file contents.
- Without these inventories, the report cannot confirm the expected assignees or document set. An empty review list does not approve a cutover.

## Accept imported terms

Imported terms are drafts. A manager or administrator can record issuance for many of them at once from a comparison, instead of opening each policy.

1. Finish the import of the policy file, or choose the import source here and select the complete files, as above. To come back to a file with its own column names, choose it again in **Import agency records** and validate it. **Accept imported terms** counts the draft terms that agree with their source rows in every mapped field and raise no other check, with their base premium.
2. Compare that count and premium with the previous system's own totals. The comparison proves the terms match the files. It cannot prove the files were complete, or that the previous system showed each term as issued. Leave out of the files, or accept by hand, any term that was quoted or never issued.
3. Choose **Review and accept**, enter a note saying how you confirmed the terms, and confirm. The note is saved in each policy's history.

OpenAMS checks that the reviewed client has not changed and that any name used without an ID still identifies that client. If a name-only match has become ambiguous, review the file with the correct client ID. Terms are saved in sets of up to 50. A set is saved whole or not at all, so a term someone changed in the meantime stops its set and every later set, and earlier sets stay saved. Refresh, compare again and continue. Each term keeps its import reference as the evidence of issuance, and expected commission is created as it is when a term is issued by hand. Nothing is sent to a carrier or a client.

A draft that differs from its source row, sits outside the selected files, was added by hand or has an owner question is never accepted this way. Choose **Draft terms** in the review list and open each one. Staff cannot accept terms together.

The automated fictional rehearsal imports 40 accounts and 500 terms from CSV with owner emails, accepts 499 in ten sets and checks the commissions and history. Run it from a built checkout with `node --import tsx --test scripts/bulk-acceptance.test.mjs`. It also runs during `npm run check`.

## Check an export and rehearse recovery

Expand **Verify an agency JSON export**. Download the agency export and select it in the same workspace. The check compares full saved records by type and ID across the six migration types and document metadata. It includes archived accounts and omits other archived records. It rejects another workspace’s export and duplicate record IDs. If there are differences, choose **Download IDs and revisions** to locate the affected records without exporting their contents. Refresh and repeat during a quiet period if changes were in progress. This comparison covers the agency across all sources and does not verify financial records or original file contents.

The JSON export is not a backup. For local deployments, rehearse backup and recovery in a new directory and verify original files before switching workflows. Run these commands with a local test agency and two unused destinations outside the source directory.

```sh
npm run backup -- create "$TEST_AGENCY" "$NEW_BACKUP"
npm run backup -- verify "$NEW_BACKUP"
npm run backup -- restore "$NEW_BACKUP" "$NEW_RESTORE"
```

The automated fictional rehearsal uses temporary SQLite directories, retries all six sample files, checks the HTTP export, restores a document and verifies that changing backup bytes fails validation. Run it from a built checkout with `node --import tsx --test scripts/migration-recovery.test.mjs`. It also runs during `npm run check`.
