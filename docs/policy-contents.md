# What a policy covers

A policy holds its coverages with limits and deductibles, the vehicles, drivers, property
and equipment it covers, anyone else with an interest in it, and its form numbers. Enter
them once. The same entry shows on the policy, carries to the next term, and fills
[certificates](certificates.md) and [applications](application-forms.md).

All of it is optional. A policy can be saved with a number, carrier, dates and premium
alone and completed later.

## Enter it

Open **What it covers** while adding a policy, editing a draft, correcting an issued
policy, recording a sale or recording the issued policy in **Proposal to bind**. On an
opportunity the same part is **What to cover**, under **Prepare submission**.

- **Coverages.** The form offers the usual coverages for the line. Those left without a
  limit or deductible are not saved. A plain number becomes an amount when you leave the field:
  `1000000` becomes `$1,000,000`. A split limit such as `$250,000 / $500,000` stays as
  typed. **Applies to** limits a coverage to one vehicle or property.
- **What and who it covers.** Add what is already on the account, or type a new vehicle,
  driver, building, location, piece of equipment or payroll class. It is saved on the
  account together with the policy. A vehicle's comprehensive and collision deductibles are
  typed on the vehicle.
- **Others with an interest.** Lienholders, loss payees, mortgagees, additional insureds and
  lessors, with their address and loan or contract number, for the whole policy or for one
  item. Listing an additional insured records what the policy says. It does not add anyone
  to the carrier's policy.
- **Policy forms and endorsements.** Type a form's number, edition and title, or paste the
  schedule from the declarations with one form on each line. Check how each line was read.

If the premium is itemized, the form compares the sum of the coverage premiums with the term
premium. It does not change either.

One person changing a vehicle while another saves a policy with it is refused with the
vehicle's name, so neither change is lost.

## Rent rolls and statements of values

In **Accounts**, open an account and choose **Policies → Rent rolls & SOV**
under **Locations & exposures**. The schedule uses the active buildings on
that account. A building listed on several policies appears once. Existing
exposure permissions apply, including read access to tenant names and rents.

Use **Add building** or choose **Import CSV → Download template**. Save the
spreadsheet as UTF-8 CSV. Keep the headings for the columns you use, including
**Building**. Use four-digit years, dollar amounts with up to two decimals and
Yes or No for sprinklers. Leave unknown cells blank. Review the rows before
adding them. Each building saves separately, up to 100 per file and 200 KB.
An existing building at the same address with the same name stops the import.
If a save fails, check how many rows were saved before continuing.

Choose **Edit → Add unit** for each unit, including vacancies. Enter monthly
rent in dollars, the tenant, use, floor area and lease dates. Choose **Save
changes** to save the whole building. Commercial units have a reminder to
review the tenant's certificate. The reminder sends no request.

- With no roll, the SOV uses the entered annual income. Otherwise, annual
  income equals the recorded monthly rents times twelve. This projection
  does not prorate leases or include future rent increases.
- A vacant unit contributes zero. If an occupied unit has no rent or the
  number of units differs from the stated count, annual income stays blank.
  Enter zero for a known rent-free unit. Each building holds up to 250 units.
- **Export SOV** downloads building facts and annual income. **Export rent
  roll** includes tenant names and lease details. Review the destination and
  the carrier's required columns before sharing a file. Both downloads use CSV.

## Change it

- **The carrier changed the policy.** Choose **Record endorsement** and open **This changes
  what the policy covers**. Make the policy read as it does after the change. Closed, the
  endorsement changes the premium alone. With a future date you can add or take off
  vehicles, drivers and property now; the details of one already saved can be changed on the
  day it takes effect.
- **It was entered wrongly.** Choose **Correct details**. See
  [Fix a policy entered wrongly](carrier-files.md#fix-a-policy-entered-wrongly).
- **The policy renews.** **Create next term** starts with everything the current term covers,
  without the premiums of single coverages and without items that were archived since.

Taking a vehicle off a policy also takes off the coverages and lienholders that were only
for it. The vehicle stays on the account. Archive it there when the client no longer has it.
A vehicle, driver or property on a draft, current or future policy can't be archived until
it is off that policy.

## Fill certificates and applications

Each agency matches the fields of its own forms once per edition. A field can be filled from
a limit by line, from the first, second or later vehicle, driver, property or interest, or
with a list of all of them. OpenAMS includes no licensed forms and no field maps for them.
It draws one [certificate form of its own](certificates.md#1-choose-a-form), already matched.

1. Match a certificate under **Certificates → Certificate templates → Match its fields**, and
   an application under **Prepare submission → ACORD forms → Manage templates**.
2. On the policy, **Request certificate** beside a lienholder starts a certificate with their
   address, the policy, the vehicle and the loan number. On an opportunity, **Start from a
   policy on this account** copies what a policy covers into the request.
3. Prepare the PDF and check every field against the carrier's documents.

A field stays blank for a person when the records do not settle on one value: two policies
of the same line on one certificate, two different deductibles, or a coverage name OpenAMS
does not recognize for that box. Amounts go in without the dollar sign, because most forms
print it beside the box. Checkboxes and signatures are never filled in.

A form can list up to 8 vehicles, 8 drivers, 4 properties, 6 pieces of equipment, 6 payroll
classes and 4 interests one by one. When the policy has more than the mapped form has places
for, the screen says how many are left off. Use a **One line each** field or attach a
schedule.

## Limits

A policy can hold 100 coverages, 200 listed items, 100 interests and 200 forms. Coverages
from a carrier's download are not read; enter them from the declarations.
