import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { connectedAppAccess, connectedAppEntry } from "@openams/contracts/connected-apps";
import { issueConnectedAppGrant, readConnectedAppGrant } from "@openams/contracts/connected-app-grant";
import { applyAppRules, effectiveApps, interestOrigin, parseConnectedApps, previewFrameOrigins } from "../src/lib/connected-apps";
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

// An interest assertion: who is interested, for the interest page, with no access and no grant.
const interestClaims = {
  iss: host, aud: "https://interest.example", app: entry.id, sub: "fictional-user", agency: "fictional-agency",
  agency_name: "Fictional agency", role: "member", email: "producer@agency.example", name: "Fictional producer",
};
const interestToken = signer.issueInterest(interestClaims, 1_800_000_000_000);
const [interestHeader, interestPayload, interestSignature] = interestToken.token.split(".");
const { iat: interestIat, exp: interestExp, jti: interestJti, ...interestBody } = decode(interestPayload);
assert.deepEqual(interestBody, { ...interestClaims, purpose: "interest" });
assert(!("access" in interestBody) && !("authorization_grant" in interestBody));
assert.equal(interestExp - interestIat, 60);
assert.match(interestJti, /^[\w-]{22}$/);
assert(verify("sha256", Buffer.from(`${interestHeader}.${interestPayload}`), {
  key: createPublicKey({ key: signer.jwk, format: "jwk" }), dsaEncoding: "ieee-p1363",
}, Buffer.from(interestSignature, "base64url")));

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

// A richer preview: a tagline, highlights, a framed public page and its own button.
const rich = {
  description: "A sample description.",
  demoUrl: "https://demo.example/tour",
  tagline: "Sample tagline",
  accent: "#b4482C",
  highlights: ["One sample point.", "Another sample point."],
  embedUrl: "https://media.example/walkthrough?autoplay=1",
  action: { label: "Turn on Sample app", url: "https://tool.example/start?from=preview" },
};
const [richApp] = parse([{ ...entry, preview: rich }]);
// A logo: a small image inlined as a base64 data: URL, kept exactly as registered.
const logo = "data:image/png;base64,iVBORw0KGgo=";
assert.equal(parse([{ ...entry, logo }])[0].logo, logo);
assert.deepEqual(parse([connectedAppEntry(parse([{ ...entry, logo }])[0])])[0].logo, logo);
for (const good of ["data:image/jpeg;base64,/9j/4AAQ", "data:image/webp;base64,UklGRg==", "data:image/svg+xml;base64,PHN2Zz4="])
  assert.equal(parse([{ ...entry, logo: good }])[0].logo, good);
for (const bad of ["", "https://tool.example/logo.png", "data:image/png,raw", "data:image/gif;base64,R0lGOD==",
  "data:text/html;base64,PHNjcmlwdD4=", "data:image/png;base64,abc def", "data:image/png;base64,abc\"onerror=\"x",
  `data:image/png;base64,${"A".repeat(16_384)}`, 7])
  assert.throws(() => parse([{ ...entry, logo: bad }]), JSON.stringify(bad).slice(0, 60));
assert.deepEqual(richApp.preview, rich);
// Stored and read back exactly: what an outside system sends is what it gets back.
assert.deepEqual(connectedAppEntry(richApp).preview, rich);
assert.deepEqual(parse([connectedAppEntry(richApp)])[0], richApp);
const trimmed = parse([{ ...entry, preview: {
  description: "Sample.", tagline: "  Padded  ", highlights: ["  Padded point.  "], action: { label: "  Go  ", url: "https://tool.example/" },
} }])[0].preview;
assert.deepEqual([trimmed?.tagline, trimmed?.highlights, trimmed?.action?.label], ["Padded", ["Padded point."], "Go"]);
assert.deepEqual(previewFrameOrigins([richApp, parse([entry])[0]]), ["https://media.example"]);
// An interest button: a pop-up page on its own origin, never with an action as well.
const interest = { label: "I'm interested", url: "https://interest.example/embed/interest" };
const [interestedApp] = parse([{ ...entry, preview: { description: "Sample.", interest } }]);
assert.deepEqual(interestedApp.preview?.interest, interest);
assert.deepEqual(parse([connectedAppEntry(interestedApp)])[0], interestedApp);
assert.equal(interestOrigin(interestedApp), "https://interest.example");
assert.equal(interestOrigin(parse([entry])[0]), null);
assert.deepEqual(previewFrameOrigins([interestedApp]), ["https://interest.example"]);
assert.equal(parse([{ ...entry, preview: { description: "Sample.", interest: { label: "  Yes  ", url: interest.url } } }])[0]
  .preview?.interest?.label, "Yes");
