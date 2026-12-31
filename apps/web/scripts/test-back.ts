// Back closes what is open before it leaves the page, and never takes two presses to do one
// thing. Checked against a history that treats entries the way browsers and Next.js do.
import assert from "node:assert/strict";
import {
  click, enterAddress, get, getAll, goBack, goBackTwice, goForward, jumpBack, mount, press, question, reply, settle, type,
} from "./dom";
import { act, createElement, useEffect, useState } from "react";

// Next.js copies its own part into each entry, and loads the page again on the way to an
// entry that has a state without it (handlePopState in its app-router).
let reloads = 0;
for (const name of ["pushState", "replaceState"] as const) {
  const original = history[name].bind(history);
  history[name] = (state, title, url) =>
    original(state?.__NA ? state : { ...state, ...(history.state?.__NA && { __NA: true }) }, title, url);
}
addEventListener("popstate", ({ state }) => { if (state && !state.__NA) reloads++; });
const scrolls: number[] = [];
const { scrollTo } = globalThis;
globalThis.scrollTo = ((x: number, y: number) => { scrolls.push(y); scrollTo(x, y); }) as typeof scrollTo;

// The tab was loaded again while on a step: the page before, the page's own entry, the step.
history.replaceState({ __NA: true }, "", "#before");
history.pushState({ openamsPage: "earlier", openamsAt: 1 }, "", "#home");
history.pushState({ openamsStep: "earlier", openamsAt: 2 }, "");
const back = await import("../src/components/ui/back");

let asked = 0;
function Thing({ name, close }: { name: string; close: () => void }) {
  back.useBackCloses(name === "stuck" ? () => { asked++; } : close);
  return createElement("button", { className: "open", onClick: close }, name);
}
/** Where the link goes, whether the page may be left, and what was opened after a window. */
let target = "", guarded = false, after = "";
/** Makes the move that was undone after all. */
let again = () => {};
function Page() {
  const [open, setOpen] = useState<string[]>([]);
  // A menu is part of the page the whole time, and only sometimes open.
  const [menu, setMenu] = useState(false);
  back.useBackCloses(() => setMenu(false), menu);
  // The page follows the address, as the workspace does.
  const [shown, setShown] = useState(location.hash);
  useEffect(() => {
    const follow = () => {
      if (location.hash === shown || back.pageStays()) return;
      if (guarded) again = back.undoMove();
      else setShown(location.hash);
    };
    for (const name of ["popstate", "hashchange"]) addEventListener(name, follow);
    return () => { for (const name of ["popstate", "hashchange"]) removeEventListener(name, follow); };
  }, [shown]);
  return [
    ...["first", "second", "stuck", "inner"].map((name) =>
      createElement("button", { key: name, className: name, onClick: () => setOpen((all) => [...all, name]) })),
    createElement("button", { key: "menu", className: "menu", onClick: () => setMenu(true) }),
    createElement("button", { key: "link", className: "link", onClick: () => back.visit(target) }),
    createElement("i", { key: "shown", className: "shown", hidden: !menu }),
    createElement("b", { key: "page", className: "page" }, shown),
    // What the inner one was opened from is there again once it closes.
    ...open.map((name) => createElement(Thing, {
      key: `open ${name}`, name,
      close: () => setOpen((all) => all.flatMap((other) => other !== name ? other : name === "inner" ? "outer" : [])),
    })),
    // It has an address of its own, and says where it was closed.
    shown === "#window" && createElement(Thing, {
      key: "window", name: "window", close: () => back.backOr("#list", () => { after = location.hash; }),
    }),
  ];
}
const page = await mount(createElement(Page));
const opened = () => getAll(page.container, ".open").map((item) => item.textContent).join();
const start = (name: string) => click(get(page.container, `.${name}`));
const close = (name: string) => click(get(page.container, ".open", name));
const go = async (address: string) => {
  target = address;
  await start("link");
  await settle();
};
const at = (address: string, things = "") => {
  assert.deepEqual([location.hash, get(page.container, ".page").textContent, opened()], [address, address, things]);
  // The page's own scrolling is only held while Back closes something on it.
  assert.equal(history.scrollRestoration, "auto");
  assert.equal(back.pageStays(), false);
};

// The step left from before the reload is passed over.
at("#home");
await press("Tab");
await goBack();
at("#before");
await go("#home");

// Back closes, then leaves.
await start("first");
at("#home", "first");
await goBack();
at("#home");
await goBack();
at("#before");

