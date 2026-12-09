import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { connectedAppAccess, connectedAppEntry } from "@openams/contracts/connected-apps";
import { issueConnectedAppGrant, readConnectedAppGrant } from "@openams/contracts/connected-app-grant";
import { applyAppRules, effectiveApps, parseConnectedApps } from "../src/lib/connected-apps";
import { connectedAppSigner } from "../src/lib/server/connected-app-signing";

const host = "https://workspace.example";
const entry = { id: "sample-app", label: "Sample app", url: "https://tool.example/work" };
const parse = (value: unknown) => parseConnectedApps(JSON.stringify(value), host, false);

assert.deepEqual(parseConnectedApps("", undefined, false), []);
assert.equal(parse([entry])[0].origin, "https://tool.example");
assert(!parse([entry])[0].roles.includes("viewer"));
for (const url of [host, "http://tool.example", "https://me@tool.example", "https://tool.example/?x=1", "https://tool.example/#x"]) {
  assert.throws(() => parse([{ ...entry, url }]));
}
assert.throws(() => parse([entry, entry]));
assert.throws(() => parse([{ ...entry, roles: ["owner"] }]));

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const signer = connectedAppSigner(pem);
const grantTime = 1_800_000_000_000;
const grant = issueConnectedAppGrant({
  app: entry.id, user: "fictional-user", agency: "fictional-agency", role: "member",
}, pem, host, grantTime);
assert.equal(readConnectedAppGrant(grant, entry.id, pem, host, grantTime)?.user, "fictional-user");
assert.equal(readConnectedAppGrant(grant, "another-app", pem, host, grantTime), null);
assert.equal(readConnectedAppGrant(grant, entry.id, pem, "https://different.example", grantTime), null);
assert.equal(readConnectedAppGrant(grant, entry.id, pem, host, grantTime + 300_000), null);
// The grant key comes from the key, not its formatting.
assert.equal(readConnectedAppGrant(grant, entry.id, pem.replace(/\n/g, "\\n"), host, grantTime)?.role, "member");
assert.equal(parse([{ ...entry, authorization: true }])[0].authorization, true);
const claims = {
  iss: host, aud: "https://tool.example", app: entry.id,
  sub: "fictional-user", agency: "fictional-agency", agency_name: "Fictional agency",
  role: "member", email: "producer@agency.example", name: "Fictional producer",
  access: "read_only" as const,
};
const { token, expiresAt } = signer.issue(claims, 1_800_000_000_000);
const [header, payload, signature] = token.split(".");
const decode = (value: string) => JSON.parse(Buffer.from(value, "base64url").toString());
const { iat, exp, jti, ...body } = decode(payload);
assert.deepEqual(body, claims);
assert.deepEqual(decode(header), { alg: "ES256", typ: "JWT", kid: signer.jwk.kid });
assert.equal(exp - iat, 60);
assert.equal(expiresAt, new Date(exp * 1000).toISOString());
assert.match(jti, /^[\w-]{22}$/);
assert.notEqual(decode(signer.issue(claims).token.split(".")[1]).jti, jti);
assert(!("d" in signer.jwk));
assert(verify("sha256", Buffer.from(`${header}.${payload}`), {
  key: createPublicKey({ key: signer.jwk, format: "jwk" }),
  dsaEncoding: "ieee-p1363",
}, Buffer.from(signature, "base64url")));

assert.equal(parse([{ ...entry, position: 1 }])[0].position, 1);
for (const position of [0, -1, 1.5, 129])
  assert.throws(() => parse([{ ...entry, position }]));

const registered = parse([{ ...entry, roles: ["admin", "member"] }]);
const rule = { id: entry.id, position: 2, roles: ["admin", "viewer"] as ("admin" | "viewer")[] };
assert.deepEqual(applyAppRules(registered, [rule])[0].roles, ["admin"]);
assert.equal(applyAppRules(registered, [rule])[0].position, 2);
assert.deepEqual(applyAppRules(registered, [{ ...rule, roles: [] }])[0].roles, []);
assert.deepEqual(applyAppRules(registered, [{ ...rule, id: "unregistered" }]), registered);
// An app for listed agencies is off without a rule and follows the rule when there is one.
const listed = parse([{ ...entry, roles: ["admin", "member"], agencies: "listed" }]);
assert.deepEqual(applyAppRules(listed, [])[0].roles, []);
assert.deepEqual(applyAppRules(listed, [{ id: "unregistered", roles: ["admin"] }])[0].roles, []);
assert.deepEqual(applyAppRules(listed, [{ id: entry.id, roles: ["member", "viewer"] }])[0].roles, ["member"]);
assert.equal(parse([entry])[0].agencies, "all");
assert.throws(() => parse([{ ...entry, agencies: "some" }]));
// A rule without a position keeps the registered one.
const placed = parse([{ ...entry, position: 3, roles: ["admin", "member"] }]);
assert.equal(applyAppRules(placed, [{ id: entry.id, roles: ["member"] }])[0].position, 3);
assert.deepEqual(applyAppRules(placed, [{ id: entry.id, roles: ["member"] }])[0].roles, ["member"]);

