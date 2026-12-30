# OpenAMS import CSV contracts

These are the files OpenAMS accepts under **Import agency records**. The headers and
parsing rules live in `packages/contracts/src/import-csv.ts` (re-exported by
`apps/web/src/features/agency/import-csv.ts`), the row rules come from
`apps/api/src/import.ts`, and the field limits from `packages/contracts/src/index.ts`.
If this page and the code disagree, the code is right.

This is the strict format, which the offline check, access keys and the migration report
need. The import screen also reads a plain list with its own column names and no IDs; see
"Bring in a whole file" in `docs/migration-reconciliation.md`.

Fictional samples for every kind are in `apps/web/public/samples/`. All examples below
are made up.

## Rules for every file

| Rule | Detail |
| --- | --- |
| Kinds | `accounts`, `policies`, `contacts`, `exposures`, `notes`, `tasks`, one kind per file |
| Order | `accounts` → `policies` → `contacts`, `exposures`, `notes`, `tasks` |
| Header row | Required, first row. Names are matched after lowercasing. |
| Columns | Any order. Optional columns may be left out. An unknown or repeated column refuses the whole file. |
| Rows | 1 to 50,000 data rows per file, on the web and in `npm run check:import`. Blank lines are skipped. |
| Size | At most 50 MB per file |
| Row width | Every row has exactly as many fields as the header |
| Quoting | Quote a cell that contains a comma, a double quote or a line break. Write a double quote inside a quoted cell as `""`. A quote in the middle of an unquoted cell is an error. |
| Whitespace | Leading and trailing spaces are trimmed from every cell |
| Encoding | UTF-8. A byte-order mark and Windows line endings are accepted. |
| Country | Addresses are stored with country `US`. There is no country column. |
| Source name | Typed in the form (or `--source`), 1 to 80 characters. Use the same one for every file. |

Common formats:

| Value | Format | Example |
| --- | --- | --- |
| Date | `YYYY-MM-DD`, a real calendar date | `2026-01-01` |
| Timestamp | ISO 8601 in UTC ending in `Z` | `2025-01-10T15:00:00Z` |
| Money | Plain decimal, at most two decimal places, no `$` or `,` | `12500` or `12500.50` |
| Percent | Plain decimal, at most two decimal places, no `%` | `15` or `12.5` |
| Boolean | `true` or `false`, any case | `true` |
| State | Two letters at most | `OH` |
| ZIP | Up to 20 characters | `43215` |
| Phone | Up to 40 characters, stored as written | `555-0100` |
| Short text | Up to 500 characters | |

`source_created_at` also accepts a timestamp with an offset such as
`2025-01-10T10:00:00-05:00`. `occurred_at` on notes does not: it must end in `Z`. Writing
every timestamp in UTC with `Z` avoids the difference.

## How rows are matched

| Kind | Identity | If it already exists |
| --- | --- | --- |
| `accounts` | source name + `external_id` | Reported as existing; the current record is kept |
| `policies` | account + `carrier` + `policy_number` + `effective_date` (carrier and number compared without regard to case) | Reported as existing; kept |
| `contacts`, `exposures`, `notes`, `tasks` | source name + `external_id`, within that kind | Reported as existing; kept, with its original attribution |

Other matching rules:

- A related row's `account_external_id` must name an account already imported from the
  same source and not archived.
- An `external_id` may appear once per file. A policy term may appear once per file.
- A related row whose `external_id` already belongs to a different account is an error.
- An import never updates an existing record.
- One invalid row blocks the whole file: correct every error before importing.

## accounts

```csv
external_id,name,legal_name,dba,type,status,industry,naics,email,phone,website,address,city,state,zip,service_owner_email,producer_email
example-001,Example Manufacturing,Example Manufacturing LLC,,business,active,Manufacturing,332710,office@example.test,555-0100,,100 Example Way,Columbus,OH,43215,,
```