// Closed with its own button: one press leaves, and the next one opened adds no step.
await go("#home");
await start("first");
const length = history.length;
await close("first");
await start("second");
assert.equal(history.length, length);
await close("second");
await goBack();
at("#before");

// One on another: the top one goes first, and a quick second press closes the other.
await go("#home");
await start("first");
await start("second");
await goBack();
at("#home", "first");
await goBack();
at("#home");
for (const gap of [0, 1, 2, 4, 8]) {
  await start("first");
  await start("second");
  await goBackTwice(gap);
  at("#home");
}
await goBack();
at("#before");

// One that has to be answered stays, however often Back is pressed. It asks once a press,
// and only once when the second press comes before the page has caught up.
await go("#home");
await start("stuck");
await goBack();
await goBack();
at("#home", "stuck");
assert.equal(asked, 2);
await goBackTwice();
at("#home", "stuck");
assert.equal(asked, 3);
await close("stuck");
await goBack();
at("#before");

// Something that is part of the page is only closed while it is open.
await go("#home");
await start("menu");
assert.equal(getAll(page.container, ".shown").length, 1);
await goBack();
assert.equal(getAll(page.container, ".shown").length, 0);
at("#home");
await goBack();
at("#before");

// The address can change while something is open, such as to another tab of an account.
await go("#account");
await start("first");
await act(async () => back.changeAddress("#account/policies"));
await start("second");
await goBack();
at("#account/policies", "first");
await goBack();
at("#account/policies");
await goBack();
at("#before");

// Left for another page while it is open, such as a chat: Back closes it there first.
await go("#home");
await start("first");
await go("#account");
at("#account", "first");
await goBack();
at("#account");
await goBack();
at("#home");
await goForward();
at("#account");
await goBack();
await goBack();
at("#before");

// Forward to a step with nothing on it, and back over it.
await go("#home");
await start("first");
await goBack();
await goForward();
at("#home");
await goBack();
at("#before");
// The page opened from there is one press further, not two.
await go("#home");
await start("first");
await close("first");
await go("#account");
await goBack();
at("#home");
await goBack();
at("#before");
await goForward();
at("#home");
await goForward();
at("#account");
await goBack();
await goBack();
at("#before");

// Opened by the page itself, with nothing pressed yet: browsers would skip the whole app if it
// added an entry now. The step comes with the next press.
await go("#home");
await goBack();
await goForward();
const before = history.length;
await act(async () => get(page.container, ".first").click());
assert.equal(history.length, before);
await press("Escape");
assert.equal(history.length, before);
await press("Tab");
assert.equal(history.length, before + 1);
await goBack();
at("#home");
await goBack();
at("#before");

// A page chosen from the browser's list, further back. What is open closes and it goes there,
// unless that has to be answered first.
await go("#home");
await start("first");
await jumpBack(2);
at("#before");
await go("#home");
await start("stuck");
await jumpBack(2);
at("#home", "stuck");
await close("stuck");

// Forward, to a page left with Back, is such a choice too. So is a step of another page.
await go("#account");
await goBack();
await start("stuck");
asked = 0;
await goForward();
at("#home", "stuck");
assert.equal(asked, 1);
await close("stuck");
await start("first");
await goForward();
at("#account");
await start("stuck");
await jumpBack(2);
at("#account", "stuck");
assert.equal(asked, 2);
await close("stuck");
await start("first");
await jumpBack(2);
at("#home");

// One on another both close then, from the top. One that has to be answered is asked once, and
// what is under it isn't touched.
await go("#account");
await goBack();
await start("first");
await start("second");
await goForward();
at("#account");
await goBack();
await start("stuck");
await start("second");
asked = 0;
await goForward();
at("#home", "stuck");
assert.equal(asked, 1);
await close("stuck");
await start("first");
await start("stuck");
await goForward();
at("#home", "first,stuck");
assert.equal(asked, 2);
await close("stuck");
await close("first");
// Closing one can show what it was opened from. Forward closes both, and Back shows that first.
await start("stuck");
await start("inner");
await goForward();
at("#home", "stuck");
assert.equal(asked, 3);
await close("stuck");
await start("inner");
await goForward();
at("#account");
await goBack();
await start("inner");
await goBack();
at("#home", "outer");
await goBack();
at("#home");

