// Open sign-up (AMS_SIGNUP=open) against the Firebase Auth and Firestore emulators:
// anyone with a verified email can create agencies within account and mailbox limits,
// with per-domain and deployment-wide daily caps, and agencies stay isolated.
// Run with `npm run test:firebase-auth --workspace @openams/api`. All people and agencies
// here are fictional.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import express from "express";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import {
  createFirebaseAuthenticate,
  createIdentityRouter,
  SessionCache,
  firestoreMember,
  firestoreMembers,
  firestoreTimeZone,
  firestoreWorkspaceName,
} from "../../dist/firebase/identity.js";
import { createAmsRouter } from "../../dist/routes.js";
import { SqliteAmsRepository } from "../../dist/sqlite-repository.js";
import { LocalAmsFiles } from "../../dist/files.js";
import { SqliteCarrierStore } from "../../dist/carrier-store.js";

const PROJECT = "demo-openams-auth";
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!AUTH_HOST || !FIRESTORE_HOST)
  throw new Error("Run these tests through `npm run test:firebase-auth` (Firebase emulators).");

const limits = { agenciesPerDay: 1000, agenciesPerDomainPerDay: 3, invitationsPerAgencyPerDay: 8, openSignupInvitationEmailsPerAgencyPerDay: 2 };
const mailed = [];
let app, server, url, dir, repository;

before(async () => {
  await fetch(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });
  app = initializeApp({ projectId: PROJECT }, `open-signup-test-${randomUUID()}`);
  const auth = getAuth(app);
  const db = getFirestore(app);
  dir = await mkdtemp(join(tmpdir(), "ams-open-signup-"));
  repository = new SqliteAmsRepository(join(dir, "agency.sqlite"));
  const web = express();
  web.use(express.json({ limit: "300kb" }));
  // adminEmails is set to prove it is ignored in open mode.
  const sessions = new SessionCache(30);
  web.use("/directory", createIdentityRouter({
    auth, db, sessions, limits, signup: "open", terms: { version: "v1", url: "https://example.test/terms" },
    connectedApps: async () => [{ id: "directory" }],
  }));
  web.use(createIdentityRouter({ auth, db, sessions, limits, signup: "open", adminEmails: ["nobody@example.com"], invitationMail: async (mail) => void mailed.push(mail.to) }));
  web.use(
    createAmsRouter({
      authenticate: createFirebaseAuthenticate({ auth, db, sessions }),
      actor: (request) => request.res.locals.amsActor,
      enabled: async () => true,
      repository: () => repository,
      files: new LocalAmsFiles(join(dir, "files")),
      members: firestoreMembers(db),
      sessionMembers: firestoreMembers(db, "display"),
      workspaceName: firestoreWorkspaceName(db),
      timeZone: firestoreTimeZone(db),
      carrierFiles: {
        store: new SqliteCarrierStore(repository),
        issuer: firestoreMember(db),
        guard: (_request, _response, next) => next(),
      },
    }),
  );
  server = web.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  repository.close();
  await deleteApp(app);
  await rm(dir, { recursive: true, force: true });
});