| Column | Required | Format and rules |
| --- | --- | --- |
| `external_id` | yes | The previous system's stable ID for the account, up to 500 characters. Unique in the file. |
| `name` | yes | 1 to 500 characters |
| `legal_name` | no | Up to 500 characters |
| `dba` | no | Up to 500 characters |
| `type` | no | `person` or `business`. Blank means `business`. The column can be left out. |
| `status` | no | `active`, `inactive` or `prospect`. Blank means `prospect`. `archived` is refused. |
| `industry` | no | Up to 500 characters |
| `naics` | no | Up to 10 characters |
| `email` | no | A valid address, up to 254 characters, or blank |
| `phone` | no | Up to 40 characters |
| `website` | no | A full URL such as `https://manufacturing.example`, up to 500 characters, or blank |
| `address` | no | Street line, up to 500 characters |
| `city` | no | Up to 500 characters |
| `state` | no | Up to 2 characters |
| `zip` | no | Up to 20 characters |
| `service_owner_email` | no | The email an active team member signs in to OpenAMS with. Blank assigns nobody. The column can be left out. |
| `producer_email` | no | As above, for the account's producer. |

An owner email must match exactly one active team member who can work on accounts
(not a read-only or accounting-only role). Otherwise the row is an error and the
message does not repeat the address. A user ID or name from the previous system is
never accepted. The offline check cannot see the team, so it only counts these emails
and checks their shape.

Not importable: tags, custom fields and archival. There are no columns for them.

## policies

```csv
account_external_id,policy_number,line,carrier,effective_date,expiration_date,billing,premium,tax,fee,commission_rate,producer_email
example-001,EXAMPLE-GL-001,General liability,Example Mutual,2026-01-01,2027-01-01,direct,12500,0,0,15,
```

| Column | Required | Format and rules |
| --- | --- | --- |
| `account_external_id` | yes | The `external_id` of an imported account |
| `policy_number` | yes | 1 to 500 characters |
| `line` | yes | Line of business as free text, 1 to 500 characters |
| `carrier` | yes | Carrier name as free text, 1 to 500 characters. Spell it the same way everywhere: notes and tasks link by this name. |
| `effective_date` | yes | `YYYY-MM-DD` |
| `expiration_date` | yes | `YYYY-MM-DD`, later than `effective_date` |
| `billing` | no | `direct` or `agency`. Blank means `direct`. |
| `premium` | yes | Money, `0` to `1000000000` ($1,000,000,000.00). Every row states it. An explicit `0` is valid; a blank cell is an error. |
| `tax` | no | Money, `0` to `1000000000`. Blank means `0`. |
| `fee` | no | Money, `0` to `1000000000`. Blank means `0`. |
| `commission_rate` | no | Percent from `0` to `100`. `15` means 15%. Blank means `0`. |
| `producer_email` | no | The email the term's producer signs in to OpenAMS with, as on accounts. Blank assigns nobody. The column can be left out. |

Every imported term is a **draft**. There is no status column, and an import cannot
record a cancellation, a nonrenewal, a previous term, a carrier connection, coverages
or exposure links. Issuance is recorded separately after review: one term at a time,
or by a manager for all the terms that still agree with their source rows (see
`docs/migration-reconciliation.md`). Each term's source reference is set to the source
name and account external ID.

Each term of a policy is its own row: a renewal has the same number and carrier and a
different `effective_date`.

## contacts

```csv
external_id,account_external_id,source_created_at,source_author,name,title,email,phone,mobile,primary,address,city,state,zip,notes
contact-001,example-001,2025-01-10T15:00:00Z,Previous team,Jordan Example,Office manager,jordan@example.test,555-0101,,true,100 Example Way,Columbus,OH,43215,Primary renewal contact
```

| Column | Required | Format and rules |
| --- | --- | --- |
| `external_id` | yes | Stable ID for the contact, up to 500 characters. Unique among contacts. |
| `account_external_id` | yes | The `external_id` of an imported account |
| `source_created_at` | no | Timestamp when the previous system created it |
| `source_author` | no | Who created it there, up to 500 characters |
| `name` | yes | 1 to 500 characters |
| `title` | no | Up to 500 characters |
| `email` | no | A valid address, up to 254 characters, or blank |
| `phone` | no | Up to 40 characters |
| `mobile` | no | Up to 40 characters |
| `primary` | no | `true` or `false`. Blank means `false`. |
| `address`, `city`, `state`, `zip` | no | As for accounts |
| `notes` | no | Up to 10,000 characters |

