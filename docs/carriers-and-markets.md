# Carriers and markets

**Tools → Carriers & markets** is the agency's directory of the carriers, wholesalers
and MGAs it places business with: who to contact, where submissions go, what each one
writes and what it pays. Enter a market once and the team sees the same details
wherever its name appears.

The directory is reference information. OpenAMS does not send a submission, contact a
carrier or open a portal session from it. An email address opens your own mail
program, and a portal address opens in a new tab.

## What an entry holds

| Section | Fields |
| --- | --- |
| Name | Name, type (carrier, wholesaler, or MGA or program), other names, NAIC number, your agency or producer code, and the lines it writes |
| Submissions | Submission email, portal address, and notes on how it wants to receive business |
| Contacts | Underwriters, marketing representatives and others: name, role, email, phone and a note. Up to 30 |
| Commission | New and renewal percentages, and notes on exceptions |
| General | Main phone, website and notes |

Only the name is required.

## Add an entry

1. Open **Tools → Carriers & markets** and choose **Add carrier or market**.
2. Enter the name as it appears on your policies, then anything else you know.
3. Choose **Save**.

If your book already names carriers that have no entry, they are listed under **On
your records, not in the directory** with the number of active terms and open
submissions on each. A market you have only planned is listed too, and counts as a
submission once you record that it was sent. Choose **Add to directory** to start an
entry from that name.

Use the filter and the search box to find an entry by name, other name, line, agency
code or contact.

## Names and other names

OpenAMS matches an entry to your records by name. Capitals, punctuation and extra
spaces do not matter: "Lakeshore Mutual Ins. Co." and "lakeshore mutual ins co" are the
same name. Nothing else is assumed: "Lakeshore Mutual" and "Lakeshore Mutual Insurance
Company" are different names until you say otherwise.

List every spelling that appears on your policies, imports and carrier files under
**Other names**, one per line. Policies and submissions are matched as soon as the
entry is saved; no record has to be edited.

- A name belongs to one entry at a time. Saving a name that another entry already
  uses is refused, and the message names that entry.
- To move a name, remove it from the first entry, save, then add it to the second.
- When you rename an entry, the old name is added to **Other names** so existing
  records still match. Remove it there if the old name should no longer apply.

Changing an entry never rewrites the carrier recorded on a policy or a submission.

## Where the directory appears

- **Market submissions.** The carrier or market field on an opportunity suggests
  directory names as you type. Under the name, the row shows the entry's type, your
  agency code, the submission email, the portal and the first two contacts, or says
  that the name is not in the directory. You can still type any name.
- **Market follow-ups.** The same details appear beside the market you are following
  up with.
- **Policies.** The carrier field on a policy suggests directory names.
- **Pipeline report.** **By carrier** groups each entry's names into one row under
  the entry's name and marks wholesalers and MGAs. Names with no entry stay as
  separate rows. See [Report on results by period](opportunities.md#report-on-results-by-period).
- **The directory itself.** Each row shows the active terms and premium placed with
  that market today and the submissions still open with it.

## Commission

The commission percentages record the agency's usual terms with a market so the team
can see them when choosing where to place business. They are reference only. Each
policy keeps its own commission rate, and statements are reconciled against the
policy, not the directory.

## Who can change what

| Role | Can do |
| --- | --- |
| Administrator, manager | Add and change entries, set commission terms, archive and restore |
| Member | Add and change entries, including contacts and submission details. Cannot change commission terms |
| Accountant, viewer | Read the directory |

Every change is recorded in the entry's history with the person and the time.

## Archive and restore

A manager or administrator can archive an entry the agency no longer uses, with a
reason. An archived entry leaves the directory, the suggestions and the report
grouping, and its names become free for another entry. Policies and submissions that
name it are unchanged.

Archived entries are listed at the bottom of the directory for managers. **Restore**
brings one back with its names. If another entry has taken one of those names since,
the restore is refused until that name is removed from the other entry.

## Through an access key

An [access key](access-keys.md) can read the directory with `list_records` and
`get_record` (record type `carriers`), and `pipeline_report` uses it to group
carriers. A key cannot add or change entries.

## Try it in the fictional demo

The demo book has five fictional entries. Open **Tools → Carriers & markets**, then
open **Tools → Opportunities → Taproom expansion** and look under each market's name.
Two carriers on the demo's policies are left out of the directory on purpose, so the
**not in the directory** list has something to show.
