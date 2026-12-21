# Reconcile a migration

Administrators and managers can use **Settings → Migration reconciliation** or **Reports → Migration reconciliation**. Comparing files is read-only. The browser compares local files with the records loaded in this tab. Refresh first if another person has been working in the agency.

## Compare what was saved

1. Keep the source name and the mapped files from [CSV preparation](../skills/migrate-book/SKILL.md). Check source counts and base premium against independent totals from the previous system. A file that omitted a client cannot prove the client was migrated.
2. Import reviewed batches through **Settings → Import agency records**. After a save, check **Saved record comparison**. This also appears when a valid batch is entirely made up of existing records. It uses the chosen column mapping. A retry preserves existing data, so a matched ID can still have changed fields.
3. For a full comparison, choose the same import source and select the complete files for each type together. Use `accounts.csv`, `policies.csv`, `contacts.csv`, `exposures.csv`, `notes.csv` and `tasks.csv` with template headers. Numbered files like `accounts.batch-001.csv` also work. Avoid selecting both the full file and its batches. The comparison accepts up to 50,000 rows and 50 MB combined. The workspace stops loading above 10,000 records per type. Import batch limits still apply separately.
4. Review missing rows, differences, ambiguous identities and records outside the files. A different policy term may appear as a missing row and a saved term outside the files. The report compares only the selected types. Archived accounts are flagged. Other archived records are absent from the working book. Resolve these through record history before retrying.
5. **Open record** shows the saved item. Check the original and the row number before editing. **Export CSV** includes the entire selection, including rows beyond the first page. Keep the export with agency records. It includes identifiers, file names, differences and premiums in cents. It omits note bodies, attachment storage paths and source contact fields.

The source name is case-insensitive. Account and related record IDs are case-sensitive. A term uses the account, carrier, policy number and effective date. The comparison checks record links and mapped fields, including the import defaults for omitted columns. All policy terms and documents on the selected source’s accounts count toward the corresponding saved totals, including later additions. Review individual differences even when the premium difference is zero. Premium excludes taxes and fees.

## Check ownership and files

- Account and task files flag missing or inactive service and open-task owners. Draft terms need issuance review, one at a time or [together](#accept-imported-terms). These follow-ups can appear even when imported values match.
- An accounts file can name each account's team in the optional `service_owner_email` and `producer_email` columns, and a policies file can name each term's producer in `producer_email`. Use the email each person signs in to OpenAMS with. The dry run refuses a row whose email matches no active team member who can work on accounts, without repeating the address. A blank cell assigns nobody. The comparison flags a saved owner or producer that differs from the file.
- To check owners without putting them in the import, download the optional **owners.csv** template. Supply the account external ID, expected active service owner email and optional producer email. Use the team’s OpenAMS emails. A blank producer skips that comparison. The file never assigns staff.
- Download the optional **documents.csv** template. Supply the account external ID, file name, original byte count and SHA-256. Include all three policy fields for a term file or leave them blank for an account file. Multiple records with the same name and link need manual review. This check compares metadata only. It neither uploads nor retrieves file contents.
- Without these inventories, the report cannot confirm the expected assignees or document set. An empty review list does not approve a cutover.

## Accept imported terms

Imported terms are drafts. A manager or administrator can record issuance for many of them at once from a full comparison, instead of opening each policy.

1. Choose the import source and select the complete files, as above. **Accept imported terms** counts the draft terms that agree with their source rows in every mapped field and raise no other check, with their base premium.
2. Compare that count and premium with the previous system's own totals. The comparison proves the terms match the files. It cannot prove the files were complete, or that the previous system showed each term as issued. Leave out of the files, or accept by hand, any term that was quoted or never issued.
3. Choose **Review and accept**, enter a note saying how you confirmed the terms, and confirm. The note is saved in each policy's history.

Terms are saved in sets of up to 50. A set is saved whole or not at all, so a term someone changed in the meantime stops its set and every later set, and earlier sets stay saved. Refresh, compare again and continue. Each term keeps its import reference as the evidence of issuance, and expected commission is created as it is when a term is issued by hand. Nothing is sent to a carrier or a client.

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