## exposures

```csv
external_id,account_external_id,source_created_at,source_author,kind,name,address,city,state,zip,description,values_json
location-001,example-001,2025-01-10T15:00:00Z,Previous team,location,Main workshop,100 Example Way,Columbus,OH,43215,Manufacturing operations,"{""squareFeet"":5000}"
```

| Column | Required | Format and rules |
| --- | --- | --- |
| `external_id` | yes | Stable ID for the exposure. Unique among exposures. |
| `account_external_id` | yes | The `external_id` of an imported account |
| `source_created_at` | no | Timestamp |
| `source_author` | no | Up to 500 characters |
| `kind` | yes | `location`, `building`, `vehicle`, `driver`, `payroll`, `equipment` or `operations` |
| `name` | yes | 1 to 500 characters |
| `address`, `city`, `state`, `zip` | no | As for accounts |
| `description` | no | Up to 10,000 characters |
| `values_json` | no | One JSON object. Blank means `{}`. |

`values_json` holds up to 50 facts. Keys are up to 100 characters. Each value is a
string (up to 1,000 characters), a number or `true`/`false`. Arrays, nested objects and
`null` are refused. Because JSON contains commas and quotes, the cell must be quoted and
its inner quotes doubled, as in the example. A CSV library does this for you.

## notes

```csv
external_id,account_external_id,source_created_at,source_author,policy_number,policy_carrier,policy_effective_date,body,category,occurred_at
note-001,example-001,2025-01-10T15:00:00Z,Previous team,,,,Discussed renewal exposures,call,2025-01-10T15:00:00Z
```

| Column | Required | Format and rules |
| --- | --- | --- |
| `external_id` | yes | Stable ID for the note. Unique among notes. |
| `account_external_id` | yes | The `external_id` of an imported account |
| `source_created_at` | no | Timestamp |
| `source_author` | no | Up to 500 characters |
| `policy_number`, `policy_carrier`, `policy_effective_date` | no | All three or none. See below. |
| `body` | yes | 1 to 20,000 characters |
| `category` | no | `note`, `call`, `meeting`, `email` or `review`. Blank means `note`. |
| `occurred_at` | yes | Timestamp in UTC ending in `Z` |

Imported notes are shown as activity from the source, with the original author when
`source_author` is filled in.

## tasks

```csv
external_id,account_external_id,source_created_at,source_author,policy_number,policy_carrier,policy_effective_date,title,description,due_date,priority
task-001,example-001,2026-11-01T15:00:00Z,Previous team,,,,Request updated payroll,Confirm figures with office manager,2026-12-01,normal
```

| Column | Required | Format and rules |
| --- | --- | --- |
| `external_id` | yes | Stable ID for the task. Unique among tasks. |
| `account_external_id` | yes | The `external_id` of an imported account |
| `source_created_at` | no | Timestamp |
| `source_author` | no | Up to 500 characters |
| `policy_number`, `policy_carrier`, `policy_effective_date` | no | All three or none. See below. |
| `title` | yes | 1 to 500 characters |
| `description` | no | Up to 10,000 characters |
| `due_date` | yes | `YYYY-MM-DD` |
| `priority` | no | `low`, `normal`, `high` or `urgent`. Blank means `normal`. |

Every imported task is open and has no owner. There are no status, owner or completion
columns. Completed work belongs in `notes`.

## Linking a note or task to a policy term

Fill in `policy_number`, `policy_carrier` and `policy_effective_date` together, or leave
all three blank. They must match a policy that is already imported, not archived, and on
the same account as the row. Number and carrier are compared without regard to case; the
date must match exactly. One or two of the three is an error. Contacts and exposures
cannot link a policy.

## Transformation recipes

