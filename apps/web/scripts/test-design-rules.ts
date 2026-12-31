// Section tabs can switch the status filter from buttons to a menu. Both must
// reflect the same selection, even when a paged list has no records loaded.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement, useState } from "react";
import { choose, click, get, mount } from "./dom";
import "./screens";

const { HistoryList } = await import("../src/features/agency/history-list");
globalThis.fetch = async () => Response.json({ items: [], nextCursor: null });

function Reminders() {
  const [status, setStatus] = useState("all");
  const [text, setText] = useState("");
  return createElement(HistoryList, {
    kind: "reminders",
    book: {},
    status, setStatus, text, setText,
    table: () => null,
    exportRecords: () => {},
    openAccount: () => {},
  });
}

for (const theme of ["portal", "brand"]) {
  document.documentElement.dataset.theme = theme;
  const { container, unmount } = await mount(createElement(Reminders));
  const group = get(container, '[aria-label="Filter reminders by status"]');
  const menu = get(container, 'select[aria-label="Filter by status"]');
  const selected = () => get(group, 'button[aria-pressed="true"]').textContent;
  assert.equal(selected(), "All");
  await click(get(group, "button", "Ready"));
  assert.ok("value" in menu);
  assert.equal(menu.value, "ready");
  await choose(menu, "archived");
  assert.equal(selected(), "Archived");
  await unmount();
}

// The test DOM does not apply styles. Check the layout safeguards at their source.
const css = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
// Under section tabs, the menu must remain available when the row of status tabs is hidden.
const portal = css("features/agency/themes/portal.css");
assert.match(portal, /\.agency-tabs\s*~\s*\.agency-table-toolbar\s*>\s*\.portal-status-tabs\s*\{[^}]*display:\s*none/);
assert.match(portal, /\.agency-tabs\s*~\s*\.agency-table-toolbar\s*>\s*select\s*\{[^}]*display:\s*block/);

// Date fields must fit their row on iPhones and stay tall enough when empty.
const globals = css("app/globals.css");
for (const kind of ["date", "datetime-local"]) {
  assert.match(globals, new RegExp(`\\[type="${kind}"\\][^{]*\\{[^}]*appearance:\\s*none`));
}
assert.match(globals, /::-webkit-date-and-time-value\s*\{[^}]*min-height:\s*1lh/);

console.log("Shared status filters and iPhone date field styles passed.");
