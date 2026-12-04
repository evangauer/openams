// A person's own sidebar arrangement: defaults, saved order, and pages or connected
// apps that appear or disappear later.
import assert from "node:assert/strict";
import { arrangeSidebar, layoutFrom, moveInSidebar, parseSidebarLayout } from "../src/features/agency/sidebar-layout";

const pages = ["home", "accounts", "inbox", "renewals", "tasks", "claims", "settings"].map((view) => ({ view }));
const app = (id: string, position?: number) => ({ view: `app/${id}`, app: true, position });

// Nothing saved: the default pages, earlier pins, then connected apps.
assert.deepEqual(arrangeSidebar(pages, null), { shown: ["home", "accounts", "renewals", "tasks"], rest: ["inbox", "claims", "settings"] });
assert.deepEqual(arrangeSidebar(pages, null, ["claims", "gone"]).shown, ["home", "accounts", "renewals", "tasks", "claims"]);
assert.deepEqual(arrangeSidebar([...pages, app("sample")], null).shown.at(-1), "app/sample");
// A deployment's suggested position is only a starting point.
assert.deepEqual(arrangeSidebar([...pages, app("sample", 2), app("other")], null).shown,
  ["home", "app/sample", "accounts", "renewals", "tasks", "app/other"]);

// Saved: the person's order wins, including over a suggested position.
const saved = { order: ["tasks", "app/sample", "home"], hidden: ["accounts", "renewals", "inbox", "claims", "settings"] };
assert.deepEqual(arrangeSidebar([...pages, app("sample", 1)], saved).shown, ["tasks", "app/sample", "home"]);
// A page they can no longer open drops out; their choice about it is kept for when it returns.
const without = arrangeSidebar(pages.filter((entry) => entry.view !== "tasks"), saved);
assert.deepEqual(without.shown, ["home"]);
assert.deepEqual(layoutFrom(["home", "claims"], without.rest.filter((view) => view !== "claims"), saved).order, ["home", "claims", "tasks", "app/sample"]);
// A connected app they have never seen joins the sidebar; one they removed stays under Tools.
assert.deepEqual(arrangeSidebar([...pages, app("sample"), app("fresh")], saved).shown, ["tasks", "app/sample", "home", "app/fresh"]);
const removed = { order: ["home"], hidden: ["app/sample"] };
assert.deepEqual(arrangeSidebar([...pages, app("sample")], removed).shown, ["home"]);
assert(arrangeSidebar([...pages, app("sample")], removed).rest.includes("app/sample"));
// A new built-in page waits under Tools.
assert(arrangeSidebar([...pages, { view: "reports" }], saved).rest.includes("reports"));

assert.deepEqual(moveInSidebar(["a", "b", "c"], "c", 0), ["c", "a", "b"]);
assert.deepEqual(moveInSidebar(["a", "b", "c"], "a", 9), ["b", "c", "a"]);
assert.deepEqual(moveInSidebar(["a", "b"], "x", 0), ["a", "b"]);

assert.equal(parseSidebarLayout(null), null);
assert.equal(parseSidebarLayout("{"), null);
assert.equal(parseSidebarLayout('{"order":"home"}'), null);
assert.deepEqual(parseSidebarLayout('{"order":["home","home",3],"hidden":[]}'), { order: ["home"], hidden: [] });

console.log("Sidebar layout: defaults, a person's order, and pages and apps that come and go.");
