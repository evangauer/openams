import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Home } from "lucide-react";
import { parseConnectedApps } from "@openams/contracts/connected-apps";
import { freeWorkspaceRoute } from "../src/features/agency/free-workspace-model";
import type { IdentityMe } from "../src/features/agency/identity-model";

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
  id: "listing", label: "Sample Listing", url: "https://listing.example/start", openWhilePending: true,
}]), origin, false)[0]!;
const otherApp = { ...listing, id: "sample-app", label: "Sample app" };
const previews = ["home", "accounts", "renewals", "reports"];
// With no route, the first app (in sidebar order) opens.
assert.equal(freeWorkspaceRoute("", [otherApp, listing], previews), "app/sample-app");
assert.equal(freeWorkspaceRoute("", [listing, otherApp], previews), "app/listing");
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
const workspaceProps = { me, membership, apps: [listing], switcher, signOut: action };
const shell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, { ...workspaceProps, activate: action }));
for (const label of ["Available now", "Sample Listing", "Team", "OpenAMS (Preview)", "My day", "Accounts", "Renewals",
  "Certificates", "Reports", "Unlock OpenAMS", "Activate OpenAMS", "Add another agency", "Second Fixture Agency"])
  assert.ok(shell.includes(label), label);
assert.match(shell, /<h2>Available now<\/h2><nav aria-label="Available now">/);
assert.match(shell, /<iframe[^>]+src="https:\/\/listing.example\/start"/);
assert.match(shell, /<option value="fixture-first" selected="">First Fixture Agency<\/option>/);
const memberShell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, workspaceProps));
assert.match(memberShell, /Ask your administrator to activate OpenAMS/);
// A registered app this person can't open is listed, locked, only when it asked for a preview.
const locked = {
  ...otherApp, icon: "sparkles" as const,
  preview: { description: "A sample app description.", demoUrl: "https://tour.example/sample" },
};
assert.equal(freeWorkspaceRoute("#preview/sample-app", [listing], ["preview/sample-app", ...previews]), "preview/sample-app");
assert.equal(freeWorkspaceRoute("#preview/sample-app", [listing], previews), "app/listing");
assert.doesNotMatch(shell, /App previews/);
const lockedShell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, { ...workspaceProps, lockedApps: [locked] }));
assert.match(lockedShell, /<h2>Apps \(Preview\)<\/h2><nav aria-label="App previews"><button[^>]*><svg[^>]*lucide-sparkles/);
assert.match(lockedShell, /<nav aria-label="Available now"><button[^>]*><svg[^>]*lucide-blocks/);
assert.doesNotMatch(lockedShell, /tool\.example|tour\.example/);
const appPreview = renderToStaticMarkup(createElement(FeaturePreview, {
  eyebrow: "APP PREVIEW", label: locked.label, description: locked.preview.description, icon: Home,
  demoUrl: locked.preview.demoUrl, activate: action,
}));
assert.match(appPreview, /APP PREVIEW/);
assert.match(appPreview, /A sample app description\./);
assert.match(appPreview, /href="https:\/\/tour\.example\/sample"/);
const preview = { label: "My day", description: "See what's due today.", icon: Home, demoUrl: "https://demo.example" };
const adminPreview = renderToStaticMarkup(createElement(FeaturePreview, { ...preview, activate: action }));
const memberPreview = renderToStaticMarkup(createElement(FeaturePreview, preview));
assert.match(adminPreview, /FEATURE PREVIEW/);
assert.match(adminPreview, /Activate OpenAMS/);
assert.match(adminPreview, /https:\/\/demo.example/);
assert.match(memberPreview, /Ask your agency&#x27;s administrator to activate OpenAMS\./);
for (const markup of [shell, memberShell, lockedShell, adminPreview, memberPreview, appPreview])
  assert.doesNotMatch(markup.replace(/<[^>]*>/g, " "), /\b(?:trial|14-day|free|plan|upgrade)\b/i);

console.log("Workspace routing, previews, agency switching, and activation copy verified.");
