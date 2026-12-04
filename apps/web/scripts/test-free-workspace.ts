import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Home } from "lucide-react";
import { parseConnectedApps } from "@openams/contracts/connected-apps";
import { freeWorkspaceRoute } from "../src/features/agency/free-workspace-model";
import type { IdentityMe } from "../src/features/agency/identity-model";
import {
  captureListingEntry, clearListingEntry, listingEntryFor, listingEntryFromUrl,
  markListingLanded, sendListingContext,
} from "../src/features/agency/listing-entry";

// This test renders the React shell in Node. The browser's CSS imports have no effect here.
registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { AgencySwitcher, FeaturePreview, FreeAgencyWorkspace } = await import("../src/features/agency/workspace");

const origin = "https://workspace.example";
const listing = parseConnectedApps(JSON.stringify([{
  id: "listing", label: "Sample Listing", url: "https://listing.example/start", availableWithoutPlan: true,
}]), origin, false)[0]!;
const otherApp = { ...listing, id: "sample-app", label: "Sample app" };
const previews = ["home", "accounts", "renewals", "reports"];
assert.equal(freeWorkspaceRoute("", [otherApp, listing], previews), "app/listing");
assert.equal(freeWorkspaceRoute("#accounts/account-fixture", [listing], previews), "app/listing");
assert.equal(freeWorkspaceRoute("#app/unavailable", [listing], previews), "app/listing");
assert.equal(freeWorkspaceRoute("#reports", [listing], previews), "reports");
assert.equal(freeWorkspaceRoute("#team", [listing], previews), "team");
assert.equal(freeWorkspaceRoute("", [otherApp], previews), "app/sample-app");

const membership = {
  tenantId: "fixture-first", role: "admin" as const, active: true, name: "Fixture owner", agencyName: "First Fixture Agency",
};
const me: IdentityMe = {
  uid: "fixture-owner", email: "owner@example.test", setupAvailable: true, signup: "open", membership,
  access: { state: "pending", message: null }, activeTenantId: membership.tenantId, pendingInvitations: [],
  memberships: [
    { ...membership, access: { state: "pending", message: null } },
    { tenantId: "fixture-second", agencyName: "Second Fixture Agency", role: "member", access: { state: "active", message: null } },
  ],
};
const action = async () => {};
const switcher = createElement(AgencySwitcher, { me, switchTenant: action, addAgency: () => {} });
const shell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, { me, membership, apps: [listing], switcher, upgrade: action, signOut: action }));
for (const label of ["Included Free", "Sample Listing", "Team", "OpenAMS (Preview)", "My day", "Accounts", "Renewals",
  "Certificates", "Reports", "Unlock OpenAMS", "Start free trial", "Add another agency", "Second Fixture Agency"])
  assert.ok(shell.includes(label), label);
assert.match(shell, /<iframe[^>]+src="https:\/\/listing.example\/start"/);
assert.match(shell, /<option value="fixture-first" selected="">First Fixture Agency<\/option>/);
const preview = { label: "My day", description: "See what's due today.", icon: Home, demoUrl: "https://demo.example" };
const adminPreview = renderToStaticMarkup(createElement(FeaturePreview, { ...preview, upgrade: action }));
assert.match(adminPreview, /FEATURE PREVIEW/);
assert.match(adminPreview, /Start 14-day free trial/);
assert.match(adminPreview, /https:\/\/demo.example/);
assert.match(renderToStaticMarkup(createElement(FeaturePreview, preview)), /Ask your admin to upgrade/);

const query = `${origin}/?agency=Fixture&email=owner%40example.test&entry=listing&handoff=opaque-fixture`;
const fragment = `${origin}/?entry=listing#handoff=opaque-fixture`;
assert.equal(listingEntryFromUrl(query, 1)?.href, `${origin}/?agency=Fixture&email=owner%40example.test`);
assert.equal(listingEntryFromUrl(fragment, 1)?.entry.handoff, "opaque-fixture");
// Newer links carry the suggestion in the fragment too; only the token and flag are taken here.
const fragmentWithSuggestion = `${origin}/?entry=listing#handoff=opaque-fixture&email=owner%40example.test&agency=Fixture`;
assert.deepEqual(listingEntryFromUrl(fragmentWithSuggestion, 1), {
  entry: { savedAt: 1, email: "owner@example.test", handoff: "opaque-fixture" },
  href: `${origin}/#email=owner%40example.test&agency=Fixture`,
});
const store = new Map<string, string>();
const location = { href: query };
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => store.set(key, value),
  removeItem: (key: string) => store.delete(key),
} });
Object.defineProperty(globalThis, "window", { configurable: true, value: {
  location, history: { replaceState: (_state: unknown, _title: string, href: string) => { location.href = href; } },
} });
captureListingEntry();
assert.equal(listingEntryFor(me.email)?.handoff, "opaque-fixture");
assert.equal(listingEntryFor("different@example.test"), null);
assert.equal(listingEntryFromUrl(location.href, 1), null);
markListingLanded(me.email);
assert.equal(listingEntryFor(me.email)?.landed, true);

const messages: unknown[] = [];
const frame = { postMessage: (...args: unknown[]) => { messages.push(args); } };
const context = { openams: 1, type: "context", theme: "light" };
sendListingContext(frame, otherApp, "light", me.email);
sendListingContext(frame, listing, "light", "different@example.test");
sendListingContext(frame, listing, "light", me.email);
sendListingContext(frame, listing, "light", me.email);
assert.deepEqual(messages, [
  [context, listing.origin],
  [context, listing.origin],
  [{ ...context, handoff: "opaque-fixture" }, listing.origin],
  [context, listing.origin],
]);
assert.equal(listingEntryFor(me.email)?.handoff, undefined);
clearListingEntry();
assert.equal(listingEntryFor(me.email), null);
console.log("Free workspace default route, locked previews, agency switcher, and one-time listing context verified.");
