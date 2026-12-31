// Using the open agency switcher (agency-switcher.tsx) with a keyboard: search, Enter,
// arrows, and getting back to the search field from an item. Fictional agencies only.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { click, dom, get, getAll, goBack, mount, press, settle, type, type DomElement } from "./dom";
import { createElement } from "react";
import type { IdentityMe } from "../src/features/agency/identity-model";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { AgencySwitcher } = await import("../src/features/agency/agency-switcher");

const access = { state: "active" as const, message: null };
const office = (tenantId: string, officeLabel: string | undefined, agencyName = "Juniper Bay Agency") =>
  ({ tenantId, agencyName, officeLabel, role: "admin" as const, access });
const offices = [
  office("fixture-lake", "Lake Vale, 100 Fern Street"),
  office("fixture-mesa", "Mesa Point, 20 Alder Road"),
  office("fixture-pine", "Pine Harbor, 7 Fern Street"),
];
type Entries = NonNullable<IdentityMe["memberships"]>;
const identity = (memberships: Entries, selected?: string): IdentityMe => {
  const current = memberships.find(({ tenantId }) => tenantId === selected);
  return {
    uid: "fixture-owner", email: "owner@example.test", setupAvailable: true, signup: "open",
    membership: current ? { ...current, active: true, name: "Fixture owner" } : null,
    memberships, pendingInvitations: [],
  };
};

async function open(me: IdentityMe, options: { fail?: string } = {}) {
  const switched: string[] = [];
  let added = 0;
  const { container, unmount } = await mount(createElement(AgencySwitcher, {
    me,
    switchTenant: async (tenantId) => {
      switched.push(tenantId);
      if (options.fail) throw new Error(options.fail);
    },
    addAgency: () => { added++; },
  }));
  const trigger = get(container, ".agency-switcher-trigger");
  await click(trigger);
  return {
    container, unmount, trigger, switched,
    added: () => added,
    search: () => get(container, "input") as DomElement & { value: string },
    items: () => getAll(container, "[role^='menuitem']").map((item) => get(item, ".agency-switcher-item-name").textContent),
    focused: () => dom.activeElement.querySelector(".agency-switcher-item-name")?.textContent,
    // Compared here: a failed assert.equal on two elements would print the whole tree.
    inSearch: () => dom.activeElement === get(container, "input"),
    onTrigger: () => dom.activeElement === trigger,
    isOpen: () => trigger.getAttribute("aria-expanded") === "true",
  };
}
const [lake, mesa, pine] = offices.map(({ officeLabel }) => officeLabel!);
const add = "Add an agency";

// Search: opens focused, filters on location and agency name, and says when nothing matches.
{
  const menu = await open(identity(offices, "fixture-mesa"));
  assert.ok(menu.inSearch());
  assert.equal(menu.search().getAttribute("aria-label"), "Search offices");
  assert.deepEqual(menu.items(), [lake, mesa, pine, add]);
  await type("FERN");
  assert.deepEqual(menu.items(), [lake, pine, add]);
  await type(" zzz");
  assert.deepEqual(menu.items(), [add]);
  assert.equal(get(menu.container, "[role='status']").textContent, "No offices found");
  // Enter with no match switches nothing and leaves the menu as it is.
  await press("Enter");
  assert.deepEqual(menu.switched, []);
  assert.ok(menu.isOpen());
  // Escape closes, returns to the trigger, and the next opening starts with an empty search.
  await press("Escape");
  assert.ok(!menu.isOpen());
  assert.ok(menu.onTrigger());
  await click(menu.trigger);
  assert.equal(menu.search().value, "");
  assert.deepEqual(menu.items(), [lake, mesa, pine, add]);
  await menu.unmount();
}

// Back closes it too, and stays on the page.
{
  const menu = await open(identity(offices, "fixture-mesa"));
  await goBack();
  assert.ok(!menu.isOpen());
  assert.ok(menu.onTrigger());
  await menu.unmount();
}

// Enter: the first match, once.
{
  const menu = await open(identity(offices, "fixture-mesa"));
  await type("pine");
  await press("Enter", { isComposing: true });
  assert.deepEqual(menu.switched, [], "Enter that ends a composition doesn't switch");
  await press("Enter");
  assert.deepEqual(menu.switched, ["fixture-pine"]);
  assert.ok(!menu.isOpen());
  assert.ok(menu.onTrigger());
  await menu.unmount();
}
// Enter with nothing typed keeps the current office, even though another is listed first.
for (const text of ["", " "]) {
  const menu = await open(identity(offices, "fixture-mesa"));
  await type(text);
  await press("Enter");
  assert.deepEqual(menu.switched, []);
  assert.ok(!menu.isOpen());
  await menu.unmount();
}
{
  const menu = await open(identity(offices));
  await press("Enter");
  assert.deepEqual(menu.switched, []);
  assert.ok(menu.isOpen(), "with no current office, there is nothing to keep");
  await menu.unmount();
}
// Enter on an item takes that item, not the first match.
{
  const menu = await open(identity(offices, "fixture-mesa"));
  await type("fern");
  await press("ArrowDown");
  await press("ArrowDown");
  assert.equal(menu.focused(), pine);
  await press("Enter");
  assert.deepEqual(menu.switched, ["fixture-pine"]);
  await menu.unmount();
}

