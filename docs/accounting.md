# Accounting

Administrators, managers and accountants open **Financials**. OpenAMS keeps the
insurance side of the agency's books: what clients owe, what carriers and tax
authorities are owed, what is in trust, what commission came in and what producers are
owed for it. Payroll, rent and the rest stay in your general accounting, which takes this
side in as a [QuickBooks file](#take-a-month-to-quickbooks).

Everything here records money that has already moved. OpenAMS never charges a client,
pays a carrier or makes a bank transfer.

## Agency-billed policies

The client pays the agency, and the agency pays the carrier.

1. **To invoice** lists the terms whose invoices and returns don't add up to their
   premium. **Create invoice** fills in what is left to bill: the premium, the first
   invoice's taxes and fee, and the commission. Check it, change the amounts for an
   installment, and save. A term entered more than 45 days after it began and never
   invoiced here is left out, because it was probably billed before. Create its invoice
   under **Invoices** if it wasn't.
2. **Post invoice** puts it in the ledger. The posting date starts as the invoice date.
   A posted invoice can't be edited: reverse its payments, void it and enter it again.
   Voiding a draft posts nothing and gives its number back.
3. **Record a payment** takes one check, deposit or withdrawal and everything it
   settled. Choose the client, the carrier or MGA, or the tax authority, then type the
   amount or tick the invoices. Up to 50 invoices fit in one entry.

When a client pays more than they owe, tick the box to keep the rest as their credit on
that invoice. Refund it at once or in parts, or apply it to another invoice of that
client. One entry covers one client, so a credit never pays someone else's invoice. A check
with the same number and amount from the same client is refused the second time. Reverse the
first entry if the check came back.

**Reverse payment** takes back the whole bank movement, on every invoice it settled.

### Cancellations and returns

Enter the **return premium** when you record the cancellation, or later with
**Record return premium** on the cancelled policy. A carrier download
that names the amount saves it with the cancellation.

An agency-billed term then shows in **To invoice** with a **Create return** button. A
return is an invoice that runs the other way: its amounts are positive, the carrier pays
you back, and you pay the client back. Apply it to the client's open invoices or refund
it, and take it off the next payment to the carrier, from the same payment screen.

### The trust account

The figures at the top come from what is recorded:

| Figure | What it is |
| --- | --- |
| In trust | Client, carrier and tax money that came in, less what went out |
| Owed by clients, to carriers, in taxes | What is still open on posted invoices and returns |
| Ready for operating | Commission and fees that can leave trust now without using anyone else's money |

Commission counts as ready once the client's money covers what the policy still owes to
others. **Move commission to operating** lists it by policy. Make the transfer at your
bank, then record it there. After a return, commission that already moved shows as money
to put back.

A policy is **short** when more was paid out for it than came in, such as a carrier paid
before the client. OpenAMS says so before you save and on the overview. It doesn't stop
you, because the money may already have moved. Trust rules differ by state. Check yours.

Compare the trust figure with your bank statement every month. The
[agency-bill reconciliation](agency-bill-reconciliation.md) report checks that invoices,
payments and the ledger agree with each other.

## Direct-billed policies

The client pays the carrier, and the carrier pays the agency its commission. Issuing,
endorsing, renewing and cancelling a policy each add the commission to expect.

1. **Statements → Import statement** reads the carrier's CSV, up to 5,000 rows. You
   confirm which column is which. A file over 200 rows is saved as several statements,
   numbered **(1 of 3)** and so on. The transaction column also accepts
   `NBS` for new business, `RWL` for renewal, `PCH` for endorsement and `XLC`
   for cancellation. Check unfamiliar codes against the statement before
   mapping them. A pending cancellation notice is a separate event.
2. Rows are compared with what you expected. **Match all** takes the rows whose policy
   term, transaction and amount agree, including installments paid at the expected rate.
3. The others wait under **To look at**, with what is different:

   | The carrier | Choose |
   | --- | --- |
   | paid part, and the rest is coming | **Match as part payment** |
   | paid less or more, and that is final | **Accept as final** |
   | paid something you didn't expect | **Add as a new transaction** |
   | paid for a policy that isn't in OpenAMS | **Record without a policy** |

   Accepting, adding and matching despite a difference need a note. It stays with the
   record.
4. Enter the date the money reached the bank and post the matched rows. Nothing reaches
   the ledger before that.

**Close the difference** on a commission does the same without a statement, and
**Reopen the difference** undoes it. **Reverse commission receipt** in the ledger takes
a posted row back and returns it to the statement to match again.

## Producer pay

**Financials → Producer pay** shows what each producer is owed and turns it into
statements.

### Rates

**Producer rates** gives each producer a share for new business and one for renewals. A
term is a renewal when it follows another term here. For a raise, add a second rate with
the day it starts. The whole term earns the rate in force when it began, so a
cancellation takes back exactly what the sale paid.

If producers were paid somewhere else before, give the first rate a date. Older terms
then stay out.

**Set producer share** on a commission or an invoice changes the producer or the share
for that transaction only. Commission without a producer or a rate is listed too, so it
isn't missed.

### When a share is earned

| Policy | Earned |
| --- | --- |
| Direct bill | When the carrier's commission is posted, on the amount received |
| Agency bill | When the client has paid the invoice in full |
| Return | When the client has their money back. It takes its share off |

Fees are the agency's and aren't shared.

### Statements

1. Choose the day in **Money received through**. Money that came in later waits for the
   next statement.
2. **Review** lists the transactions. Untick any to leave for later.
3. **Approve statement** records what the agency owes. A list of more than 100 becomes
   several statements.
4. Pay the producer the way you always do, then **Record that it was paid**.

A statement can be printed or downloaded. Its shares are fixed: a new rate never changes
them. What a producer owes back comes off their next statement. **Void** takes a
statement back, with its payment, and its transactions are owed again.

## The books

**Financials → Books** shows a month, or any days you choose: each account before and
after, and one line for every deposit and withdrawal to tick off against the bank
statement.

### Close a month

**Close through** the last day of the month once it agrees with the bank. After that
nothing can be posted, changed or taken back on those days. Date a correction later. A
manager or administrator can reopen the books and has to say why.

### Take a month to QuickBooks

**QuickBooks export** makes a file of journal entries, one for each bank movement or
posting. OpenAMS doesn't connect to QuickBooks. You import the file yourself.

1. Close the month first, so both books stay the same.
2. Under **Account names in QuickBooks**, type each account as it is called in your chart
   of accounts. Write a subaccount as `Parent:Subaccount`. Create the ones you don't have:

   | Account | Type in QuickBooks |
   | --- | --- |
   | Trust, operating | Bank |
   | Owed by clients, commission receivable | Other Current Asset |
   | Owed to carriers, premium taxes, owed to producers | Other Current Liability |
   | Commission income, fee income | Income |
   | Producer commission | Expense |

   Don't use an Accounts Receivable or Accounts Payable account. QuickBooks asks for a
   customer or vendor on each of those lines, and this file has none.
3. Choose your QuickBooks and export.

   | | QuickBooks Online | QuickBooks Desktop |
   | --- | --- | --- |
   | File | CSV, split so each stays under 1,000 rows | IIF |
   | Import | **Settings → Import data → Journal entries**. Turn account numbers off first | Back up the company file, then import the IIF file |
   | A name it doesn't know | Shows an error | Makes a new bank account with that name |

4. Compare the balances in QuickBooks with the **After** column in Books.

An entry keeps its number each time it is exported. Importing the same days twice records
them twice, unless QuickBooks Online is set to **Warn if duplicate journal number is
used**. OpenAMS lists earlier exports of the same days and says when those days changed
afterwards.

The files follow Intuit's published instructions for
[QuickBooks Online](https://quickbooks.intuit.com/learn-support/en-us/help-article/import-export-data-files/import-journal-entries-quickbooks-online/L4tQBwbs7_US_en_US)
and [IIF](https://quickbooks.intuit.com/learn-support/en-us/help-articles/iif-overview-import-kit-sample-files-and-headers/00/262115).
They haven't been imported into a QuickBooks company yet. Try a test company before your
real one.

## Who can do what

| Role | Financials |
| --- | --- |
| Administrator, manager | Everything above |
| Accountant | Everything above except producer rates and reopening a closed month |
| Member | No access, their own producer pay included. Entering a return premium on a cancellation still adds its expected commission |
| Viewer | No access |

An accountant can't change policies, so a manager or member enters the return premium.

## What it doesn't do

- Connect to a bank, or import bank transactions.
- Hold a deposit before there is an invoice for it.
- Split one policy's commission between producers.
- Bring in opening balances, or keep any account that isn't listed above.
- Work out payroll taxes on producer pay.
- Record installment plans or late fees by itself.
