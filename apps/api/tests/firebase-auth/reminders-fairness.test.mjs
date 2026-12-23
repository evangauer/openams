// The scheduled run is fair across agencies: each gets a bounded share per pass, one that
// fails or is paused holds up nobody, and a run that runs out of time resumes after the last
// agency it served. Firestore emulator only; the work itself is a stand-in. All agencies here
// are fictional.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { ACCESS_COLLECTION, createAccessControl } from "../../dist/firebase/external-access.js";
import {
  readDocumentsForAllAgencies, runDownloadsForAllAgencies, runRemindersForAllAgencies,
} from "../../dist/firebase/scheduler.js";

const PROJECT = "demo-openams-auth";
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!FIRESTORE_HOST) throw new Error("Run these tests through `npm run test:firebase-auth` (Firebase emulators).");
let app;
before(async () => {
  await fetch(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  app = initializeApp({ projectId: PROJECT }, `reminders-test-${randomUUID()}`);
  const db = getFirestore(app);
  for (const id of ["agency_a", "agency_b", "agency_c", "agency_d"]) await db.collection("identity_agencies").doc(id).set({ name: id });
});
after(() => deleteApp(app));

const serves = async () => true;

/** A stand-in service: agency_a always has more due work; the others have one batch each. */
function fakeService(calls) {
  return () => ({
    async processDueReminders(tenantId) {
      calls.push(tenantId);
      return { processed: 1, conflicts: 0, more: tenantId === "agency_a" };
    },
  });
}

test("a busy agency can't take the whole run", async () => {
  const calls = [];
  const result = await runRemindersForAllAgencies({ db: getFirestore(app), serves, service: fakeService(calls), roundsPerAgency: 3 });
  assert.equal(result.incomplete, false);
  assert.deepEqual(calls, ["agency_a", "agency_a", "agency_a", "agency_b", "agency_c", "agency_d"]);
});

test("a run that runs out of time resumes after the last agency it served", async () => {
  const db = getFirestore(app);
  // Simulate an earlier run that stopped after agency_b.
  await db.collection("identity_limits").doc("reminders_cursor").set({ after: "agency_b" });
  const calls = [];
  await runRemindersForAllAgencies({ db, serves, service: fakeService(calls), roundsPerAgency: 1 });
  assert.deepEqual(calls, ["agency_c", "agency_d", "agency_a", "agency_b"]);
  assert.equal((await db.collection("identity_limits").doc("reminders_cursor").get()).get("after"), null);

  // Out of time immediately: nothing served, and the saved position doesn't move forward.
  await db.collection("identity_limits").doc("reminders_cursor").set({ after: "agency_c" });
  const none = [];
  const stopped = await runRemindersForAllAgencies({ db, serves, service: fakeService(none), budgetMs: -1 });
  assert.equal(stopped.incomplete, true);
  assert.deepEqual(none, []);
  assert.equal((await db.collection("identity_limits").doc("reminders_cursor").get()).get("after"), "agency_c");
});

test("the time that is left is passed on, so a large agency stops on time too", async () => {
  const deadlines = [];
  const started = Date.now();
  const service = () => ({
    async processDueReminders(_tenantId, _limit, deadline) {
      deadlines.push(deadline);
      while (Date.now() <= deadline) await new Promise((resolve) => setTimeout(resolve, 5));
      return { processed: 1, conflicts: 0, more: true };
    },
  });
  const result = await runRemindersForAllAgencies({ db: getFirestore(app), serves, service, budgetMs: 400 });
  assert.deepEqual([result.agencies, result.processed, result.incomplete], [1, 1, true]);
  assert.ok(deadlines[0] >= started + 400 && deadlines[0] < started + 2_000);
  await getFirestore(app).collection("identity_limits").doc("reminders_cursor").delete();
});

/** Every kind of scheduled work, and the agencies it was done for. `work` may throw. */
async function runAll(db, serves, work) {
  const seen = { reminders: [], downloads: [], documents: [], scans: [] };
  const turn = (kind) => async (tenantId) => {
    seen[kind].push(tenantId);
    await work(tenantId);
    return [];
  };
  const deadline = Date.now() + 60_000;
  const reminders = await runRemindersForAllAgencies({
    db, serves,
    service: () => ({
      processDueReminders: async (tenantId) => {
        await turn("reminders")(tenantId);
        return { processed: 1, conflicts: 0, more: false };
      },
    }),
  });
  const downloads = await runDownloadsForAllAgencies({
    db, serves, deadline,
    proceed: async (tenantId) => {
      await turn("downloads")(tenantId);
      return { checked: 1, recorded: 2, more: false };
    },
  });
  await readDocumentsForAllAgencies({
    db, serves, deadline, scans: true, files: {},
    repository: { documentsToRead: turn("documents"), scansToRead: turn("scans") },
  });
  return { seen, reminders, downloads };
}

test("an agency that fails holds up nobody, and the log says which one without its data", async (t) => {
  const db = getFirestore(app);
  const logged = t.mock.method(console, "error", () => {});
  const { seen, reminders, downloads } = await runAll(db, serves, async (tenantId) => {
    if (tenantId === "agency_a") throw new TypeError("Policy HO-100 of Fictional Household can't be read.");
  });
  const all = ["agency_a", "agency_b", "agency_c", "agency_d"];
  assert.deepEqual(seen, { reminders: all, downloads: all, documents: all, scans: all });
  assert.deepEqual(reminders, { agencies: 4, processed: 3, conflicts: 0, failed: 1, incomplete: false });
  assert.deepEqual(downloads, { checked: 3, recorded: 6 });
  const lines = logged.mock.calls.map((call) => call.arguments.join(" "));
  assert.equal(lines.length, 4);
  for (const line of lines) assert.match(line, /^[A-Z][a-z ]+ failed for agency agency_a: TypeError$/);
  for (const cursor of ["reminders", "downloads", "documents", "scans"])
    assert.equal((await db.collection("identity_limits").doc(`${cursor}_cursor`).get()).get("after"), null, cursor);
});

test("nothing is changed by itself for an agency whose changes are paused, until they resume", async () => {
  const db = getFirestore(app);
  const access = db.collection(ACCESS_COLLECTION);
  const active = () => createAccessControl({ db, enabled: true, actor: () => undefined }).writable;
  const visited = async (serves) => {
    const { seen } = await runAll(db, serves, async () => {});
    for (const kind of Object.keys(seen)) assert.deepEqual(seen[kind], seen.reminders, kind);
    return seen.reminders;
  };
  // agency_d has no state yet, like one that was never activated.
  for (const [id, state] of [["agency_a", "active"], ["agency_b", "read_only"], ["agency_c", "suspended"]])
    await access.doc(id).set({ state });
  assert.deepEqual(await visited(active()), ["agency_a"]);
  await access.doc("agency_b").set({ state: "active" });
  assert.deepEqual(await visited(active()), ["agency_a", "agency_b"]);
  // Without external access control every agency is served.
  const off = createAccessControl({ db, enabled: false, actor: () => undefined }).writable;
  assert.deepEqual(await visited(off), ["agency_a", "agency_b", "agency_c", "agency_d"]);
});

test("reading filed PDFs goes round every agency until nothing is waiting", async () => {
  const db = getFirestore(app);
  const agencies = (await db.collection("identity_agencies").get()).docs.map((doc) => doc.id);
  assert.ok(agencies.length > 1);
  const waiting = new Map(agencies.map((id, n) => [id, n === 0 ? 25 : 1]));
  const visits = [];
  const repository = {
    documentsToRead: async (tenant, _now, limit) => {
      const count = Math.min(limit, waiting.get(tenant));
      if (count) visits.push(tenant);
      waiting.set(tenant, waiting.get(tenant) - count);
      return Array.from({ length: count }, (_, n) => ({
        attempts: 0,
        document: { id: `${tenant}-${n}`, data: { storageKey: "elsewhere", sha256: "" } },
      }));
    },
    saveDocumentText: async () => {},
  };
  const files = { get: async () => assert.fail("a file outside the agency is never opened") };
  const result = await readDocumentsForAllAgencies({ db, serves, repository, files, deadline: Date.now() + 60_000 });
  assert.equal(result.read, 25 + agencies.length - 1);
  assert.equal(new Set(visits.slice(0, agencies.length)).size, agencies.length, "a large backlog waits for the others");
});