// Arrows: from the search field through every item and back to it, in both directions.
{
  const menu = await open(identity(offices, "fixture-mesa"));
  for (const label of [lake, mesa, pine, add]) {
    await press("ArrowDown");
    assert.equal(menu.focused(), label);
  }
  await press("ArrowDown");
  assert.ok(menu.inSearch());
  for (const label of [add, pine, mesa, lake]) {
    await press("ArrowUp");
    assert.equal(menu.focused(), label);
  }
  await press("ArrowUp");
  assert.ok(menu.inSearch());
  // Home and End move the caret in the field; on an item they move through the menu.
  assert.ok(await press("End"));
  assert.ok(menu.inSearch());
  await press("ArrowDown");
  await press("End");
  assert.equal(menu.focused(), add);
  await press("Home");
  assert.equal(menu.focused(), lake);
  await menu.unmount();
}

// Typing on an item goes back to the search field and keeps what was typed there.
{
  const menu = await open(identity(offices, "fixture-mesa"));
  await type("fer");
  await press("ArrowDown");
  await press("ArrowDown");
  assert.equal(menu.focused(), pine);
  await type("n");
  assert.ok(menu.inSearch());
  assert.equal(menu.search().value, "fern");
  await press("ArrowDown");
  await press("Backspace");
  assert.ok(menu.inSearch());
  assert.equal(menu.search().value, "fer");
  // The rest of the word follows, though its item was filtered away from under the focus.
  await press("ArrowDown");
  assert.equal(menu.focused(), lake);
  await type("n street x");
  assert.equal(menu.search().value, "fern street x");
  assert.deepEqual(menu.items(), [add]);
  // A shortcut isn't typing.
  await press("ArrowDown");
  assert.ok(await press("c", { metaKey: true }));
  assert.equal(menu.focused(), add);
  // Space activates the item.
  await press(" ");
  assert.equal(menu.added(), 1);
  assert.ok(!menu.isOpen());
  await menu.unmount();
}

// From the closed trigger: Down opens at the search field, Up at the last item.
{
  const menu = await open(identity(offices, "fixture-mesa"));
  await press("Escape");
  await press("ArrowDown");
  assert.ok(menu.inSearch());
  await press("Escape");
  await press("ArrowUp");
  assert.equal(menu.focused(), add);
  await click(dom.body);
  assert.ok(!menu.isOpen(), "a press elsewhere closes the menu");
  await menu.unmount();
}

// A switch that fails says so and can be tried again.
{
  const menu = await open(identity(offices, "fixture-mesa"), { fail: "Fixture refusal." });
  await type("lake");
  await press("Enter");
  await settle();
  assert.equal(get(menu.container, "[role='alert']").textContent, "Fixture refusal.");
  assert.equal(menu.trigger.getAttribute("aria-busy"), null);
  await menu.unmount();
}

// Agencies without offices are searched as agencies, and office names show their agency when it differs.
{
  const agencies = [office("fixture-first", undefined, "Harbor Agency"), office("fixture-second", undefined, "Sample Agency")];
  const menu = await open(identity(agencies, "fixture-first"));
  assert.equal(menu.search().getAttribute("aria-label"), "Search agencies");
  await type("zzz");
  assert.equal(get(menu.container, "[role='status']").textContent, "No agencies found");
  await menu.unmount();
  const mixed = await open(identity([offices[0]!, agencies[0]!], "fixture-first"));
  assert.deepEqual(mixed.items(), [`${lake} · Juniper Bay Agency`, "Harbor Agency", add]);
  await mixed.unmount();
}

// One agency has no search: the menu's own type-ahead still works. None: only the actions.
{
  const menu = await open(identity([office("fixture-first", undefined, "Harbor Agency")], "fixture-first"));
  assert.equal(getAll(menu.container, "input").length, 0);
  assert.equal(menu.focused(), "Harbor Agency");
  await type("a");
  assert.equal(menu.focused(), add);
  await press("ArrowDown");
  assert.equal(menu.focused(), "Harbor Agency");
  await menu.unmount();
  const empty = await open(identity([]));
  assert.deepEqual(empty.items(), [add]);
  assert.equal(getAll(empty.container, "[role='status']").length, 0);
  await empty.unmount();
}

console.log("Agency switcher: search, Enter, arrows and return to search verified.");