const db = () => getFirestore(app);
async function authRest(method, body) {
  const response = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/${method}?key=fake-api-key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  assert.equal(response.status, 200, JSON.stringify(value));
  return value;
}
async function signIn(email) {
  await authRest("accounts:sendOobCode", { requestType: "EMAIL_SIGNIN", email, continueUrl: "http://localhost/sign-in/finish", canHandleCodeInApp: true });
  const { oobCodes } = await (await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/oobCodes`)).json();
  const code = oobCodes.filter((c) => c.email === email && c.requestType === "EMAIL_SIGNIN").at(-1);
  const { idToken, localId } = await authRest("accounts:signInWithEmailLink", { email, oobCode: code.oobCode });
  const response = await fetch(url + "/identity/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken }) });
  const session = await response.json();
  assert.equal(response.status, 200, JSON.stringify(session));
  return { uid: localId, cookie: session.sessionCookie };
}
const call = (path, { cookie, body, headers = {} } = {}) =>
  fetch(url + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { authorization: `Bearer ${cookie}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
async function json(response, status) {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}
const create = (person, name, status = 201) =>
  call("/identity/agencies", { cookie: person.cookie, body: { name, timeZone: "America/Chicago" } }).then((r) => json(r, status));

const people = {};

test("anyone with a verified email can create an agency", async () => {
  people.avery = await signIn("avery.admin@harbor-test.example");
  const me = await json(await call("/identity/me", { cookie: people.avery.cookie }), 200);
  assert.equal(me.signup, "open");
  assert.equal(me.setupAvailable, true);
  const { membership } = await create(people.avery, "Harbor Test Agency");
  assert.match(membership.tenantId, /^agency_[A-Za-z0-9_-]{24}$/);
  assert.equal(membership.role, "admin");
  people.avery.tenantId = membership.tenantId;
  const after = await json(await call("/identity/me", { cookie: people.avery.cookie }), 200);
  assert.equal(after.setupAvailable, true);
  assert.equal(after.activeTenantId, membership.tenantId);

  // A second, unrelated person creates their own agency: no "one per deployment" limit.
  people.blake = await signIn("blake.owner@lakeside-test.example");
  people.blake.tenantId = (await create(people.blake, "Lakeside Test Insurance")).membership.tenantId;
  assert.notEqual(people.blake.tenantId, people.avery.tenantId);
});

test("self-created agencies are isolated from each other", async () => {
  const created = await json(
    await call("/ams/commands", {
      cookie: people.avery.cookie,
      body: { id: randomUUID(), kind: "accounts", action: "create", data: { name: "Fixture Bakery LLC" }, reason: "Fixture" },
    }),
    200,
  );
  const recordId = created.records[0].id;
  const theirs = await json(await call("/ams/records/accounts", { cookie: people.blake.cookie }), 200);
  assert.equal(theirs.items.length, 0);
  assert.equal((await call(`/ams/records/accounts/${recordId}`, { cookie: people.blake.cookie })).status, 404);
  const session = await json(await call("/ams/session", { cookie: people.blake.cookie }), 200);
  assert.deepEqual(session.members.map((m) => m.email), ["blake.owner@lakeside-test.example"]);
  assert.equal(session.workspaceName, "Lakeside Test Insurance");
});

test("canonical mailbox aliases cannot create agencies under separate accounts", async () => {
  const quinn = await signIn("quinn.founder@harbor-test.example");
  const { tenantId } = (await create(quinn, "Quinn Test Brokerage")).membership;
  const alias = await signIn("quinn.founder+second@harbor-test.example");
  const me = async (person) => json(await call("/identity/me", { cookie: person.cookie }), 200);
  const claims = db().collection("identity_limits");
  const [claim] = (await claims.where("uid", "==", quinn.uid).get()).docs;
  // Claims made before they named the account point only at its agency.
  for (const stored of [claim.data(), { tenantId, createdAt: claim.get("createdAt") }]) {
    await claim.ref.set(stored);
    // The alias is told before it sees a form, and not whose address or agency it is.
    const told = await me(alias);
    assert.deepEqual([told.setupAvailable, told.mailboxInUse, told.membership], [false, true, null]);
    assert.doesNotMatch(JSON.stringify(told), /quinn\.founder@|Quinn Test Brokerage|agency_[A-Za-z0-9_-]{24}/);
    const refused = await create(alias, "Alias Agency", 429);
    assert.equal(refused.error, "agency_limit_reached");
    assert.match(refused.message, /^Another address for this inbox already created an agency\./);
    // The account that holds the inbox can go on adding agencies.
    const own = await me(quinn);
    assert.deepEqual([own.setupAvailable, own.mailboxInUse], [true, undefined]);
  }

  // The way in is an invitation, which comes first. Having joined, it still can't add an agency.
  const { invitation, token } = await json(await call("/directory/identity/invitations", {
    cookie: quinn.cookie, body: { email: "quinn.founder+second@harbor-test.example", role: "member" },
  }), 201);
  const invited = await me(alias);
  assert.deepEqual([invited.pendingInvitations.length, invited.setupAvailable, invited.mailboxInUse], [1, false, undefined]);
  await json(await call("/identity/invitations/accept", { cookie: alias.cookie, body: { invitationId: invitation.id, token } }), 200);
  const joined = await me(alias);
  assert.deepEqual([joined.membership.tenantId, joined.setupAvailable, joined.mailboxInUse], [tenantId, false, true]);
});

test("per-domain and deployment-wide daily caps", async () => {
  // avery and quinn used two of three harbor-test.example sign-ups today.
  await create(await signIn("third.founder@harbor-test.example"), "Third Test Agency");
  const fourth = await signIn("fourth.founder@harbor-test.example");
  assert.equal((await create(fourth, "Fourth Agency", 429)).error, "agency_domain_limit");

  const day = new Date().toISOString().slice(0, 10);
  const counter = db().collection("identity_limits").doc(`agencies_${day}`);
  const before = (await counter.get()).get("count");
  assert.equal(before, 4);
  await counter.set({ count: limits.agenciesPerDay });
  const capped = await signIn("riley.capped@capped-test.example");
  assert.equal((await create(capped, "Capped Agency", 429)).error, "agency_daily_limit");
  await counter.set({ count: before });
});

test("without access control, an agency's invitations are emailed only up to the daily cap", async () => {
  const invite = (email) =>
    call("/identity/invitations", { cookie: people.blake.cookie, body: { email, role: "member" } }).then((r) => json(r, 201));
  const results = [];
  for (const name of ["one", "two", "three"]) results.push(await invite(`${name}.invitee@stranger-test.example`));
  assert.deepEqual(results.map((r) => r.emailed), [true, true, false]);
  assert.deepEqual(mailed, ["one.invitee@stranger-test.example", "two.invitee@stranger-test.example"]);
  // The invitation beyond the cap is still recorded, so the inviter can send the steps themselves.
  assert.equal(results[2].invitation.email, "three.invitee@stranger-test.example");
});

test("account creation, switching and invitation acceptance honor each agency's active membership", async () => {
  const person = await signIn("owner@multi-agency-fixture.example");
  const first = (await create(person, "First Fixture Agency")).membership.tenantId;
  const userRef = db().collection("identity_users").doc(person.uid);
  const email = "owner@multi-agency-fixture.example";
  // Existing deployments only wrote tenantId and must keep working until the first update.
  await userRef.set({ email, tenantId: first });
  const asUser = (path, options = {}) => call(path, { ...options, cookie: person.cookie });
  const useTenant = (tenantId) => ({ "X-OpenAMS-Tenant": tenantId });
  const profile = () => asUser("/identity/me").then((response) => json(response, 200));
  assert.equal((await profile()).activeTenantId, first);
  assert.deepEqual((await profile()).memberships, [
    { tenantId: first, agencyName: "First Fixture Agency", role: "admin", access: { state: "active", message: null } },
  ]);
  const second = (await create(person, "Second Fixture Agency")).membership.tenantId;
  const created = await profile();
  assert.equal(created.activeTenantId, second);
  assert.deepEqual(created.memberships.map(({ tenantId }) => tenantId), [first, second]);

  // A verified override selects another membership for only this request, even with
  // the regular API session cached. A stale tab's expected tenant refuses writes.
  assert.equal((await json(await asUser("/ams/session"), 200)).actor.tenantId, second);
  const overridden = await json(await asUser("/identity/me", { headers: useTenant(first) }), 200);
  assert.equal(overridden.activeTenantId, first);
  assert.equal(overridden.membership.tenantId, first);
  assert.equal((await json(await asUser("/ams/session", { headers: useTenant(first) }), 200)).actor.tenantId, first);
  assert.equal((await asUser("/ams/commands", { headers: { ...useTenant(first), "X-OpenAMS-Workspace": second }, body: {} })).status, 409);
  assert.equal((await profile()).activeTenantId, second);

  // Another tenant ID cannot be used by guessing a header or posting it as a switch.
  for (const path of ["/identity/me", "/identity/members", "/ams/session"])
    assert.equal((await asUser(path, { headers: useTenant(people.blake.tenantId) })).status, 403);
  assert.equal((await asUser("/identity/active-tenant", { body: { tenantId: people.blake.tenantId } })).status, 403);
  assert.equal((await asUser("/ams/session", { headers: useTenant("../bad") })).status, 403);
  assert.deepEqual(await json(await asUser("/identity/active-tenant", { body: { tenantId: first } }), 200), { activeTenantId: first });
  assert.equal((await json(await asUser("/ams/session"), 200)).actor.tenantId, first);

  const { invitation, token } = await json(await call("/identity/invitations", {
    cookie: people.blake.cookie, body: { email, role: "member" },
  }), 201);
  const link = { invitationId: invitation.id, token };
  assert.equal((await json(await asUser("/identity/invitations/preview", { body: link }), 200)).alreadyMember, false);
  assert.equal((await json(await asUser("/identity/invitations/accept", { body: link }), 200)).membership.tenantId, people.blake.tenantId);
  const joined = await profile();
  assert.equal(joined.activeTenantId, people.blake.tenantId);
  assert.deepEqual(joined.memberships.map(({ tenantId, role }) => [tenantId, role]), [
    [first, "admin"], [second, "admin"], [people.blake.tenantId, "member"],
  ]);
  const stored = (await userRef.get()).data();
  assert.deepEqual(stored.tenantIds, [first, second, people.blake.tenantId]);
  assert.equal(stored.tenantId, stored.activeTenantId);

  const joinedMember = db().collection("identity_agencies").doc(people.blake.tenantId).collection("members").doc(person.uid);
  await joinedMember.update({ active: false });
  assert.equal((await asUser("/identity/me", { headers: useTenant(people.blake.tenantId) })).status, 403);
  assert.equal((await asUser("/ams/session", { headers: useTenant(people.blake.tenantId) })).status, 403);
  assert.equal((await asUser("/identity/active-tenant", { body: { tenantId: people.blake.tenantId } })).status, 403);
  assert.deepEqual((await profile()).memberships.map(({ tenantId }) => tenantId), [first, second]);

  await userRef.update({ tenantIds: [first, second, ...Array.from({ length: 18 }, (_, i) => `fixture_${i}`)] });
  assert.equal((await create(person, "Capped Agency", 429)).error, "agency_limit_reached");
});

test("a verified owner accepts 15 isolated offices atomically and loses revoked access", async (t) => {
  const old = process.env.AMS_OFFICE_APP;
  t.after(() => {
    if (old === undefined) delete process.env.AMS_OFFICE_APP;
    else process.env.AMS_OFFICE_APP = old;
  });
  const email = "owner@juniper.example";
  const { uid, cookie } = await signIn(email);
  const stranger = await signIn("other@juniper.example");
  const source = db().doc(`officeAssignments/${uid}`);
  const user = db().doc(`identity_users/${uid}`);
  const offices = Array.from({ length: 15 }, (_, i) => ({
    name: "Juniper Bay Agency", id: `bay-${i}`, city: "Lake Vale", street: `${100 + i} Fern Street`, timeZone: "America/Chicago",
  }));
  const me = async () => json(await call("/directory/identity/me", { cookie }), 200);
  await source.set({ email, appId: "directory", offices });
  delete process.env.AMS_OFFICE_APP;
  assert.equal((await me()).officeOffer, undefined);
  process.env.AMS_OFFICE_APP = "directory";
  const { offer, offices: eligible } = (await me()).officeOffer;
  const body = { offer, ids: offices.map(o => o.id), acceptTerms: "v1" };
  const accept = (changes = {}, session = cookie) =>
    call("/directory/identity/offices", { cookie: session, body: { ...body, ...changes } });
  assert.equal((await accept({}, stranger.cookie)).status, 403);
  assert.equal((await accept({ acceptTerms: "old" })).status, 409);
  assert.equal((await accept({ ids: ["unknown"] })).status, 403);
  await source.update({ offices: offices.slice(1) });
  assert.equal((await json(await accept(), 409)).error, "offices_changed");
  await source.update({ offices });
  await user.set({ tenantIds: Array.from({ length: 6 }, (_, i) => `other_${i}`) });
  assert.equal((await accept()).status, 429);
  const agency = db().doc(`identity_agencies/${eligible[0].tenantId}`);
  assert.equal((await agency.get()).exists, false);
  await user.update({ tenantIds: [] });
  const results = await Promise.all([accept(), accept()]);
  for (const response of results) await json(response, 200);
  const after = await me();
  assert.equal(after.officeOffer, undefined);
  assert.equal(after.memberships.length, 15);
  assert.equal(new Set(after.memberships.map(m => m.officeLabel)).size, 15);
  const receipts = await user.collection("officeConsent").get();
  assert.equal(receipts.size, 1);
  assert.deepEqual(receipts.docs[0].get("ids"), body.ids);
  assert.equal(receipts.docs[0].get("terms.version"), "v1");
  const created = await json(await call("/ams/commands", { cookie, body: {
    id: randomUUID(), kind: "accounts", action: "create", data: { name: "Vale Test Bakery" }, reason: "Fixture",
  } }), 200);
  const record = created.records[0];
  const edit = () => call("/ams/commands", { cookie, body: {
    id: randomUUID(), kind: "accounts", action: "update", recordId: record.id, expectedVersion: record.version,
    data: { ...record.data, name: "Vale Test Bakery Two" }, reason: "Fixture",
  } });
  await json(await edit(), 200);
  const path = "/ams/records/accounts/" + record.id;
  for (const { tenantId } of eligible.slice(1)) {
    await json(await call("/identity/active-tenant", { cookie, body: { tenantId } }), 200);
    assert.equal((await call(path, { cookie })).status, 404);
  }
  assert.equal((await edit()).status, 404);
  await json(await accept(), 200);
  const last = eligible.at(-1).tenantId;
  assert.equal((await me()).activeTenantId, last);
  const headers = { "X-OpenAMS-Tenant": last };
  assert.equal((await call("/ams/session", { cookie, headers })).status, 200);
  await source.update({ offices: offices.slice(0, -1) });
  assert.equal((await call("/ams/session", { cookie, headers })).status, 403);
  assert.equal((await call("/identity/active-tenant", { cookie, body: { tenantId: last } })).status, 403);
  assert.equal((await me()).memberships.length, 14);

  // A revoked owner cannot keep the last independently invited admin from
  // being counted as the last administrator, even with an active member row.
  const adminEmail = "team@juniper.example";
  const admin = await signIn(adminEmail);
  await db().doc(`identity_users/${admin.uid}`).set({ email: adminEmail, tenantIds: [last], activeTenantId: last });
  await db().doc(`identity_agencies/${last}/members/${admin.uid}`).set({
    name: "Juniper Team", email: adminEmail, role: "admin", active: true,
  });
  const ownerActive = async () => (await firestoreMembers(db())(last)).find(m => m.id === uid).active;
  const stepDown = () => call(`/identity/members/${admin.uid}/role`, { cookie: admin.cookie, body: { role: "manager" } });
  assert.equal(await ownerActive(), false);
  assert.equal((await json(await stepDown(), 409)).error, "last_admin");
  await source.update({ offices });
  assert.equal(await ownerActive(), true);
  await json(await stepDown(), 200);

  const other = db().doc(`officeAssignments/${stranger.uid}`);
  const pair = offices.slice(0, 2).map(o => ({ ...o, id: "new-" + o.id }));
  await other.set({ email, appId: "directory", offices: pair });
  const otherMe = async () => json(await call("/directory/identity/me", { cookie: stranger.cookie }), 200);
  assert.equal((await otherMe()).officeOffer, undefined);
  await other.update({ email: "other@juniper.example" });
  const otherOffer = (await otherMe()).officeOffer;
  const selection = { offer: otherOffer.offer, ids: [pair[0].id] };
  await json(await accept(selection, stranger.cookie), 200);
  assert.equal((await otherMe()).memberships.length, 1);
  assert.equal((await otherMe()).officeOffer, undefined);
  assert.equal((await accept({ ...selection, ids: [pair[1].id] }, stranger.cookie)).status, 409);
  assert.equal((await db().doc(`identity_agencies/${otherOffer.offices[1].tenantId}`).get()).exists, false);

  // Accepting a changed list, then returning to the first one, must not offer it again.
  const third = { ...offices[2], id: "new-" + offices[2].id };
  await other.update({ offices: [pair[0], third] });
  const changed = (await otherMe()).officeOffer;
  await json(await accept({ offer: changed.offer, ids: [pair[0].id, third.id] }, stranger.cookie), 200);
  await other.update({ offices: pair });
  assert.equal((await otherMe()).officeOffer, undefined);
  // A list that has not been answered still offers the excluded office.
  await other.update({ offices: [...pair, third] });
  const wider = (await otherMe()).officeOffer;
  await json(await accept({ offer: wider.offer, ids: [...pair, third].map(o => o.id) }, stranger.cookie), 200);
  assert.equal((await otherMe()).memberships.length, 3);
});

test("an office changes owner, follows its owner's email and fails closed on a rollback", async (t) => {
  const old = process.env.AMS_OFFICE_APP;
  t.after(() => { if (old === undefined) delete process.env.AMS_OFFICE_APP; else process.env.AMS_OFFICE_APP = old; });
  process.env.AMS_OFFICE_APP = "directory";
  const offices = ["one", "two"].map(n => ({ id: "cedar-" + n, name: "Cedar Agency", street: n + " Cedar Way", timeZone: "America/Chicago" }));
  const person = async (email) => ({ email, ...await signIn(email) });
  const give = (p, list) => db().doc(`officeAssignments/${p.uid}`).set({ email: p.email, appId: "directory", offices: list });
  const me = async (p) => json(await call("/directory/identity/me", { cookie: p.cookie }), 200);
  const accept = async (p, status = 200) => {
    const { officeOffer } = await me(p);
    return json(await call("/directory/identity/offices", { cookie: p.cookie, body: {
      offer: officeOffer.offer, ids: officeOffer.offices.map(o => o.id), acceptTerms: "v1",
    } }), status);
  };
  const open = async (p, tenant) => (await call("/ams/session", { cookie: p.cookie, headers: { "X-OpenAMS-Tenant": tenant } })).status;
  const first = await person("first@cedar.example"), next = await person("next@cedar.example"), staff = await person("staff@cedar.example");
  await give(first, offices);
  const tenants = (await me(first)).officeOffer.offices.map(o => o.tenantId);
  await accept(first);
  const member = (p, tenant) => db().doc(`identity_agencies/${tenant}/members/${p.uid}`);
  // A version that doesn't check assignments reads only `active`, and must refuse.
  const stored = (await member(first, tenants[0]).get()).data();
  assert.equal(stored.active, false);
  assert.equal(stored.officeActive, true);
  await json(await call("/ams/commands", { cookie: first.cookie, body: {
    id: randomUUID(), kind: "accounts", action: "create", data: { name: "Cedar Test Bakery" }, reason: "Fixture",
  } }), 200);

  // Nobody takes an office while its owner is still assigned.
  await give(next, offices.slice(0, 1));
  assert.equal((await accept(next, 409)).error, "office_conflict");
  assert.equal((await member(next, tenants[0]).get()).exists, false);
  await give(first, offices.slice(1));
  await accept(next);
  assert.equal(await open(next, tenants[0]), 200);
  assert.equal(await open(first, tenants[0]), 403);
  assert.equal(await open(first, tenants[1]), 200);

  // An invited teammate can become the owner, but not once deactivated here.
  const invited = { name: "Cedar Staff", email: staff.email, role: "member", active: false };
  await member(staff, tenants[1]).set(invited);
  await db().doc(`identity_users/${staff.uid}`).set({ tenantIds: [tenants[1]], activeTenantId: tenants[1] });
  await give(first, []);
  await give(staff, offices.slice(1));
  assert.equal((await accept(staff, 409)).error, "office_conflict");
  await member(staff, tenants[1]).update({ active: true });
  await accept(staff);
  assert.equal((await me(staff)).membership.role, "admin");
  assert.equal((await me(staff)).officeOffer, undefined);

  // The same account keeps its office under a new verified email, only if it is assigned.
  await getAuth(app).updateUser(next.uid, { email: "renamed@cedar.example", emailVerified: true });
  const renamed = await person("renamed@cedar.example");
  assert.equal(renamed.uid, next.uid);
  assert.equal(await open(renamed, tenants[0]), 403);
  await give(renamed, offices.slice(0, 1));
  assert.equal(await open(renamed, tenants[0]), 200);
  assert.equal((await member(renamed, tenants[0]).get()).get("email"), renamed.email);
  assert.equal((await firestoreMembers(db())(tenants[0])).find(m => m.id === renamed.uid).active, true);
  await give(renamed, []);
  assert.equal(await open(renamed, tenants[0]), 403);
});

test("remote offices are opt-in, rechecked at acceptance and never cached across requests", { timeout: 30_000 }, async (t) => {
  const email = "desk@marsh.example";
  const { uid, cookie } = await signIn(email);
  const other = await signIn("other@marsh.example");
  const key = randomUUID();
  const subject = createHmac("sha256", key).update(email).digest("hex");
  const url = "https://directory.example/offices";
  for (const [name, value] of Object.entries({
    AMS_OFFICE_APP: "directory", AMS_OFFICE_SOURCE_KEY: key,
    AMS_OFFICE_SOURCE_SUBJECTS: subject, AMS_OFFICE_SOURCE_URL: url,
  })) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
  const offices = Array.from({ length: 15 }, (_, i) => ({
    id: "marsh-" + i, name: "Marsh Agency", street: i + " Pine Lane", timeZone: "America/Chicago",
  }));
  let data = { subject, appId: "directory", offices };
  const original = globalThis.fetch;
  let reads = 0;
  let gate = null;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    if (String(input) !== url) return original(input, init);
    reads++;
    assert.deepEqual(JSON.parse(init.body), { subject });
    assert.equal(init.headers.authorization, "Bearer " + key);
    assert.equal(init.redirect, "error");
    if (gate) await new Promise((resolve) => gate.push(resolve));
    return data ? Response.json(data) : new Response(null, { status: 500 });
  });
  const me = async () => json(await call("/directory/identity/me", { cookie }), 200);
  await json(await call("/directory/identity/me", { cookie: other.cookie }), 200);
  assert.equal(reads, 0);
  const { officeOffer } = await me();
  const accept = () => call("/directory/identity/offices", { cookie, body: {
    ids: offices.map(o => o.id), offer: officeOffer.offer, acceptTerms: "v1",
  } });
  data.offices = offices.slice(1);
  assert.equal((await json(await accept(), 409)).error, "offices_changed");
  data.offices = offices;
  await json(await accept(), 200);
  reads = 0;
  assert.equal((await me()).memberships.length, 15);
  assert.equal(reads, 1);
  const carrier = await json(await call("/ams/carrier-files/key", { cookie, body: {} }), 201);
  data.offices = [];
  assert.equal((await me()).memberships.length, 0);
  data.subject = "other";
  assert.equal((await call("/directory/identity/me", { cookie })).status, 503);
  data = null;
  assert.equal((await call("/directory/identity/me", { cookie })).status, 503);
  const first = officeOffer.offices[0].tenantId;
  const guest = { name: "Team", email: "other@marsh.example", active: true, role: "admin" };
  await db().doc(`identity_users/${other.uid}`).set({ activeTenantId: first, tenantIds: [first] });
  await db().doc(`identity_agencies/${first}/members/${other.uid}`).set(guest);
  await assert.rejects(firestoreMembers(db())(first), { status: 503, code: "offices_unavailable" });
  const list = await json(await call("/identity/members", { cookie: other.cookie }), 200);
  const owner = list.members.find(m => m.id === uid);
  assert.equal(owner.active, false);
  assert.equal(owner.assignmentStatus, "unavailable");
  await json(await call("/ams/session", { cookie: other.cookie }), 200);
  assert.equal((await json(await call("/ams/session", { cookie }), 503)).error, "offices_unavailable");
  // The owner's carrier key can't be verified in an outage. That must not lock out
  // an invited manager, and the key itself must still be refused.
  const otherMember = db().doc(`identity_agencies/${first}/members/${other.uid}`);
  for (const role of ["member", "manager"]) {
    await otherMember.update({ role });
    const session = await json(await call("/ams/session", { cookie: other.cookie }), 200);
    assert.equal(session.carrierFilesEnabled, role === "manager");
  }
  // Both owner lookups are in flight together, so a slow source is waited for once.
  gate = [];
  const slow = call("/ams/session", { cookie: other.cookie });
  while (gate.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  const waiting = gate;
  gate = null;
  for (const release of waiting) release();
  await json(await slow, 200);
  const upload = await call("/carrier-files", {
    cookie: carrier.key, body: "fixture", headers: { "content-type": "application/octet-stream", "x-file-name": "fixture.dat" },
  });
  assert.equal(upload.status, 503);
  await otherMember.update({ role: "admin" });
  const change = await call(`/identity/members/${other.uid}/role`, { cookie: other.cookie, body: { role: "manager" } });
  assert.equal((await json(change, 503)).error, "offices_unavailable");
  // A separate membership remains selectable without treating an outage as a revocation.
  await db().doc("identity_agencies/independent").set({ name: "Independent", timeZone: "America/Chicago" });
  await db().doc(`identity_agencies/independent/members/${uid}`).set({ ...guest, email });
  await db().doc(`identity_users/${uid}`).update({ tenantIds: [first, "independent"] });
  const partial = await me();
  assert.equal(partial.officesUnavailable, true);
  assert.deepEqual(partial.memberships.map(m => m.tenantId), ["independent"]);
  assert.equal(partial.membership, null);
  await json(await call("/identity/active-tenant", { cookie, body: { tenantId: "independent" } }), 200);
  assert.equal((await me()).membership.tenantId, "independent");
});
