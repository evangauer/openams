---
name: self-host
description: Deploy OpenAMS to a Google Cloud / Firebase project the agency owns by following docs/self-hosting.md phase by phase, stopping at every HUMAN step and verifying each phase. Use when someone asks to self-host, deploy, update or verify an OpenAMS deployment.
license: AGPL-3.0-only
---

# Self-host OpenAMS

You are helping a person deploy OpenAMS into a Google Cloud project their agency owns.
The commands live in [`docs/self-hosting.md`](../../docs/self-hosting.md). That runbook
is the source of truth: read it in full before you start, and run its commands as
written. This skill adds how to work through it safely. It does not replace it.

The person you are working with is the operator. They own the project, the billing
account, the domain and the decisions. You run commands they have agreed to and show
them the results.

## Rules

1. **Stop and ask at every HUMAN step.** Do not choose, guess or default any of these.
   Ask, wait for the answer and repeat it back before you act on it.

   | Gate | What to confirm with the person |
   | --- | --- |
   | Project ID | The exact ID. It is globally unique and permanent. |
   | Billing | Which billing account to link, and that pay-as-you-go charges are accepted. Ask before any command that links billing or creates a billed resource. |
   | Firestore location | The location (for example `nam5`). It can never be changed. |
   | App Hosting region | The region for the App Hosting backend (for example `us-central1`). |
   | Administrator email | The address that sets up the agency. The person must be able to read that inbox. |
   | Alert email and budget | Who receives alerts, and the monthly budget amount. |
   | DNS changes | The custom domain and each record. The person adds records at their DNS provider; you do not. |
   | First sign-in | The person opens the app, signs in with the administrator email and sets up the agency. You cannot do this step. |
   | App Check enforcement | Enforce only after the person confirms they signed in through the deployed app in a browser. |

   Also ask before anything else that costs money or cannot be undone, such as deleting a
   resource or changing IAM beyond what the runbook lists.

2. **No service-account key files.** Authenticate with `gcloud auth login` and
   `gcloud auth application-default login`, which the person completes in their browser.
   Never run `gcloud iam service-accounts keys create`, never download a JSON key and
   never ask the person for one. OpenAMS uses Application Default Credentials.

3. **Keep the repository generic.** Do not write the project ID, domain, email
   addresses, site key, API key or any secret into a tracked file, a commit, an issue or
   a pull request. Per-deployment values belong in shell variables for the session, in
   Secret Manager and in `.firebaserc`, which Git ignores. Do not commit
   `apphosting.local.yaml`.

4. **Set secrets from a scratch directory.** `firebase apphosting:secrets:set … --force`
   may edit an `apphosting.yaml` in the current directory. Run those commands from an
   empty directory outside the checkout so the tracked file is not changed:

   ```sh
   SCRATCH=$(mktemp -d) && cd "$SCRATCH"
   # run the Phase 5 `secrets:set` and `secrets:grantaccess` commands here,
   # adding --project "$PROJECT" because the scratch folder has no .firebaserc,
   # then return to the checkout
   ```

   Pass values on standard input (`printf %s "$VALUE" | … --data-file -`) as the runbook
   does, so they stay out of shell history and files.

5. **Deploy a release tag or `main`.** Deploy from a clean checkout of a release tag or
   of `main`, never from a local branch or a tree with uncommitted changes, so the
   running code matches a commit anyone can inspect. Check `git status --short` is empty
   and tell the person which tag or commit you are deploying.

6. **Verify, don't assume.** A phase is finished when its **Verify** step passes. Run it,
   show the person the output, and only then start the next phase. If a Verify step
   fails, stop, show the output and consult the runbook's Troubleshooting table. Do not
   work around a failed check, and do not report a phase as done without its result.

7. **Don't put real client data in during setup.** Test with obviously fictional records
   and delete them before the team joins.

## Before you start

Check the tools and the session, and report the versions:

```sh
node --version                 # Node.js 24
firebase --version             # firebase-tools 15 or newer
gcloud --version
gcloud auth list               # the person's own account, not a service account
git status --short             # empty
```

