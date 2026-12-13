// Narrow screens: the workspace's content comes first. A compact top bar names the agency and
// its menu button opens the sidebar as a drawer; wide screens never show either.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseConnectedApps } from "@openams/contracts/connected-apps";
import type { IdentityMe } from "../src/features/agency/identity-model";
import { NARROW_WORKSPACE_QUERY } from "../src/features/agency/workspace-menu";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { AgencySwitcher, FreeAgencyWorkspace } = await import("../src/features/agency/workspace");
const { PortalMenuButton } = await import("../src/features/agency/themes/portal-parts");

const listing = parseConnectedApps(JSON.stringify([{
  id: "listing", label: "Sample Listing", url: "https://listing.example/start", openWhilePending: true,
}]), "https://workspace.example", false)[0]!;
const membership = {
  tenantId: "fixture-first", role: "admin" as const, active: true, name: "Fixture owner", agencyName: "First Fixture Agency",
};
const me: IdentityMe = {
  uid: "fixture-owner", email: "owner@example.test", setupAvailable: true, signup: "open", membership,
  access: { state: "pending", message: null }, activeTenantId: membership.tenantId, pendingInvitations: [],
  memberships: [
    { ...membership, access: { state: "pending", message: null } },
    { tenantId: "fixture-second", agencyName: "Second Fixture Agency", role: "admin", access: { state: "pending", message: null } },
  ],
};
const action = async () => {};
const switcher = createElement(AgencySwitcher, { me, switchTenant: action, addAgency: () => {} });
const shell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, {
  me, membership, apps: [listing], switcher, signOut: action, activate: action,
}));

// The top bar comes first: the agency's name and a menu button wired to the sidebar.
const topBar = shell.match(/<header class="agency-free-topbar">.*?<\/header>/)?.[0] ?? "";
assert.match(topBar, /<strong class="agency-free-topbar-name">First Fixture Agency<\/strong>/);
assert.match(topBar, /<button type="button" class="agency-menu-button" aria-label="Open menu" aria-controls="agency-free-sidebar" aria-expanded="false">/);
const at = (pattern: RegExp) => shell.search(pattern);
assert.ok(at(/agency-free-topbar/) < at(/<aside id="agency-free-sidebar"/), "top bar before the sidebar");
assert.ok(at(/<aside id="agency-free-sidebar"/) < at(/<main /), "the sidebar (drawer) before the content, as on wide screens");
// Closed: a plain sidebar, nothing inert, no scrim. Open, it is a modal "Menu" dialog (workspace-menu.ts).
assert.match(shell, /<aside id="agency-free-sidebar" class="agency-sidebar">/);
assert.doesNotMatch(shell, /inert|agency-menu-scrim|aria-modal|role="dialog"/);
// The agency leads in both layouts. OpenAMS appears as a tool, not a separate banner.
assert.match(topBar, /class="agency-switcher-avatar"[^>]*>FF<\/span>/);
assert.doesNotMatch(topBar, /agency-mark/);
const drawer = shell.slice(at(/<aside /), at(/<\/aside>/));
assert.match(drawer, /<div class="agency-free-identity"><div class="agency-switcher">/);
assert.ok(drawer.indexOf("First Fixture Agency") < drawer.indexOf("Close menu"));
assert.doesNotMatch(drawer, /agency-brand/);
assert.match(drawer, /<button type="button" class="agency-menu-close" aria-label="Close menu">/);
for (const label of ["Switch agency", "Add another agency", "Available", "Sample Listing", "Team", "Our Other Tools", "OpenAMS", "Agency Tools", "Sign out"])
  assert.ok(drawer.includes(label), label);

// The full workspace's menu button names the sidebar it opens.
assert.match(renderToStaticMarkup(createElement(PortalMenuButton)), /aria-controls="agency-sidebar" aria-expanded="false" aria-label="Open menu"/);

// Styles: the top bar, close button and scrim exist only below the breakpoint; there the sidebar
// is hidden until it opens as a fixed drawer. Wide screens keep the sidebar as it was.
const css = readFileSync(new URL("../src/features/agency/connected-app-layout.css", import.meta.url), "utf8");
/** Top-level blocks: [prelude, body]. */
function blocks(text: string) {
  const found: [string, string][] = [];
  let depth = 0, start = 0, open = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "{" && depth++ === 0) open = index;
    else if (text[index] === "}" && --depth === 0) {
      found.push([text.slice(start, open).replace(/\/\*[\s\S]*?\*\//g, "").trim(), text.slice(open + 1, index)]);
      start = index + 1;
    }
  }
  return found;
}
assert.equal(NARROW_WORKSPACE_QUERY, "(max-width: 780px)");
const narrow = blocks(css).filter(([prelude]) => prelude === `@media ${NARROW_WORKSPACE_QUERY}`).map(([, body]) => body).join("\n");
const wide = blocks(css).filter(([prelude]) => !prelude.startsWith("@media"));
const narrowParts = /agency-free-topbar|agency-menu-(?:button|close|scrim)/;
assert.ok(wide.some(([prelude, body]) =>
  prelude.replace(/\s+/g, " ") === ".agency-free-topbar, .agency-menu-close, .agency-menu-scrim" && /display:\s*none/.test(body)));
for (const [prelude, body] of wide)
  if (narrowParts.test(prelude)) assert.doesNotMatch(body, /display:\s*(?!none)\S/, `${prelude} stays hidden on wide screens`);
const rule = (selector: string) => blocks(narrow).find(([prelude]) => prelude === selector)?.[1] ?? "";
assert.match(rule("html .agency-app.agency-free-workspace .agency-sidebar"), /display:\s*none/);
const open = rule("html .agency-app.agency-free-workspace .agency-sidebar[data-open]");
for (const declaration of [/position:\s*fixed/, /display:\s*flex/, /flex-direction:\s*column/, /overflow-y:\s*auto/])
  assert.match(open, declaration);
assert.match(rule("html .agency-app.agency-free-workspace .agency-free-topbar"), /display:\s*flex/);
// The full workspace keeps the agency switcher in its drawer rather than above the content.
assert.match(narrow, /:not\(\[data-portal-nav="open"\]\) \.agency-app:not\(\.agency-free-workspace\) \.agency-sidebar > \.agency-switcher \{\s*display:\s*none/);

console.log("Narrow workspace: top bar first, sidebar as a drawer, wide layout untouched.");
