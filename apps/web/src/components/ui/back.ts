import { useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

/**
 * Back closes what is open on top before it leaves the page, as it does in a phone app.
 *
 * Something open sits on its own step in the browser's history, with the page's address.
 * Back goes from that step to the page's own entry, and that closes whatever is on top. If
 * something is still open, the page goes forward to the step again. When it is closed any
 * other way its step stays: the next thing to open uses it, and Back and Forward pass over it.
 *
 * Browsers' Back buttons skip an entry that a page added without a press, and the rest of
 * the app with it. So a step is only added after a press.
 */
type Layer = { close: () => void; media?: MediaQueryList };
const open: Layer[] = [];
// A resize can change which layer covers the page at the time of Back.
const topLayer = () => open.findLast((layer) => layer.media?.matches ?? true);
type Entry = {
  /** On a step, and on the page it belongs to. */
  openamsStep?: string;
  openamsPage?: string;
  /** How many of the app's entries come before this one. */
  openamsAt?: number;
} | null;
const entry = () => window.history.state as Entry;
const place = (of: Entry) => of?.openamsAt ?? 0;

/** Where we are in the history, as of the last look, and where we were before that move. */
let last: Entry = null;
let address = "";
let before = { place: 0, address: "", scroll: 0 };
/**
 * While Back is closing something: the page it is on. `asked` is what it closed last, which
 * can have asked first and stayed. `leave` goes on to the page that was chosen once nothing
 * is open. `gone` ends on the page itself, whatever is open: a window with an address of its
 * own leaves with it.
 */
let closing:
  | (typeof before & { asked?: () => void; leave?: boolean; gone?: boolean })
  | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** What to do once we are back where a window with its own address was opened. */
let returning: (() => void) | null = null;
/** When something was last pressed on this entry. Safari counts a press for ten seconds. */
let pressed = 0;
const PRESS_COUNTS = 9_000;

function look() {
  // A typed address or a plain link makes an entry with no state. Next.js needs its own
  // part in each, or it reloads the page on the way back.
  if (!entry() && last) {
    window.history.replaceState(
      { ...last, openamsStep: undefined, openamsPage: undefined, openamsAt: place(last) + 1 },
      "",
    );
    closing = null;
  }
  last = entry();
  address = window.location.href;
}

/** Gives what is open its step, unless we are on one already. */
function addStep(reserve = false) {
  if (closing || entry()?.openamsStep || Date.now() - pressed > PRESS_COUNTS) return;
  if (!reserve && !topLayer()) return;
  const { history } = window;
  const id = crypto.randomUUID();
  history.replaceState({ ...history.state, openamsPage: id }, "");
  // Coming back from the step, the page stays where it was scrolled to.
  history.scrollRestoration = "manual";
  history.pushState({ openamsStep: id, openamsAt: place(entry()) + 1 }, "");
  history.scrollRestoration = "auto";
  look();
}

function press(event: Event) {
  const { key } = event as KeyboardEvent;
  if (!event.isTrusted || ["Escape", "Shift", "Control", "Alt", "Meta"].includes(key)) return;
  pressed = Date.now();
  addStep();
}

function moved() {
  const { history } = window;
  const step = last?.openamsStep;
  const page = last?.openamsPage;
  before = { place: place(last), address, scroll: window.scrollY };
  look();
  pressed = 0;
  clearTimeout(timer);
  if (returning) {
    setTimeout(returning);
    returning = closing = null;
    return;
  }
  const back = place(last) < before.place;
  const top = topLayer();
  if (step && last?.openamsPage === step) {
    // The page can change its own address on the step, such as to another tab.
    if (address !== before.address) {
      history.replaceState({ openamsPage: step, openamsAt: place(last) }, "", before.address);
      look();
    }
    if (!top) {
      history.scrollRestoration = "auto";
      history.back();
      return;
    }
    closing = { ...before, place: place(last) };
  } else if (!closing && !step && back && top?.media)
    // A sidebar now covers the page. Close it and return to this page without
    // adding a history entry on resize, which would lack a user gesture.
    closing = { ...before, gone: true };
  else if (!closing && step && top)
    // Forward, or another page chosen from the browser's list.
    closing = { ...before, place: before.place - 1, leave: true };
  // Forward from a page to its own step, with nothing on it.
  else if (!closing && page && last?.openamsStep === page && !top) history.forward();
  if (!closing) return;
  // Pressed again before we were on the step: that closes the next one, and the page stays.
  if (back && !closing.leave && top?.close !== closing.asked) {
    closing.asked = top?.close;
    top?.close();
  }
  if (closing && !returning) timer = setTimeout(settle);
}

/** Ends on the step of what is still open, or on the page when nothing is. */
function settle() {
  if (!closing) return;
  const { history } = window;
  const now = closing;
  const { place: page, scroll, leave } = now;
  // Another page was chosen. All of it closes, from the top, up to one that stays. Closing
  // one can show another again, such as the task a document was opened from.
  if (leave && !now.asked)
    for (let next = topLayer(); next; next = topLayer()) {
      now.asked = next.close;
      flushSync(next.close);
      if (open.includes(next)) break;
    }
  if (closing !== now) return;
  const stays = !!topLayer() && !now.gone;
  const end = stays ? page + 1 : leave ? place(last) : page;
  if (end !== place(last)) {
    history.go(end - place(last));
    // Never hold the page if the browser doesn't go.
    timer = setTimeout(() => (closing = null), 1000);
    return;
  }
  closing = null;
  if (!stays) history.scrollRestoration = "auto";
  if (leave && !stays) window.dispatchEvent(new HashChangeEvent("hashchange"));
  else {
    // Chrome saves where this page is scrolled to only once it moves.
    window.scrollTo(0, scroll ? scroll - 1 : 1);
    window.scrollTo(0, scroll);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", moved);
  window.addEventListener("hashchange", () => {
    look();
    setTimeout(addStep);
  });
  window.addEventListener("click", press, true);
  window.addEventListener("keydown", press, true);
}

/** While this is true the address can be ahead of the page, which stays as it is. */
export const pageStays = () => closing !== null;

/** Remember a chosen destination while the page goes back to ask about unsaved work. */
function repeatMove() {
  const to = place(entry());
  return () => {
    const by = to - place(entry());
    if (by) window.history.go(by);
  };
}

/** Only a jump to another page should continue after Discard. A single Back just closes. */
export function afterDiscard(close?: () => void) {
  const jump = closing;
  if (!jump?.leave) return close;
  const go = repeatMove();
  return () => {
    // Let backOr close an addressed window along with its page. Otherwise the jump
    // still needs to close any layers underneath.
    closing = jump;
    close?.();
    if (!jump.gone) closing = null;
    go();
  };
}

/** Undoes the move to another address that was just made. Returns what makes it after all. */
export function undoMove() {
  const go = repeatMove();
  closing = { ...before, gone: true };
  settle();
  return go;
}

/** Opens another page of the app. */
export function visit(next: string) {
  closing = null;
  window.history.pushState({ openamsAt: place(entry()) + 1 }, "", next);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

/** Gives this page another address, such as that of the record it just saved. */
export function changeAddress(next: string) {
  const { openamsStep, openamsPage, openamsAt } = entry() ?? {};
  window.history.replaceState({ openamsStep, openamsPage, openamsAt }, "", next);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

/**
 * Closes a window that has an address of its own: goes back to where it was opened. One
 * opened by its address, such as from a saved link, gives way to `list`.
 */
export function backOr(list: string, then: () => void = () => {}) {
  if (returning) return;
  if (closing?.leave) {
    closing.gone = true;
    return;
  }
  const pages = entry()?.openamsStep ? 2 : 1;
  if (place(entry()) >= pages) {
    returning = then;
    window.history.go(-pages);
    return;
  }
  closing = null;
  changeAddress(list);
  then();
}

/** While open and covering the page, Back calls `close` instead of leaving. */
export function useBackCloses(close: () => void, on = true, media?: MediaQueryList) {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useLayoutEffect(() => {
    look();
    if (!on) return;
    const mine = { close: () => latest.current(), media };
    open.push(mine);
    // Only the first page needs a step even for a sidebar, since a resize
    // could cover the page and Back would leave the app altogether.
    addStep(place(entry()) === 0);
    return () => {
      open.splice(open.indexOf(mine), 1);
    };
  }, [on, media]);
}
