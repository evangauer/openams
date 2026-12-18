# Reviewing a renewal

1. In **Renewals → Renewal marketing**, open a case and select an expiring policy. Start marketing with the incumbent and the alternative markets you want to track.
2. Review the exposures and loss runs. Once the review is complete, open **Prepare re-quote instructions** under Market comparison. Check the term, premium, limits and deductibles. Copy the text or save the TXT to an approved location. Treat coverage details as sensitive.
3. In your quoting tool, add the application and instructions, choose authorized markets, check the application and initiate the quotes. The handoff alone does not contact carriers. Record each actual submission and returned quote through market activity.
4. Under **Renewal marketing**, set the percentage and choose **Apply**. The default is 10%. The setting is personal to your workspace and browser. The **Premium increases** filter counts open cases. **My day** counts qualifying quotes, including alternatives. Selecting a flag opens the relevant term.
5. Check differences in coverage, fees and exclusions before comparing prices. The flag uses the unrounded increase from the positive expiring premium for each open, current placement. A revised policy needs a fresh review. Alerts update from the records loaded in the workspace. They do not send messages or poll carriers.

## Cross-selling

Open **Opportunities → Cross-sell suggestions**. Search by account or line. Select **Review opportunity** to start an editable opportunity with the account and suggested line filled in. Save it to track the work and remove the suggestion. A read-only user can inspect the account instead.

The suggestions use familiar line names for personal auto, homeowners, condo, renters, personal umbrella, business owners, cyber, commercial auto and commercial umbrella. They consider active terms, future policies and open opportunities in this workspace. Custom names, policies elsewhere, combined coverage and closed opportunities can change what makes sense. Confirm the client's situation before acting.

For carrier exports, see [Carrier file inbox](carrier-files.md). Validate the actual delivery path and format for each market separately.

## Connected quoting assistants

An administrator or manager with access keys enabled can select **Shop renewal** after completing the exposure and loss review. A compatible hosted assistant can connect through the deployment’s authorized renewal service. Standalone assistants use the person's write key. The public demo has no access keys. Choose an optional policy document (PDF, JPEG, PNG, text or RTF up to 10 MB). The button creates a task for the signed-in person and does not submit to a carrier. Only planned markets are requested. Check the resulting draft before launch.

A compatible client watches its own new open tasks titled `Shop renewal`. The first description line is `Renewal quote v1 <opportunityId> <version>`. The optional second line is `Document <id> <version>`. Check the task owner, creator, revision, account, renewal, term, placement and policy version. Read the selected file with `get_record` using `kind: documents`, its id and `renewalTaskId`. Close the task after preparing the draft. Closing a task cannot cancel a run that already started.

Use **Refresh results** to check for approved quotes. If a request remains open, check the connection, planned carrier names and review status. Close a stale task and review the current term before requesting again. A price suggestion compares recorded premiums only. Review coverage, deductibles, exclusions, and fees before recommending an option to a client.
