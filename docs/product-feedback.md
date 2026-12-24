# Product feedback

Set `AMS_PRODUCT_FEEDBACK_TO` on the API to one monitored email address. Configure
`AMS_SMTP_URL` and `AMS_MAIL_FROM` for outgoing mail. Restart the API. Leaving the
destination unset keeps the existing team suggestion box. Demo workspaces do
not send feedback.

With a destination configured, **Tools → Suggestion box** opens on **Product
feedback**. Everyone in the workspace can see the destination and send a message.
Only the reviewed text goes to that address. Include a return address in the text
if you want a reply. Omit client details, credentials and private information.

**Review saved ideas** prepares an editable draft from the titles, areas and
descriptions of your team's suggestions for administrators and managers. Other
members can prepare a draft from their own ideas. Remove anything you don't want
to share and choose **Send product feedback**. Split long drafts into messages
of at most 32,000 characters. Mail server acceptance does not guarantee inbox
delivery. If the result is uncertain, check with the recipient before resending.

**My team only** saves an internal suggestion for discussion and voting. Existing
entries stay internal unless someone shares them. Sending feedback leaves the
original entries unchanged and gives the recipient no workspace access.