// A page that can't be left yet, such as a sheet with unsaved changes, stays. Once it can be,
// it goes where it was headed.
guarded = true;
await goBack();
at("#home");
await enterAddress("#tasks");
at("#home");
guarded = false;
again();
await settle(5);
at("#tasks");
// So it does with something open on it that has no step, as nothing was pressed since.
await goBack();
await act(async () => get(page.container, ".first").click());
guarded = true;
await goBack();
at("#home", "first");
guarded = false;
await close("first");
await goBack();
at("#before");

// A window with an address of its own goes back to where it was opened, by Back or its button.
for (const shut of [goBack, () => close("window").then(() => settle(5))]) {
  await go("#account");
  await go("#window");
  at("#window", "window");
  after = "";
  await shut();
  at("#account");
  assert.equal(after, "#account");
  await goBack();
  at("#before");
}
// Something else can be open on it. That goes first.
await go("#window");
await start("first");
await goBack();
at("#window", "window");
await goBack();
at("#before");
// Forward goes to the page that was opened from it, and the browser's list to the one chosen,
// whatever is open on it.
await go("#home");
for (const things of [[], ["first"], ["first", "second"]]) {
  await go("#window");
  await go("#account");
  await goBack();
  for (const name of things) await start(name);
  at("#window", ["window", ...things].sort().join());
  await goForward();
  at("#account");
  await goBack();
  for (const name of things) await start(name);
  await jumpBack(2);
  at("#home");
}
await go("#window");
await go("#account");
await goBack();
await start("stuck");
await goForward();
at("#window", "stuck,window");
await close("stuck");
await goBack();
at("#home");
await goBack();
at("#before");

// A typed address or a plain link gives an entry with no state. It works the same, and the
// way back never loads the page again.
await enterAddress("#tasks");
await start("first");
await goBack();
at("#tasks");
await go("#home");
await goBack();
at("#tasks");
await goBack();
at("#before");
assert.equal(reloads, 0);

// Opened by its address, with no page of the app before it: closing it shows its list.
await act(async () => {
  history.replaceState({ __NA: true }, "", "#window");
  dispatchEvent(new HashChangeEvent("hashchange"));
});
at("#window", "window");
await close("window");
await settle(5);
at("#list");
assert.equal(after, "#list");

// The page stays where it is, and says so: Chrome saves the place only once it scrolls.
await go("#home");
await start("first");
for (const [place, nudge] of [[900, 899], [0, 1]] as const) {
  Object.assign(globalThis, { scrollY: place });
  scrolls.length = 0;
  await goBack();
  assert.deepEqual(scrolls, [nudge, place]);
  await start("first");
}
await close("first");

// The mobile menu closes on a wide screen. Its old step must not consume Back.
await import("./screens");
const { PortalMenuButton } = await import("../src/features/agency/themes/portal-parts");
const { matchMedia } = globalThis;
const narrow = { matches: true, addEventListener, removeEventListener };
Object.assign(globalThis, { matchMedia: () => narrow });
const menu = await mount(createElement(PortalMenuButton));
await go("#tasks");
await click(get(menu.container, ".portal-menu-button"));
assert.equal(document.documentElement.dataset.portalNav, "open");
await act(async () => {
  narrow.matches = false;
  dispatchEvent(new Event("change"));
});
assert.equal(document.documentElement.dataset.portalNav, undefined);
await goBack();
at("#home");
await menu.unmount();
Object.assign(globalThis, { matchMedia });

// Discard follows a page chosen from history. Keep editing forgets that choice, so a later
// ordinary Back still just closes the editor.
const { Dialog, DialogContent } = await import("../src/components/ui/dialog");
function Editor() {
  const [editing, edit] = useState(false);
  return createElement(Dialog, { open: editing, onOpenChange: edit },
    createElement("button", { onClick: () => edit(true) }, "New task"),
    createElement(DialogContent, null, createElement("input", { type: "text" })),
  );
}
const editor = await mount(createElement(Editor));
await go("#tasks");
for (const keep of [true, false]) {
  await click(get(editor.container, "button", "New task"));
  const field = get(editor.container, "input");
  await click(field);
  await type("draft");
  await jumpBack(2);
  at("#tasks");
  assert.equal(question(), "Discard what you typed?");
  if (keep) {
    await reply("Keep editing");
    assert.equal((field as unknown as HTMLInputElement).value, "draft");
    await goBack();
  }
  await reply("Discard");
  await settle(5);
  assert.equal(getAll(editor.container, "input").length, 0);
  at(keep ? "#tasks" : "#home");
}
await editor.unmount();
await page.unmount();
console.log("Back closes what is open first, in one press, and leaves the page as it was.");
