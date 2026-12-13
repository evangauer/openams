# Preview screenshots

When an agency has `pending` core access, its OpenAMS card opens the overview.
If an overview film is configured, the player appears below a short introduction.
Choose **Explore the tools** or expand **Explore OpenAMS** for the tool previews
and any available demo or activation options. The questions beneath the tour open
independently.
The overview leaves the player mounted and loads no tool screenshots.

Without a film, the overview shows the screenshot of whichever tool the pointer
rests on, starting with My day. In either view, choosing a tool opens its preview
with a short description, highlights and a screenshot in a browser frame.

The screenshots live in `apps/web/public/previews/<view>.webp`, one per tool. The
text, each tool's family (which sets its color) and the tools the overview leads with are
in `apps/web/src/features/agency/tool-previews.ts`. `scripts/test-free-workspace.ts` fails
if a tool has no screenshot.

| View | Tool |
| --- | --- |
| `home` | My day |
| `accounts` | Accounts |
| `inbox` | Incoming mail |
| `forms` | Forms |
| `renewals` | Renewals |
| `tasks` | Tasks |
| `services` | Service requests |
| `policies` | Policy terms |
| `policychanges` | Scheduled endorsements |
| `certificates` | Certificates |
| `claims` | Claims |
| `documents` | Documents |
| `financials` | Financials |
| `reports` | Reports |
| `audit` | Audit history |

## Rules

- Fictional data only. Capture from the local evaluation build's demo agency, never from
  a deployment with real agencies.
- Show the tool doing something useful: records present, nothing empty or loading.
- Keep each image honest: what the picture shows must be something the tool does today.
- 1280 × 800 WebP, around 30–45 KB each; keep the whole set under about 1.5 MB.

## Capture

1. Start the local evaluation build with a fresh data directory, so the demo agency
   starts from its seed:

   ```sh
   AMS_LOCAL_DIRECTORY=/tmp/openams-previews AMS_LOCAL_TIME_ZONE=America/New_York npm run dev
   ```

2. Open it in a browser with a 1440 × 900 viewport at device pixel ratio 2, choose
   **Explore demo agency**, and keep the pointer off the content (no hover states).
3. Capture **Audit history** (`#audit`) first, before any of the steps below add records of
   their own.
4. Open each tool by its hash (`/#accounts`, `/#renewals`, …) and capture the viewport.
   A few tools need a step first, because the demo agency leaves them empty:
   - **Scheduled endorsements**: schedule three or four future-dated endorsements on active
     policies (POST `/api/agency/commands` with `policy.endorse`, an effective date after
     today, a premium change and a source reference), then reload.
   - **Certificates**: add two or three certificate holders and three or four certificate
     requests (`create` on `certificateholders` and `certificates`).
   - **Incoming mail**: the local build has no mailbox provider. Answer
     `GET /api/agency/mailboxes` and `GET /api/agency/mailboxes/messages?…` in the capture
     browser with one connected mailbox and a handful of carrier messages waiting for
     review, all with `.example` addresses.
   - **Forms**: open the **Submissions** tab.
   The local build labels the agency at the top of the sidebar "Local development". A
   deployed workspace shows the person's role there, so set that label to `Admin` in the
   page before each capture.
5. Resize each capture to 1280 × 800 and save it as WebP at quality around 74 to
   `apps/web/public/previews/<view>.webp`.
6. Look at every image before committing it, then run `npm run check`.

Any browser automation tool can follow these steps; the repository does not depend on
one. Keep such a script outside the repository, or in a private tools folder, so the
repository stays free of a browser dependency.

## Try it live

When `NEXT_PUBLIC_DEMO_URL` is set at build time, each tool preview also links to
`<demo>/#<view>`, the same tool in the [public demo](public-demo.md). The demo opens a
visitor's sandbox on the tool named in the link.