Apply these in the conversion script, on files kept outside the repository. Where a
recipe says to check or confirm values, the user looks at their own rows: an agent
following the `migrate-book` skill works from headers, counts and masked shapes, and
does not read cells.

**Dates.** Convert `MM/DD/YYYY`, `M/D/YY` and spreadsheet serial numbers to
`YYYY-MM-DD`. Confirm the century for two-digit years with the user. Do not guess
between day-first and month-first: check a row where the day is above 12.

**Timestamps.** Convert local times to UTC and end them with `Z`. Ask which time zone
the previous system recorded in. If only a date is known for a note, ask the user which
time of day to use (for example noon in the agency's time zone) and apply it uniformly.

**Money.** Remove `$`, thousands separators and spaces: `$12,500.00` → `12500.00`.
Round to two decimal places only if the user agrees. Parentheses or a minus sign mean a
negative amount, which is refused: list those lines for the user. A return premium is
not a policy term's premium.

**Commission.** Write a percentage, not a fraction: `0.15` in a source that stores
fractions becomes `15`. Remove `%`. Check a few known policies with the user to confirm
which form the source uses.

**Account status.** Map the previous system's values to `active`, `inactive` or
`prospect` with the user. Typical decisions: current clients → `active`; former clients
→ `inactive`; leads and suspects → `prospect`. Rows the old system marks as deleted or
archived cannot be imported as `archived`: leave them out or import them as `inactive`,
as the user decides.

**Person or business.** Map the previous system's client type or department to `person` or
`business` with the user, for example personal lines → `person` and commercial →
`business`. If the export has neither, ask how the agency tells them apart. A file without
the column makes every account a business.

**Policy status.** There is nowhere to put it. If the user wants the old status kept
for the review that follows, hold a worklist in the migration folder (policy number,
old status) and use it when staff review drafts and record issuance. A cancelled or
expired term still imports as a draft; decide with the user whether to bring historical
terms at all.

**External IDs.** Use the previous system's own record ID. If a kind has none, build a
deterministic one from stable fields the user approves (for example the account ID plus
the old system's row number), and keep the same rule for every run so a repeat matches.
Do not use a value that changes when someone edits the record, such as a name.

**Completed tasks → notes.** For each completed task, write a `notes` row:

| notes column | From the task |
| --- | --- |
| `external_id` | The task's ID with a prefix such as `task-`, so it cannot collide with a real note's ID |
| `account_external_id` | Unchanged |
| `source_created_at` | When the task was created |
| `source_author` | Who created or completed it |
| `body` | The title, the description and a line such as `Completed 2026-03-04 by Jordan Example (imported task).` |
| `category` | `note`, unless the task was clearly a call, meeting, email or review |
| `occurred_at` | When it was completed |

Leave only open tasks in `tasks.csv`. A status such as "waiting" or "in progress" has
no column: import the task as open and put the old status in the description if the
user wants it.

**Owners.** Drop owner, producer and CSR ID columns. If the user wants the old
assignment kept as a hint, put the person's name in `source_author` or in the task
description. Staff assign real team members after the import.

**Exposure facts.** Collect the columns that describe the exposure (year, VIN, square
feet, payroll amount) into one JSON object for `values_json`. Keep numbers as numbers
and drop empty values. Map the previous system's exposure type to one of the seven
kinds; ask about any that do not fit.

**Missing required values.** A task without a due date, a policy without an expiration
date or a premium, or a note without a date cannot be imported. List the row numbers and
ask. Never write `0` for a premium the source left blank: `0` says the term has no
premium, which is a statement about the policy.

**Duplicates.** The same `external_id` twice in a file, or the same account, carrier,
number and effective date twice, is an error. Report the line pairs and let the user
choose which row stays.

**Extra columns.** Remove every column that is not in the header list for the kind. If
the information matters, move it into `notes` (contacts), `description` (exposures,
tasks), `values_json` (exposures) or a separate `notes` row on the account.

**Spreadsheet damage.** Check for leading zeros stripped from ZIP codes and policy
numbers, long numbers turned into scientific notation, and dates rewritten by a
spreadsheet. Re-export from the previous system as text rather than repairing by guess.
