import { FirestoreCarrierStore } from "./carrier-store.js";
import { FirestoreAccessKeyStore } from "./access-key-store.js";
import express from "express";
import { randomUUID } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { requestLimitOptions } from "./firebase/rate-limit.js";
import { initializeApp } from "firebase-admin/app";
import { getAppCheck } from "firebase-admin/app-check";
import { getAuth, type BaseAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import type { AmsActor } from "@openams/contracts";
import { productFeedbackFromEnv } from "./product-feedback.js";
import { createAmsRouter } from "./routes.js";
import {
  createPortalRouter,
  type PortalDependencies,
} from "./portal-routes.js";
import { portalConfig } from "./portal-config.js";
import { FirestorePortal } from "./firebase/firestore-portal.js";
import { firebasePortalIdentity } from "./firebase/portal-identity.js";
import { FirestorePortalOutbox } from "./firebase/portal-outbox.js";
import { portalMailFromEnv, portalSignInLink } from "./portal-mail.js";
import { portalScannerFromEnv } from "./portal-scanner.js";
import { GoogleAuth } from "google-auth-library";
import { FirestorePortalUploads } from "./firebase/portal-uploads.js";
import { portalDeadline } from "./portal-deadline.js";
import { AmsService } from "./service.js";
import { FirestoreMailboxStore } from "./mailbox-store.js";
import { Mailboxes } from "./mailboxes.js";
import { mailboxRuntime } from "./mailbox-oauth.js";
import { AmsError } from "./repository.js";
import { FirestoreAmsRepository } from "./firebase/firestore-repository.js";
import { FirestoreAmsChat } from "./firebase/firestore-chat.js";
import { formPromotions } from "./firebase/form-promotions.js";
import { FirestoreFormLinks } from "./firebase/firestore-form-links.js";
import { FORM_PENDING_PREFIX } from "./form-links.js";
import { CloudStorageAmsFiles } from "./firebase/storage-files.js";
import {
  createFirebaseAuthenticate,
  createIdentityRouter,
  signupModeFromEnv,
  firestoreMember,
  firestoreMembers,
  SessionCache,
  sessionCacheSecondsFromEnv,
  firestoreTimeZone,
  firestoreWorkspaceName,
} from "./firebase/identity.js";
import { createStatusApi } from "./firebase/status.js";
import { invitationMailFromEnv } from "./firebase/invitation-mail.js";
import { signInMailFromEnv } from "./firebase/sign-in-mail.js";
import { appRegistryFromEnv, createAppRegistry, createAppRegistryApi } from "./firebase/connected-app-registry.js";
import {
  createAccessApi,
  createAccessControl,
  externalAccessFromEnv,
} from "./firebase/external-access.js";
import {
  authTenantId,
  configuredAppOrigin,
  firestoreDatabaseId,
} from "./firebase/deployment-config.js";
import {
  rateLimitedAuthenticate,
  TokenBuckets,
} from "./firebase/rate-limit.js";
import {
  AgencyStorageQuota,
  AgencyWriteQuota,
  agencyLimitsFromEnv,
  agencyRequestBuckets,
  agencyRequestLimit,
  agencyWriteLimit,
  chargeAgencyWrite,
  firestoreCounters,
} from "./firebase/agency-limits.js";
import { downloadRun } from "./carrier-arrivals.js";
import {
  createSchedulerAuthorization,
  readDocumentsForAllAgencies,
  runDownloadsForAllAgencies,
  runRemindersForAllAgencies,
} from "./firebase/scheduler.js";

// Firebase deployment entrypoint (scripts/firebase-start.mjs). Binds loopback only: the
// web app on $PORT is the sole public surface and forwards an allowlist of paths here.
// Credentials come from the runtime's service account (Application Default Credentials);
// OpenAMS never reads a service-account key file.
if (process.env.AMS_AUTH_MODE !== "firebase")
  throw new Error("The Firebase API server requires AMS_AUTH_MODE=firebase.");
// Emulator mode must be asked for explicitly (scripts/dev-firebase.mjs). Anything else is
// treated as a real deployment: App Check is required and emulator hosts are refused, so
// a missing NODE_ENV can never switch off abuse protection.
const EMULATOR_HOSTS = [
  "FIRESTORE_EMULATOR_HOST",
  "FIREBASE_AUTH_EMULATOR_HOST",
  "FIREBASE_STORAGE_EMULATOR_HOST",
] as const;
const emulated = process.env.AMS_FIREBASE_EMULATORS === "1";
if (emulated) {
  if (process.env.NODE_ENV === "production")
    throw new Error(
      "Refusing to run production against the Firebase emulators.",
    );
  for (const name of EMULATOR_HOSTS)
    if (!process.env[name])
      throw new Error(`AMS_FIREBASE_EMULATORS=1 requires ${name}.`);
} else {
  for (const name of EMULATOR_HOSTS)
    if (process.env[name])
      throw new Error(
        `${name} is set without AMS_FIREBASE_EMULATORS=1; refusing to start.`,
      );
}
const appCheckRequired = !emulated;

// Optional per-deployment isolation inside one Google Cloud project (docs/cloud-run.md):
// a named Firestore database and an Identity Platform tenant. Unset means the default
// database and project-level Firebase Auth.
const databaseId = firestoreDatabaseId();
const tenantId = authTenantId();
const appOrigin = configuredAppOrigin();

const firebase = initializeApp();
const auth: BaseAuth = tenantId
  ? getAuth(firebase).tenantManager().authForTenant(tenantId)
  : getAuth(firebase);
const db = databaseId
  ? getFirestore(firebase, databaseId)
  : getFirestore(firebase);
const bucket = getStorage(firebase).bucket(
  process.env.AMS_STORAGE_BUCKET || undefined,
);
const appCheck = appCheckRequired ? getAppCheck(firebase) : undefined;

// Per-agency protective limits (docs/limits.md). Counters live in identity_limits and are
// never readable through any API.
const agencyLimits = agencyLimitsFromEnv();
// Recognizing scans needs memory a small instance may not have (docs/large-agencies.md).
const scanText = process.env.AMS_SCAN_TEXT === "1";
const counters = firestoreCounters(db);
const repository = new FirestoreAmsRepository(db);
const files = new CloudStorageAmsFiles(bucket, {
  quota: new AgencyStorageQuota({
    store: counters,
    limitBytes: agencyLimits.storageBytes,
  }),
});
const members = firestoreMembers(db);
const timeZone = firestoreTimeZone(db);
const service = () => new AmsService({ repository, members, timeZone });
const carrierStore = new FirestoreCarrierStore(db);
const proceed = downloadRun({
  repository: () => repository,
  files,
  members,
  timeZone,
  carrierFiles: { store: carrierStore },
})!;

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", false);
app.use(express.json({ limit: "300kb" }));
app.get("/healthz", (_request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.json({ ok: true });
});
app.post(
  "/internal/reminders/run",
  // Unauthenticated requests are counted per client (the scheduler is its own client),
  // so nobody can use up the scheduler's admission. The scheduler's own allowance is
  // charged only after its Google-signed token is verified.
  rateLimit(requestLimitOptions(60)),
  createSchedulerAuthorization({
    serviceAccount: process.env.AMS_SCHEDULER_SERVICE_ACCOUNT,
    audience: appOrigin ? `${appOrigin}/api/internal/reminders` : undefined,
  }),
  rateLimit({ ...requestLimitOptions(10), keyGenerator: () => "scheduler" }),
  async (_request, response, next) => {
    try {
      response.setHeader("Cache-Control", "no-store");
      const started = Date.now();
      const agencies = { db, serves: accessControl.writable };
      const reminders = await runRemindersForAllAgencies({ ...agencies, service });
      // Downloads and then reading files use what is left of the first 150 seconds:
      // Cloud Scheduler waits three minutes by default. Their failure must not look like a
      // failed reminder run.
      const downloads = await runDownloadsForAllAgencies({
        ...agencies,
        proceed,
        deadline: started + 120_000,
      }).catch(() => {
        console.error("Carrier downloads were interrupted; the next run goes on.");
        return { checked: 0, recorded: 0 };
      });
      const documents = await readDocumentsForAllAgencies({
        ...agencies,
        repository,
        files,
        deadline: started + 150_000,
        scans: scanText,
      }).catch(() => {
        console.error("Reading filed PDFs for search failed; the next run retries.");
        return { read: 0, pages: 0 };
      });
      // Everyone else was served. The status still tells the operator to look at the log.
      response.status(reminders.failed ? 500 : 200).json({
        ...reminders,
        downloadsChecked: downloads.checked,
        changesRecorded: downloads.recorded,
        documentsRead: documents.read,
        pagesRecognized: documents.pages,
      });
    } catch (error) {
      next(error);
    }
  },
);
// Optional external access control (docs/external-access.md). Off by default.
const accessConfig = externalAccessFromEnv();
// Connected apps (docs/connected-apps.md): refuse a malformed AMS_APPS at startup rather
// than on first use. With AMS_APPS_SOURCE=external the list can be replaced at run time.
const appRegistry = createAppRegistry({ db, config: appRegistryFromEnv() });
if (accessConfig.enabled && !appOrigin)
  throw new Error("AMS_ACCESS_CONTROL=external needs AMS_APP_URL.");
// Optional sign-in email in the OpenAMS look, through the same SMTP settings as
// invitations (docs/hosted-identity.md). Unset: Firebase sends its built-in email.
const signInMail = signInMailFromEnv(process.env, appOrigin ?? undefined);
const accessControl = createAccessControl({
  db,
  enabled: accessConfig.enabled,
  actor: (response) => response.locals.amsActor as AmsActor | undefined,
});
// Off unless AMS_SESSION_CACHE_SECONDS is set (docs/hosted-identity.md).
const sessions = new SessionCache(sessionCacheSecondsFromEnv());
const portalSettings = portalConfig();
if (process.env.AMS_PORTAL_MAIL_ENABLED === "1" && !portalSettings)
  throw new Error("Portal mail requires an enabled portal rollout.");
if (process.env.AMS_PORTAL_UPLOADS_ENABLED === "1" && !portalSettings)
  throw new Error("Portal uploads require an enabled portal rollout.");
const portalProof = firebasePortalIdentity(
  auth,
  appCheck,
  process.env.AMS_REQUIRE_MFA === "1",
);
const portalMail = portalSettings ? portalMailFromEnv(process.env) : undefined;
const portalOutbox =
  portalMail && portalSettings
    ? new FirestorePortalOutbox(db, {
        ...portalMail,
        origin: portalSettings.origin,
        enabled: async (tenant) =>
          portalSettings.enabled(tenant) &&
          !["pending", "suspended"].includes(
            (await accessControl.access(tenant))?.state ?? "active",
          ),
        accountActive: async (tenant, id) => {
          const account = await repository.get(tenant, "accounts", id);
          return Boolean(
            account &&
              !account.archivedAt &&
              !account.data.consolidation &&
              account.data.status !== "archived",
          );
        },
        members,
        identityActive: portalProof.active,
        memberActive: async (id, email) => {
          try {
            const user = await auth.getUser(id);
            return (
              !user.disabled &&
              user.emailVerified &&
              user.email?.toLowerCase() === email.toLowerCase()
            );
          } catch (error) {
            if ((error as { code?: string }).code === "auth/user-not-found")
              return false;
            throw error;
          }
        },
      })
    : undefined;
const scannerAuth = new GoogleAuth();
const scannerClients = new Map<
  string,
  ReturnType<GoogleAuth["getIdTokenClient"]>
>();
const portalScanner = portalSettings
  ? portalScannerFromEnv(process.env, async (audience) => {
      let pending = scannerClients.get(audience);
      if (!pending) {
        pending = scannerAuth.getIdTokenClient(audience);
        scannerClients.set(audience, pending);
        void pending.catch(() => scannerClients.delete(audience));
      }
      return (
        (await (await pending).getRequestHeaders()).get("authorization") ?? ""
      );
    })
  : undefined;
const portalUploads =
  portalScanner && portalSettings
    ? new FirestorePortalUploads(db, {
        namespace: bucket.name,
        quarantine: new CloudStorageAmsFiles(bucket, {
          prefix: "portal-quarantine",
          maxReadBytes: 20 * 1024 * 1024,
          strictRemoval: true,
        }),
        permanent: new CloudStorageAmsFiles(bucket, {
          strictRemoval: true,
          maxReadBytes: 20 * 1024 * 1024,
        }),
        scanner: portalScanner,
        storageLimit: agencyLimits.storageBytes,
        members,
        enabled: async (tenant) =>
          portalSettings.enabled(tenant) &&
          ((await accessControl.access(tenant))?.state ?? "active") ===
            "active",
        identityActive: async (access) => {
          const row = await db
            .collection("portal_agencies")
            .doc(access.tenantId)
            .collection("grants")
            .doc(access.id)
            .get();
          const principal = row.get("principal");
          if (!principal)
            throw new AmsError(
              401,
              "portal_session_ended",
              "Sign in again before uploading.",
            );
          await portalProof.active(principal);
        },
        outbox: portalOutbox,
      })
    : undefined;
const portalRequestBudget = agencyRequestBuckets(agencyLimits);
const portalWriteBudget = new AgencyWriteQuota({
  store: counters,
  limit: agencyLimits.writesPerDay,
});
const portalStore = portalSettings
  ? new FirestorePortal(db, portalProof, () => new Date(), {
      outbox: portalOutbox,
    })
  : undefined;
const portal: PortalDependencies | undefined =
  portalStore && portalSettings
    ? {
        store: portalStore,
        identity: portalStore,
        uploads: portalUploads,
        mail:
          portalMail && portalOutbox
            ? {
                deliveries: portalOutbox,
                signIn: async (tenant, brand, input, check) => {
                  if (appCheck) {
                    if (!check || check.length > 4096)
                      throw new AmsError(
                        401,
                        "invalid_app",
                        "Refresh the page before requesting a sign-in link.",
                      );
                    try {
                      await appCheck.verifyToken(check);
                    } catch {
                      throw new AmsError(
                        401,
                        "invalid_app",
                        "Refresh the page before requesting a sign-in link.",
                      );
                    }
                  }
                  try {
                    if (
                      !(await portalOutbox.admitSignIn(
                        tenant,
                        input.email,
                        input.invitation,
                      ))
                    )
                      return;
                    const generated = await auth.generateSignInWithEmailLink(
                      input.email,
                      {
                        url: `${portalSettings.origin}/portal/${brand.site}`,
                        handleCodeInApp: true,
                      },
                    );
                    await portalDeadline(
                      () =>
                        portalMail.send({
                          id: randomUUID(),
                          to: input.email,
                          brand,
                          kind: "sign_in",
                          link: portalSignInLink(
                            generated,
                            portalSettings.origin,
                            brand.site,
                            input.invitation,
                          ),
                        }),
                      45000,
                    );
                  } catch {
                    console.warn("Portal sign-in mail could not be confirmed.");
                  }
                },
              }
            : undefined,
        repository,
        files,
        members,
        workspaceName: firestoreWorkspaceName(db),
        timeZone,
        hosted: {
          ...portalSettings,
          sites: portalStore,
          access: async (tenant) =>
            (await accessControl.access(tenant))?.state ?? "active",
          admit: async (tenant, write) => {
            if (
              !portalRequestBudget.take(tenant) ||
              (write && !(await portalWriteBudget.take(tenant)))
            )
              throw new AmsError(
                429,
                "rate_limited",
                "Your agency has reached its request limit. Try again later.",
              );
          },
        },
      }
    : undefined;
if (portal) app.use(createPortalRouter(portal));
app.post(
  "/internal/portal/run",
  rateLimit(requestLimitOptions(20)),
  createSchedulerAuthorization({
    serviceAccount: process.env.AMS_SCHEDULER_SERVICE_ACCOUNT,
    audience: appOrigin ? `${appOrigin}/api/internal/portal` : undefined,
  }),
  async (_req, res, next) => {
    if ((!portalOutbox && !portalUploads) || !portalSettings) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    try {
      // Leave room for the final in-flight send (45s) and scan (60s), plus
      // database work, before the scheduler/proxy's 240-second deadline.
      const mail = await portalOutbox?.run(portalSettings.agencies, 30000);
      const uploads = await portalUploads?.run(portalSettings.agencies, 60000);
      const result = { mail, uploads };
      console.info(JSON.stringify({ event: "portal_worker_run", ...result }));
      res.setHeader("Cache-Control", "no-store");
      res.json(result);
    } catch {
      console.error(JSON.stringify({ event: "portal_worker_error" }));
      next(
        new AmsError(
          503,
          "portal_worker_unavailable",
          "Portal background work is temporarily unavailable.",
        ),
      );
    }
  },
);
app.use(
  createIdentityRouter({
    auth,
    db,
    sessions,
    appCheck,
    access:
      accessConfig.enabled && appOrigin
        ? {
            view: accessControl.access,
            link: {
              appOrigin,
              url: accessConfig.url!,
              secret: accessConfig.secret!,
            },
          }
        : undefined,
    invitationMail: invitationMailFromEnv(process.env, appOrigin ?? undefined),
    agencyInvitationTtlHours: accessConfig.enabled
      ? accessControl.invitationTtlHours
      : undefined,
    connectedApps: async () => (await appRegistry.read()).apps,
    signInMail:
      signInMail && appOrigin ? { appOrigin, send: signInMail } : undefined,
  }),
);
/** Runs handlers in order, stopping at the first that answers or fails. */
const inSequence =
  (...handlers: express.RequestHandler[]): express.RequestHandler =>
  (request, response, next) => {
    const step =
      (index: number) =>
      (error?: unknown): void => {
        const handler = handlers[index];
        if (error || !handler) return next(error);
        void handler(request, response, step(index + 1));
      };
    step(0)();
  };
// Per-client pre-auth admission limits run only after a feature's `enabled` check passes,
// so disabled endpoints still answer 404 without disclosure and forged tokens are capped
// before Google OIDC verification.
const authorizeAccess = inSequence(
  rateLimit(requestLimitOptions(120)),
  createSchedulerAuthorization({
    serviceAccount: accessConfig.enabled ? accessConfig.serviceAccount : undefined,
    audience: appOrigin ? `${appOrigin}/api/internal/access` : undefined,
  }),
);
app.use(createAppRegistryApi({ registry: appRegistry, db, enabled: accessConfig.enabled, authorize: authorizeAccess }));
app.use(
  createAccessApi({
    db,
    enabled: accessConfig.enabled,
    authorize: authorizeAccess,
    onChange: accessControl.forget,
  }),
);
// Read-only instance status for an uptime monitor or other outside service. Off (404)
// unless a status service account is configured; then only its Google-signed ID tokens
// are accepted.
const statusServiceAccount = process.env.AMS_STATUS_SERVICE_ACCOUNT?.trim();
const statusEnabled = Boolean(
  statusServiceAccount && statusServiceAccount !== "off" && appOrigin,
);
app.use(
  createStatusApi({
    db,
    signup: signupModeFromEnv(),
    enabled: statusEnabled,
    authorize: inSequence(
      rateLimit(requestLimitOptions(60)),
      createSchedulerAuthorization({
        serviceAccount: statusEnabled ? statusServiceAccount : undefined,
        audience: appOrigin ? `${appOrigin}/api/internal/status` : undefined,
      }),
    ),
  }),
);
const authenticateWithLimit = rateLimitedAuthenticate(
  createFirebaseAuthenticate({ auth, db, sessions }),
  (response) => (response.locals.amsActor as AmsActor | undefined)?.userId,
  new TokenBuckets({ capacity: 200, refillPerSecond: 5 }),
);
const tenantOf = (response: express.Response) =>
  (response.locals.amsActor as AmsActor | undefined)?.tenantId;
const agencyBuckets = agencyRequestBuckets(agencyLimits);
const agencyRequests = agencyRequestLimit(tenantOf, agencyBuckets);
const writeQuota = new AgencyWriteQuota({
  store: counters,
  limit: agencyLimits.writesPerDay,
});
const agencyWrites = agencyWriteLimit(tenantOf, writeQuota);
const mailboxOptions = {
  store: new FirestoreMailboxStore(db),
  ...mailboxRuntime(),
  scheduled:
    process.env.AMS_MAILBOX_AUTO_SYNC === "1" &&
    Boolean(appOrigin && process.env.AMS_SCHEDULER_SERVICE_ACCOUNT),
};
if (mailboxOptions.scheduled) {
  const worker = new Mailboxes({
    ...mailboxOptions,
    repository,
    files,
    members,
    service,
  });
  app.post(
    "/internal/mailboxes/run",
    rateLimit(requestLimitOptions(20)),
    createSchedulerAuthorization({
      serviceAccount: process.env.AMS_SCHEDULER_SERVICE_ACCOUNT,
      audience: appOrigin + "/api/internal/mailboxes",
    }),
    async (_request, response, next) => {
      response.setHeader("Cache-Control", "no-store");
      try {
        await worker.runDue(async (tenant) => {
          if (!agencyBuckets.take(tenant))
            throw new AmsError(429, "rate_limited", "Try again later.");
          await accessControl.admit(tenant, true);
          await chargeAgencyWrite(writeQuota, tenant);
        });
        response.status(204).end();
      } catch {
        next(
          new AmsError(
            503,
            "mailbox_worker_interrupted",
            "Mailbox checks were interrupted.",
          ),
        );
      }
    },
  );
}
app.use(
  createAmsRouter({
    productFeedback: productFeedbackFromEnv(process.env),
    scanText,
    carrierFiles: {
      store: carrierStore,
      issuer: firestoreMember(db),
      guard: inSequence(agencyRequests, accessControl.gate, agencyWrites),
    },
    // Access keys (docs/access-keys.md) answer to the same limits as a signed-in person:
    // the agency's request bucket on every request and, because every MCP call is a
    // POST, the access state and the daily change quota per tool call, by whether the
    // tool changes anything.
    accessKeys: {
      store: new FirestoreAccessKeyStore(db),
      issuer: firestoreMember(db),
      guard: agencyRequests,
      admit: async (actor, write) => {
        await accessControl.admit(actor.tenantId, write);
        if (write) await chargeAgencyWrite(writeQuota, actor.tenantId);
      },
    },
    // 5 requests a second per user with bursts of 200. One workspace load is ~25
    // requests (more for a large book, which pages each record type), so this leaves room
    // for normal use while capping how hard one account can push an instance. Each list
    // request is itself bounded by the repository's scan and byte budgets.
    // Then the agency's request bucket, its access state (when external access control
    // is on) and, for changes, its daily write quota.
    authenticate: inSequence(
      authenticateWithLimit,
      agencyRequests,
      accessControl.gate,
      agencyWrites,
    ),
    actor: (request) => request.res!.locals.amsActor as AmsActor,
    sessionSecondsLeft: (request) => {
      const expiresAt = request.res!.locals.amsSessionExpiresAt as
        | number
        | undefined;
      return typeof expiresAt === "number"
        ? Math.max(0, Math.floor(expiresAt - Date.now() / 1000))
        : undefined;
    },
    enabled: async () => true,
    repository: () => repository,
    files,
    members,
    sessionMembers: firestoreMembers(db, "display"),
    chat: new FirestoreAmsChat(db),
    portal,
    forms: {
      links: new FirestoreFormLinks(db),
      promotions: formPromotions(db, bucket, agencyLimits.storageBytes),
      // Unsent uploads wait under their own prefix, outside any agency's storage count.
      // Give the bucket a lifecycle rule that deletes what is left there (docs/forms.md).
      pending: new CloudStorageAmsFiles(bucket, {
        prefix: FORM_PENDING_PREFIX,
      }),
      // A form is a public page under this deployment's name. Where anyone can create
      // an agency and nothing vets them, forms are built and previewed but not published
      // (the same reasoning that limits such an agency's invitation email).
      publishing: signupModeFromEnv() !== "open" || accessConfig.enabled,
      // With external access control on, only an active agency's public forms stay open.
      accepting: async (agencyId) =>
        ((await accessControl.access(agencyId))?.state ?? "active") ===
        "active",
    },
    mailboxes: mailboxOptions,
    workspaceName: firestoreWorkspaceName(db),
    timeZone,
  }),
);
app.use(
  (
    error: unknown,
    _request: express.Request,
    response: express.Response,
    _next: express.NextFunction,
  ) => {
    if (error instanceof AmsError) {
      response
        .status(error.status)
        .json({ error: error.code, message: error.message });
      return;
    }
    const status = (error as { status?: number }).status;
    if (!status || status >= 500)
      // Log the error class only: messages and stacks can carry record contents.
      console.error(
        `OpenAMS API request failed: ${error instanceof Error ? error.name : typeof error}`,
      );
    response
      .status(status && status >= 400 && status < 500 ? status : 500)
      .json({
        error: "request_failed",
        message: "The request failed. No successful save has been confirmed.",
      });
  },
);

const server = app.listen(
  Number(process.env.AMS_API_PORT ?? 4510),
  "127.0.0.1",
  () => {
    process.send?.("listening");
    console.log(
      `OpenAMS API ready on loopback${emulated ? " (Firebase emulators)" : ""}.`,
    );
  },
);
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