// Unreadable stored rules turn every app off; no access record keeps the registered apps.
assert.deepEqual(effectiveApps(registered, { apps: null, appsUnavailable: true })[0].roles, []);
assert.deepEqual(effectiveApps(registered, null)[0].roles, ["admin", "member"]);
assert.deepEqual(effectiveApps(listed, null)[0].roles, []);
assert.deepEqual(effectiveApps(registered, { apps: [{ id: entry.id, roles: ["member"] }] })[0].roles, ["member"]);


assert.equal(parse([entry])[0].openWhilePending, false);
assert.throws(() => parse([{ ...entry, openWhilePending: "true" }]));
// The flag's earlier name is still read; both names may not disagree.
assert.equal(parse([{ ...entry, availableWithoutPlan: true }])[0].openWhilePending, true);
assert.equal(parse([{ ...entry, availableWithoutPlan: true, openWhilePending: true }])[0].openWhilePending, true);
assert.throws(() => parse([{ ...entry, availableWithoutPlan: false, openWhilePending: true }]));
assert.equal("availableWithoutPlan" in parse([{ ...entry, availableWithoutPlan: true }])[0], false);
// Entry links are opt-in: absent unless set to true.
assert.equal(parse([entry])[0].entryLinks, undefined);
assert.equal(parse([{ ...entry, entryLinks: true }])[0].entryLinks, true);
assert.throws(() => parse([{ ...entry, entryLinks: false }]));
const [free] = parse([{ ...entry, agencies: "listed", position: 3, authorization: true, openWhilePending: true }]);
assert.equal(free.openWhilePending, true);
assert.equal(free.agencies, "listed");
assert.equal(free.position, 3);
assert.equal(free.authorization, true);
const rules = [{ id: free.id, roles: ["member" as const] }];
for (const state of ["active", "pending", "read_only"] as const) {
  assert.deepEqual(connectedAppAccess(free, "member", { state, apps: rules }), { access: "active", coreAccess: state });
}
assert.equal(connectedAppAccess(free, "member", { state: "suspended", apps: rules }), null);

// An icon and a preview are optional, checked, and stored only when set.
assert.equal(parse([entry])[0].icon, undefined);
assert.deepEqual(connectedAppEntry(parse([entry])[0]), { ...entry, roles: parse([entry])[0].roles, agencies: "all" });
const preview = { description: "A sample description.", demoUrl: "https://demo.example/tour" };
const [shown] = parse([{ ...entry, icon: "store", preview }]);
assert.equal(shown.icon, "store");
assert.deepEqual(shown.preview, preview);
assert.deepEqual(connectedAppEntry(shown).preview, preview);
assert.equal(connectedAppEntry(shown).icon, "store");
assert.equal(parse([{ ...entry, preview: { description: "  Trimmed.  " } }])[0].preview?.description, "Trimmed.");
for (const bad of [
  { icon: "rocket" }, { preview: {} }, { preview: { description: " " } }, { preview: { description: "x".repeat(241) } },
  { preview: { description: "Sample.", demoUrl: "http://demo.example" } },
  { preview: { description: "Sample.", demoUrl: "https://me:secret@demo.example" } },
  { preview: { description: "Sample.", link: "https://demo.example" } },
]) assert.throws(() => parse([{ ...entry, ...bad }]), JSON.stringify(bad));
assert.equal(connectedAppAccess(free, "viewer", { state: "pending", apps: rules }), null);
assert.equal(connectedAppAccess(free, "member", { state: "pending", apps: [] }), null);
assert.equal(connectedAppAccess(free, "member", { state: "pending", apps: rules, appsUnavailable: true }), null);