assert.equal(parseConnectedApps(JSON.stringify([{ ...entry, preview: { description: "Sample.",
  interest: { label: "Yes", url: "http://127.0.0.1:4700/interest" } } }]), host, true)[0].preview?.interest?.url,
"http://127.0.0.1:4700/interest");
for (const bad of [
  { interest: { label: "Yes" } }, { interest: { url: interest.url } }, { interest: { label: " ", url: interest.url } },
  { interest: { label: "x".repeat(41), url: interest.url } }, { interest: { label: "Yes", url: "http://interest.example/" } },
  { interest: { label: "Yes", url: "https://me:secret@interest.example/" } },
  { interest: { label: "Yes", url: "https://interest.example/#form" } }, { interest: { label: "Yes", url: `${host}/interest` } },
  // The app's own origin: an assertion for the page could be taken for one launching the app.
  { interest: { label: "Yes", url: "https://tool.example/interest" } },
  { interest: { label: "Yes", url: "http://127.0.0.1:4700/interest" } },
  { interest: { label: "Yes", url: interest.url, target: "_blank" } },
  { interest, action: { label: "Go", url: "https://tool.example/" } },
]) assert.throws(() => parse([{ ...entry, preview: { description: "Sample.", ...bad } }]), JSON.stringify(bad));

// Loopback http is for development only, as for app URLs.
const loopbackEmbed = { ...entry, preview: { description: "Sample.", embedUrl: "http://localhost:4600/demo" } };
assert.throws(() => parse([loopbackEmbed]));
assert.equal(parseConnectedApps(JSON.stringify([loopbackEmbed]), host, true)[0].preview?.embedUrl, "http://localhost:4600/demo");
const sample = { description: "Sample." };
for (const bad of [
  { tagline: "" }, { tagline: "   " }, { tagline: "x".repeat(41) },
  { accent: "" }, { accent: "b4482c" }, { accent: "#b44" }, { accent: "#b4482c80" }, { accent: "orange" },
  { accent: "#b4482c;background:url(x)" }, { accent: "var(--x)" },
  { highlights: [] }, { highlights: ["One.", "Two.", "Three.", "Four.", "Five."] }, { highlights: [" "] },
  { highlights: ["x".repeat(81)] }, { highlights: "One point." },
  { embedUrl: "not a url" }, { embedUrl: "http://media.example/walkthrough" },
  { embedUrl: "https://me:secret@media.example/walkthrough" }, { embedUrl: "https://media.example/walkthrough#start" },
  { embedUrl: "https://media.example/#" }, { embedUrl: `${host}/demo` }, { embedUrl: `https://media.example/${"x".repeat(1024)}` },
  { embedUrl: "http://localhost:4600/demo" },
  { action: { label: "Go" } }, { action: { url: "https://tool.example/" } }, { action: { label: " ", url: "https://tool.example/" } },
  { action: { label: "x".repeat(41), url: "https://tool.example/" } }, { action: { label: "Go", url: "http://tool.example/" } },
  { action: { label: "Go", url: "https://me:secret@tool.example/" } }, { action: { label: "Go", url: "javascript:alert(1)" } },
  { action: { label: "Go", url: "https://tool.example/", target: "_self" } },
  { action: { label: "Go", url: `https://tool.example/${"x".repeat(1024)}` } },
  { video: "https://media.example/walkthrough" },
]) assert.throws(() => parse([{ ...entry, preview: { ...sample, ...bad } }]), JSON.stringify(bad));
assert.equal(connectedAppAccess(free, "viewer", { state: "pending", apps: rules }), null);
assert.equal(connectedAppAccess(free, "member", { state: "pending", apps: [] }), null);
assert.equal(connectedAppAccess(free, "member", { state: "pending", apps: rules, appsUnavailable: true }), null);