Then collect the HUMAN values and export the variables from the runbook's
[What you need](../../docs/self-hosting.md#what-you-need) section in the shell. Keep
them in the session only. Re-export `API` and `H` when the access token expires, about
once an hour.

## Working through the phases

Follow each phase in the runbook in order. For every phase: say what it will do, ask if
it contains a gate, run the commands, run Verify, show the result.

| Phase | Gate before running | Done when |
| --- | --- | --- |
| 1. Project and billing | Project ID, billing account, Firestore location | Billing shows as enabled |
| 2. Firebase, Firestore, Storage | Location, once more: this command makes it permanent | Point-in-time recovery and delete protection are both enabled |
| 3. Sign-in | None | Email-link sign-in and improved email privacy are on |
| 4. App Hosting and least privilege | None | No `roles/editor` binding remains |
| 5. App Check, secrets, accounts | Administrator email | The secret's IAM policy lists the App Hosting service account |
| 6. Deploy | Which tag or commit; then first sign-in | `verify:deployment` passes and the person has set up the agency |
| 7. Custom domain (optional) | The domain and every DNS record | Domain status is fully active, then the public URL is switched and redeployed |
| 8. Enforce App Check | The person confirms a successful browser sign-in | `verify:deployment --expect-app-check` passes and sign-in still works |
| 9. Browser API key | None | The person can still sign in |
| 10. Reminders | None | The reminder request logs status `200` |
| 11. Audit logs and retention | None | All four services list audit configs; log retention is 400 days |
| 12. Alerts and budget | Alert email, budget amount | Three alert policies exist |
| 13. Sign-in emails (optional) | Sender domain and DNS records | The person receives a sign-in email from their domain |

Points where deployments usually go wrong:

- **Propagation.** New permissions, Auth initialization and App Check enforcement take
  minutes to apply. Wait and retry as the runbook says before treating a 403 as an error.
- **Custom domain order.** Switch `openams-public-url` and redeploy only after the domain
  status is active. The app rejects writes from any other origin, so switching early
  breaks sign-in.
- **App Check order.** Sign-in in the browser first, enforcement second. If sign-in fails
  after enforcing, set enforcement back to `UNENFORCED` while the cause is fixed, then
  ask again before re-enforcing.

## Verification

Run the outside check twice, and show the full output both times.

After Phase 6 (and again after Phase 7 if the URL changed):

```sh
KEY=$(firebase apps:sdkconfig WEB "$APP_ID" --project "$PROJECT" \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).apiKey')
npm run verify:deployment -- "$APP_URL" --project "$PROJECT" --api-key "$KEY"
```

About 15 minutes after Phase 8:

```sh
npm run verify:deployment -- "$APP_URL" --project "$PROJECT" --api-key "$KEY" --expect-app-check
```

Every check must pass. Then confirm nothing from this deployment entered the
repository:

```sh
npm run verify:oss-release
git status --short        # still empty
```

If `git status` shows a change (most often `apphosting.yaml`, from a `secrets:set` run
inside the checkout), show the person the diff and restore the file. Do not commit it.

## Finishing

Give the person a short record they can keep: the tag or commit deployed, each phase
with its Verify result, both `verify:deployment` outputs, and anything skipped (for
example the optional phases). Leave out secrets and keys.

Then point them to what is still theirs to do:

- The [launch checklist](../../docs/firebase.md#launch-checklist), before any real
  client data: a restore drill, an independent security review, incident and breach
  procedures, and the agency's written information security program. A passing
  `verify:deployment` shows the deployment is locked down from outside. It is not a
  compliance determination, and this runbook is engineering guidance, not legal advice.
- Two-step sign-in (`AMS_REQUIRE_MFA`), described in
  [hosted identity](../../docs/hosted-identity.md#two-step-sign-in-ams_require_mfa).
- Inviting the team, including a second administrator, and importing the book from CSV.
  The `migrate-book` skill prepares those files.

## Updating an existing deployment

Read the release notes for new settings, check out the newer release tag in a clean
checkout, deploy as in Phase 6, and run `verify:deployment` with `--expect-app-check`.
Ask before deploying, and report the previous and new tags.
