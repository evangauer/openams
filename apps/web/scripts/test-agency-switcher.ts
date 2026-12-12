// The agency switcher: initials and a steady color for each agency, keyboard movement in its
// menu, and the menu's markup (agency-switcher.tsx). Fictional agencies only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AGENCY_TONES, agencyInitials, agencyTone, menuFocusIndex, menuTypeaheadIndex,
} from "../src/features/agency/agency-switcher-model";
import type { IdentityMe } from "../src/features/agency/identity-model";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { AgencySwitcher } = await import("../src/features/agency/agency-switcher");

// Initials: the first letters of the first two words that name the agency.
for (const [name, initials] of [
  ["Harbor Agency", "HA"],
  ["Sample Insurance Group (Demo)", "SI"],
  ["The Fixture Agency", "FA"],
  ["Fixture & Sons", "FS"],
  ["fixture", "F"],
  ["  north-star   brokers ", "NS"],
  ["ÉCLAIR Assurance", "ÉA"],
  ["1st Fixture Agency", "1F"],
  ["\"Quoted\" Fixture", "QF"],
  ["(Demo)", "?"],
  ["", "?"],
] as const) assert.equal(agencyInitials(name), initials, name);

// A color per agency: from its tenant ID only, the same every time, spread over every tone.
assert.equal(agencyTone("fixture-first"), agencyTone("fixture-first"));
const tones = new Set(Array.from({ length: 60 }, (_, index) => agencyTone(`fixture-${index}`)));
assert.equal(tones.size, AGENCY_TONES);
for (const tone of tones) assert.ok(Number.isInteger(tone) && tone >= 0 && tone < AGENCY_TONES);
assert.equal(agencyTone("x", 1), 0);
// Every tone has a style, readable on the light sidebars and on the twilight one.
const css = readFileSync(new URL("../src/features/agency/connected-app-layout.css", import.meta.url), "utf8");
for (let tone = 0; tone < AGENCY_TONES; tone++)
  assert.ok(tone === 1 || css.includes(`.agency-switcher-avatar[data-tone="${tone}"]`), `tone ${tone}`);
assert.match(css, /\[data-scheme="twilight"\] \.agency-sidebar \.agency-switcher-trigger \{/);

// Keyboard: arrows wrap, Home and End jump, other keys aren't the menu's.
assert.equal(menuFocusIndex("ArrowDown", 0, 3), 1);
assert.equal(menuFocusIndex("ArrowDown", 2, 3), 0);
assert.equal(menuFocusIndex("ArrowUp", 0, 3), 2);
assert.equal(menuFocusIndex("ArrowUp", -1, 3), 2);
assert.equal(menuFocusIndex("ArrowDown", -1, 3), 0);
assert.equal(menuFocusIndex("Home", 2, 3), 0);
assert.equal(menuFocusIndex("End", 0, 3), 2);
assert.equal(menuFocusIndex("Enter", 0, 3), null);
assert.equal(menuFocusIndex("ArrowDown", 0, 0), null);
// Type-ahead: the next item starting with the letters, wrapping, case-insensitive.
const labels = ["Harbor Agency", "Second Fixture Agency", "Sample Agency", "Add another agency"];
assert.equal(menuTypeaheadIndex(labels, "s", 0), 1);
assert.equal(menuTypeaheadIndex(labels, "s", 1), 2);
assert.equal(menuTypeaheadIndex(labels, "s", 2), 1);
assert.equal(menuTypeaheadIndex(labels, "sa", 0), 2);
assert.equal(menuTypeaheadIndex(labels, "H", -1), 0);
assert.equal(menuTypeaheadIndex(labels, "z", 0), null);
assert.equal(menuTypeaheadIndex(labels, "", 0), null);

// Markup: a menu button with the avatar, the name and a chevron, and no label or text around it.
const first = { tenantId: "fixture-first", role: "admin" as const, active: true, name: "Fixture owner", agencyName: "Harbor Agency" };
const me: IdentityMe = {
  uid: "fixture-owner", email: "owner@example.test", setupAvailable: true, signup: "open", membership: first,
  pendingInvitations: [], memberships: [
    { ...first, access: { state: "pending", message: null } },
    { tenantId: "fixture-second", agencyName: "Second Fixture Agency", role: "member", access: { state: "active", message: null } },
  ],
};
const switchTenant = async () => {};
const markup = renderToStaticMarkup(createElement(AgencySwitcher, {
  me, switchTenant, addAgency: () => {}, showInvitations: () => {},
}));
const trigger = markup.match(/<button[^>]*class="agency-switcher-trigger"[^>]*>(.*?)<\/button>/)?.[0] ?? "";
assert.match(trigger, /aria-haspopup="menu" aria-expanded="false" aria-controls="([^"]+)"/);
assert.match(trigger, new RegExp(`<span class="agency-switcher-avatar" data-tone="${agencyTone("fixture-first")}" aria-hidden="true">HA</span>`));
assert.match(trigger, /<span class="agency-switcher-name" title="Harbor Agency">Harbor Agency<\/span>/);
assert.match(trigger, /lucide-chevron-down/);
assert.doesNotMatch(markup, /<label|<select|<small/);
// The menu: each agency (the current one checked), then a divider and the actions, closed for now.
const menuId = trigger.match(/aria-controls="([^"]+)"/)![1];
assert.match(markup, new RegExp(`<div id="${menuId}" class="agency-switcher-menu" role="menu" aria-label="Agencies" hidden="">`));
const items = [...markup.matchAll(/<button type="button" role="(menuitem(?:radio)?)"(?: aria-checked="(true|false)")? tabindex="-1"[^>]*>(.*?)<\/button>/g)]
  // Compare the individual text nodes rendered for these fixed fixtures.
  .map(([, role, checked, body]) => {
    const nodes = Array.from(`>${body}<`.matchAll(/>([^<>]+)</g), (match) => match[1]);
    return [role, checked ?? null, nodes];
  });
assert.deepEqual(items, [
  ["menuitemradio", "true", ["HA", "Harbor Agency"]],
  ["menuitemradio", "false", ["SF", "Second Fixture Agency"]],
  ["menuitem", null, ["Add another agency"]],
  ["menuitem", null, ["Agency invitations"]],
]);
assert.equal((markup.match(/role="separator"/g) ?? []).length, 1);
assert.match(markup, /aria-checked="true"[^>]*>(?:(?!<\/button>).)*lucide-check/);
// Without actions there is no divider; an agency missing from the list still shows as current.
const plain = renderToStaticMarkup(createElement(AgencySwitcher, {
  me: { ...me, memberships: [me.memberships![1]] }, switchTenant,
}));
assert.doesNotMatch(plain, /role="separator"|Add another agency|Agency invitations/);
assert.match(plain, /aria-label="Switch agency: Harbor Agency"/);
assert.match(plain, /role="menuitemradio" aria-checked="true"[^>]*>(?:(?!<\/button>).)*Harbor Agency/);
assert.match(plain, /role="menuitemradio" aria-checked="false"[^>]*>(?:(?!<\/button>).)*Second Fixture Agency/);

console.log("Agency switcher: initials, colors, keyboard movement and menu markup verified.");
