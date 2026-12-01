// Where a client portal scenario keeps its records.
//
// Default (`npm test`): the local SQLite store, no emulators needed.
// `OPENAMS_PORTAL_TEST=hosted` (set by tests/firebase-auth, which loads the same
// scenario again): Firestore for agency and portal records, and client sessions that
// start from an emulator sign-in, as a published portal's do. It refuses to run
// unless the emulator hosts are set, so it can never reach a real project.
//
// `portalBackend({ uploads: true })` also gives the hosted store its upload path: files
// wait in quarantine until `deliver()` runs the scan worker, as a published portal's do.
// On the local store a file is filed at once and `deliver()` has nothing to do.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalAmsFiles } from "../../dist/files.js";

export const hostedPortalTest = process.env.OPENAMS_PORTAL_TEST === "hosted";

/**
 * @returns the tenant, its stores, what a portal router needs beyond them, the headers
 * a client request carries, how a client gets a session, and (with `uploads`) how a
 * waiting file gets scanned and what the next scan reports.
 */
export async function portalBackend({ uploads = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ams-portal-"));
  const files = new LocalAmsFiles(join(dir, "files"));
  if (!hostedPortalTest) {
    const { SqliteAmsRepository } =
      await import("../../dist/sqlite-repository.js");
    const { PortalStore } = await import("../../dist/portal-store.js");
    const repository = new SqliteAmsRepository(join(dir, "agency.sqlite"));
    return {
      tenant: "agency-a",
      repository,
      files,
      store: new PortalStore(repository),
      deps: {},
      clientHeaders: {},
      /** An invitation from staff, exchanged for a session. */
      session: async (person, { invite, exchange }) =>
        exchange((await invite(person)).token),
      deliver: async () => {},
      scan: () => {},
      close: async () => {
        repository.close();
        await rm(dir, { recursive: true, force: true });
      },
    };
  }
  const projectId = "demo-openams-auth";
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const local = /^(127\.0\.0\.1|localhost):\d+$/;
  if (
    !local.test(authHost ?? "") ||
    !local.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")
  )
    throw new Error(
      "Hosted portal tests need the local Auth and Firestore emulators. Run `npm run test:firebase-auth --workspace @openams/api`.",
    );
  const { initializeApp, deleteApp } = await import("firebase-admin/app");
  const { getAuth } = await import("firebase-admin/auth");
  const { getFirestore } = await import("firebase-admin/firestore");
  const { FirestorePortal } =
    await import("../../dist/firebase/firestore-portal.js");
  const { firebasePortalIdentity } =
    await import("../../dist/firebase/portal-identity.js");
  const { FirestoreAmsRepository } =
    await import("../../dist/firebase/firestore-repository.js");
  const app = initializeApp({ projectId }, `portal-${randomUUID()}`);
  const db = getFirestore(app);
  const store = new FirestorePortal(db, firebasePortalIdentity(getAuth(app)));
  const tenant = randomUUID();
  let scanStatus = "clean";
  const quarantine = new Map();
  const worker = uploads
    ? new (
        await import("../../dist/firebase/portal-uploads.js")
      ).FirestorePortalUploads(db, {
        namespace: "fixture-bucket",
        quarantine: {
          put: async (key, bytes) =>
            void quarantine.set(key, Buffer.from(bytes)),
          get: async (key) => quarantine.get(key),
          remove: async (key) => void quarantine.delete(key),
        },
        permanent: files,
        scanner: {
          scan: async () => ({ status: scanStatus, engine: "fixture/1" }),
        },
        storageLimit: 50 * 1024 * 1024,
        members: async () => [],
        enabled: async () => true,
        identityActive: async () => {},
      })
    : null;
  const site = `example-${randomUUID().slice(0, 8)}`;
  await store.save(tenant, "staff", {
    site,
    name: "Example Agency",
    shortName: "Example",
    accent: "forest",
    logo: null,
    supportEmail: "help@example.test",
    supportPhone: "",
    privacyUrl: "https://example.test/privacy",
    termsUrl: "https://example.test/terms",
    published: true,
    version: 0,
  });
  const identityToolkit = async (method, body) => {
    const response = await fetch(
      `http://${authHost}/identitytoolkit.googleapis.com/v1/${method}?key=fake-key`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    const result = await response.json();
    if (response.status !== 200) throw new Error(JSON.stringify(result));
    return result;
  };
  return {
    tenant,
    db,
    repository: new FirestoreAmsRepository(db),
    files,
    store,
    deps: {
      identity: store,
      ...(worker ? { uploads: worker } : {}),
      hosted: {
        sites: store,
        origin: "https://portal.example",
        enabled: () => true,
        access: async () => "active",
      },
    },
    clientHeaders: { "x-portal-site": site },
    /** The person signs in by emailed link, then accepts the agency's invitation. */
    session: async (person) => {
      // The emulator keeps accounts for the whole run; keep each address unique.
      const email = `${randomUUID()}-${person.email}`;
      await identityToolkit("accounts:sendOobCode", {
        requestType: "EMAIL_SIGNIN",
        email,
        continueUrl: `http://localhost/portal/${site}`,
        canHandleCodeInApp: true,
      });
      const { oobCodes } = await (
        await fetch(
          `http://${authHost}/emulator/v1/projects/${projectId}/oobCodes`,
        )
      ).json();
      const { idToken } = await identityToolkit(
        "accounts:signInWithEmailLink",
        {
          email,
          oobCode: oobCodes.filter((code) => code.email === email).at(-1)
            .oobCode,
        },
      );
      const invitation = await store.invite(tenant, "staff", {
        ...person,
        email,
      });
      return store.session(tenant, { idToken, invitation: invitation.token });
    },
    /** Runs the scan worker over this agency's waiting files. */
    deliver: async () => void (await worker?.run([tenant])),
    /** What the scanner reports for the files it sees next. */
    scan: (status) => {
      scanStatus = status;
    },
    close: async () => {
      await deleteApp(app);
      await rm(dir, { recursive: true, force: true });
    },
  };
}
