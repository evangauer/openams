// A small DOM for regression programs that mount React components and use them as a person
// would: a tree, bubbling events, focus, a history to go back through, and the browser's
// default actions for clicks and keys. It has no layout or styles; check those in a browser.
// Import it before react-dom. Compare what an element says, not the element: a failed
// assert.equal would print the whole page.
import { act, type ReactNode } from "react";

type Listener = (event: DomEvent) => void;
type Init = Partial<Pick<DomEvent, "bubbles" | "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "isTrusted" | "state">>;

export class DomEvent {
  bubbles = true;
  cancelable = true;
  defaultPrevented = false;
  stopped = false;
  target: DomTarget | null = null;
  currentTarget: DomTarget | null = null;
  timeStamp = Date.now();
  key = "";
  ctrlKey = false;
  metaKey = false;
  altKey = false;
  shiftKey = false;
  isComposing = false;
  /** The person's own click or key, not one a script made. */
  isTrusted = false;
  /** Of the history entry gone to, on a popstate event. */
  state: unknown = null;
  constructor(readonly type: string, init: Init = {}) {
    Object.assign(this, init);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

class DomTarget {
  private listeners: { type: string; listener: Listener; capture: boolean }[] = [];
  addEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "object" ? Boolean(options.capture) : Boolean(options);
    if (!this.listeners.some((entry) => entry.type === type && entry.listener === listener && entry.capture === capture))
      this.listeners.push({ type, listener, capture });
  }
  removeEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "object" ? Boolean(options.capture) : Boolean(options);
    this.listeners = this.listeners.filter((entry) =>
      entry.type !== type || entry.listener !== listener || entry.capture !== capture);
  }
  eventParent(): DomTarget | null { return null; }
  /** Capture from the window down, then bubble back up. False when the default was prevented. */
  dispatchEvent(event: DomEvent) {
    event.target = this;
    // React asks the window for the event at hand, to know how soon to show what it changes.
    const { event: around } = globalThis as { event?: unknown };
    Object.assign(globalThis, { event });
    const path: DomTarget[] = [];
    for (let target: DomTarget | null = this; target; target = target.eventParent()) path.push(target);
    const run = (target: DomTarget, capture: boolean) => {
      if (event.stopped) return;
      event.currentTarget = target;
      for (const entry of [...target.listeners])
        if (entry.type === event.type && entry.capture === capture) entry.listener.call(target, event);
    };
    for (const target of [...path].reverse()) run(target, true);
    for (const target of event.bubbles ? path : [this]) run(target, false);
    event.currentTarget = null;
    Object.assign(globalThis, { event: around });
    return !event.defaultPrevented;
  }
}

class DomNode extends DomTarget {
  parentNode: DomNode | null = null;
  childNodes: DomNode[] = [];
  data = "";
  constructor(readonly nodeType: number, readonly nodeName: string) { super(); }
  get ownerDocument(): DomDocument { return dom; }
  override eventParent(): DomTarget | null { return this.parentNode; }
  get parentElement(): DomElement | null { return this.parentNode instanceof DomElement ? this.parentNode : null; }
  get firstChild(): DomNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): DomNode | null { return this.childNodes.at(-1) ?? null; }
  get nextSibling(): DomNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get nodeValue() { return this.nodeType === 3 ? this.data : null; }
  set nodeValue(value: string | null) { this.data = value ?? ""; }
  get textContent(): string {
    return this.nodeType === 3 ? this.data : this.childNodes.map((node) => node.textContent).join("");
  }
  set textContent(value: string) {
    if (this.nodeType === 3) { this.data = value; return; }
    for (const node of [...this.childNodes]) this.removeChild(node);
    if (value) this.appendChild(dom.createTextNode(value));
  }
  get isConnected() { return dom.contains(this); }
  contains(other: DomNode | null) {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
  appendChild(node: DomNode) { return this.insertBefore(node, null); }
  insertBefore(node: DomNode, before: DomNode | null) {
    if (node.parentNode) node.parentNode.childNodes = node.parentNode.childNodes.filter((child) => child !== node);
    const index = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    if (index < 0) throw new Error("insertBefore: the reference node isn't a child.");
    this.childNodes.splice(index, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: DomNode) {
    if (node.parentNode !== this) throw new Error("removeChild: not a child of this node.");
    // As in a browser: removing the focused element leaves focus on the body, with no event.
    if (node.contains(dom.activeElement)) dom.activeElement = dom.body;
    this.childNodes = this.childNodes.filter((child) => child !== node);
    node.parentNode = null;
    return node;
  }
  querySelectorAll(selector: string) { return descendants(this).filter(selects(selector)); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}

/** One compound selector: a tag, .classes, [attributes] with = or ^=, and :disabled. */
function selects(selector: string): (element: DomElement) => boolean {
  const parts = selector.match(/^([a-z0-9]*)((?:\.[\w-]+|\[[\w-]+(?:\^?=(?:"[^"]*"|'[^']*'))?\]|:disabled)*)$/);
  if (!selector || !parts) throw new Error(`Unsupported selector: ${selector}`);
  const [, tag, rest] = parts;
  const tests = rest!.match(/\.[\w-]+|\[[^\]]+\]|:disabled/g) ?? [];
  return (element) => (!tag || element.localName === tag) && tests.every((test) => {
    if (test === ":disabled") return element.disabled;
    if (test.startsWith(".")) return (element.getAttribute("class") ?? "").split(/\s+/).includes(test.slice(1));
    const [, name, operator, quoted] = test.match(/^\[([\w-]+)(?:(\^?=)(.*))?\]$/)!;
    const value = element.getAttribute(name!);
    if (!operator || value === null) return value !== null;
    const expected = quoted!.slice(1, -1);
    return operator === "=" ? value === expected : value.startsWith(expected);
  });
}

function descendants(node: DomNode): DomElement[] {
  return node.childNodes.flatMap((child) => child instanceof DomElement ? [child, ...descendants(child)] : []);
}

export class DomElement extends DomNode {
  readonly style: Record<string, unknown> & { setProperty: (name: string, value: string) => void } = {
    setProperty(name, value) { this[name] = value; },
  };
  readonly dataset: Record<string, string> = {};
  private attributes = new Map<string, string>();
  constructor(readonly localName: string, readonly namespaceURI = "http://www.w3.org/1999/xhtml") {
    super(1, localName.toUpperCase());
  }
  get tagName() { return this.nodeName; }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string) { return this.attributes.has(name); }
  setAttribute(name: string, value: unknown) { this.attributes.set(name, String(value)); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  get id() { return this.getAttribute("id") ?? ""; }
  matches(selector: string) { return selects(selector)(this); }
  /** There is no layout: everything is in the corner and has no size. */
  getBoundingClientRect() { return { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 }; }
  scrollIntoView() {}
  closest(selector: string): DomElement | null {
    return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null;
  }
  get hiddenFromUser() { return Boolean(this.closest("[hidden]")); }
  get disabled() {
    return ["button", "input", "select", "textarea"].includes(this.localName) &&
      (this.hasAttribute("disabled") || Boolean(this.closest("fieldset[disabled]")));
  }
  focus() {
    const focusable = this.hasAttribute("tabindex") || ["button", "input", "select", "textarea", "a"].includes(this.localName);
    if (!focusable || this.disabled || !this.isConnected || this.hiddenFromUser || dom.activeElement === this) return;
    dom.activeElement.blur();
    dom.activeElement = this;
    this.dispatchEvent(new DomEvent("focus", { bubbles: false }));
    this.dispatchEvent(new DomEvent("focusin"));
  }
  /** A script's own click. A person's is the function below. */
  click() { activate(this, false); }
  blur() {
    if (dom.activeElement !== this || this === dom.body) return;
    dom.activeElement = dom.body;
    this.dispatchEvent(new DomEvent("blur", { bubbles: false }));
    this.dispatchEvent(new DomEvent("focusout"));
  }
}

/** React follows an input's value and checked through these prototype accessors. A textarea is
 *  typed in the same way. */
class DomInput extends DomElement {
  private currentValue: string | null = null;
  private currentChecked = false;
  defaultChecked = false;
  /** What a file box has, which a script empties with an empty value. */
  files: File[] = [];
  selectionStart = 0;
  selectionEnd = 0;
  setSelectionRange(start: number, end: number) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  constructor(name = "input") { super(name); }
  get name() { return this.getAttribute("name") ?? ""; }
  set name(value: string) { this.setAttribute("name", value); }
  get type() { return this.getAttribute("type") ?? "text"; }
  set type(value: string) { this.setAttribute("type", value); }
  get defaultValue() { return this.getAttribute("value") ?? ""; }
  set defaultValue(value: string) { this.setAttribute("value", value); }
  get value() { return this.currentValue ?? this.defaultValue; }
  set value(value: string) {
    this.currentValue = String(value);
    if (!value) this.files = [];
  }
  get checked() { return this.currentChecked; }
  set checked(value: boolean) { this.currentChecked = Boolean(value); }
  /** The person's own change, which doesn't go through React's accessor on the element. */
  enter(value: string) {
    this.currentValue = value;
    this.dispatchEvent(new DomEvent("input"));
  }
  toggle() { this.currentChecked = !this.currentChecked; }
}

class DomOption extends DomElement {
  private chosen = false;
  defaultSelected = false;
  constructor() { super("option"); }
  get selected() { return this.chosen; }
  /** Choosing one lets go of the one before. */
  set selected(chosen: boolean) {
    if (chosen) for (const other of this.closest("select")?.querySelectorAll("option") ?? []) (other as DomOption).chosen = false;
    this.chosen = chosen;
  }
  get value() { return this.getAttribute("value") ?? this.textContent; }
}
class DomSelect extends DomElement {
  constructor() { super("select"); }
  get options() { return descendants(this).filter((element) => element instanceof DomOption); }
  get value() { return (this.options.find(({ selected }) => selected) ?? this.options[0])?.value ?? ""; }
}
/** A window of the browser's own, over everything else, until something closes it. */
class DomDialog extends DomElement {
  private from: DomElement | null = null;
  constructor() { super("dialog"); }
  showModal() {
    this.from = dom.activeElement;
    this.setAttribute("open", "");
    this.querySelector("button")?.focus();
  }
  close() {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.from?.focus();
    queueMicrotask(() => this.dispatchEvent(new DomEvent("close", { bubbles: false })));
  }
}
/** What a form sends: its named fields, without the ones that are off or not ticked. */
class DomFormData extends FormData {
  constructor(form?: DomElement) {
    super();
    for (const field of form?.querySelectorAll("[name]") ?? [])
      if (!field.disabled && (field instanceof DomSelect || (field instanceof DomInput && (field.type !== "checkbox" || field.checked))))
        this.append(field.getAttribute("name")!, field.value);
  }
}

class DomDocument extends DomNode {
  readonly documentElement = new DomElement("html");
  readonly head = new DomElement("head");
  readonly body = new DomElement("body");
  activeElement: DomElement = this.body;
  readonly visibilityState = "visible";
  readonly hidden = false;
  /** React checks for this to know that the browser has input events. */
  oninput = null;
  title = "";
  constructor() { super(9, "#document"); }
  get defaultView() { return globalThis; }
  override eventParent(): DomTarget | null { return windowTarget; }
  createElement(name: string) {
    return ["input", "textarea"].includes(name) ? new DomInput(name) : name === "select" ? new DomSelect() :
      name === "option" ? new DomOption() : name === "dialog" ? new DomDialog() : new DomElement(name);
  }
  createElementNS(namespace: string, name: string) { return new DomElement(name, namespace); }
  createTextNode(text: string) {
    const node = new DomNode(3, "#text");
    node.data = text;
    return node;
  }
  createComment(text: string) {
    const node = new DomNode(8, "#comment");
    node.data = text;
    return node;
  }
  getElementById(id: string) { return descendants(this).find((element) => element.id === id) ?? null; }
}

class DomStorage {
  private entries = new Map<string, string>();
  getItem(key: string) { return this.entries.get(key) ?? null; }
  setItem(key: string, value: string) { this.entries.set(key, String(value)); }
  removeItem(key: string) { this.entries.delete(key); }
  clear() { this.entries.clear(); }
}

/**
 * The tab's history: entries with a state and an address. Moving through it takes a moment.
 * Once a page adds an entry without a press since the last move, browsers' Back buttons skip
 * all of its entries, until the next press. A script's own moves skip none.
 */
class DomHistory {
  private entries: { state: unknown; url: URL; scroll: string }[] =
    [{ state: null, url: new URL("https://workspace.example/"), scroll: "auto" }];
  private index = 0;
  private pressed = false;
  private skipped = false;
  press() {
    this.pressed = true;
    this.skipped = false;
  }
  backButton() {
    if (this.skipped || !this.index) throw new Error("Back left the app.");
    this.back();
  }
  private get entry() { return this.entries[this.index]!; }
  get length() { return this.entries.length; }
  get state() { return this.entry.state; }
  get url() { return this.entry.url; }
  /** Each entry has its own, and a new one starts with that of the entry before. */
  get scrollRestoration() { return this.entry.scroll; }
  set scrollRestoration(value: string) { this.entry.scroll = value; }
  private add(state: unknown, url: string | URL) {
    const entry = { ...this.entry, state: structuredClone(state), url: new URL(url, this.url) };
    this.entries.splice(++this.index, Infinity, entry);
  }
  pushState(state: unknown, _title: string, url: string | URL = this.url) {
    if (!this.pressed) this.skipped = true;
    this.add(state, url);
  }
  replaceState(state: unknown, _title: string, url: string | URL = this.url) {
    Object.assign(this.entry, { state: structuredClone(state), url: new URL(url, this.url) });
  }
  /** An address typed by hand, or a plain link followed: its entry has no state. */
  visit(address: string) {
    const from = this.url.hash;
    this.add(null, address);
    this.arrive(from);
  }
  go(by: number) {
    setTimeout(() => {
      const from = this.url.hash;
      if (!this.entries[this.index + by]) return;
      this.index += by;
      this.arrive(from);
    });
  }
  back() { this.go(-1); }
  forward() { this.go(1); }
  private arrive(from: string) {
    this.pressed = false;
    windowTarget.dispatchEvent(new DomEvent("popstate", { bubbles: false, state: this.state }));
    if (this.url.hash !== from) windowTarget.dispatchEvent(new DomEvent("hashchange", { bubbles: false }));
  }
}

const windowTarget = new DomTarget();
const history = new DomHistory();
export const dom = new DomDocument();
dom.appendChild(dom.documentElement);
dom.documentElement.appendChild(dom.head);
dom.documentElement.appendChild(dom.body);

const globals: Record<string, unknown> = {
  window: globalThis,
  document: dom,
  history,
  innerWidth: 1280,
  innerHeight: 800,
  scrollY: 0,
  scrollTo(x: number | { top: number }, y = 0) { Object.assign(globalThis, { scrollY: typeof x === "number" ? y : x.top }); },
  localStorage: new DomStorage(),
  sessionStorage: new DomStorage(),
  Node: DomNode,
  Element: DomElement,
  HTMLElement: DomElement,
  HTMLInputElement: DomInput,
  HTMLIFrameElement: class {},
  FormData: DomFormData,
  Event: DomEvent,
  HashChangeEvent: DomEvent,
  MutationObserver: class { observe() {} disconnect() {} },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  getComputedStyle: () => ({}),
  addEventListener: windowTarget.addEventListener.bind(windowTarget),
  removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
  dispatchEvent: windowTarget.dispatchEvent.bind(windowTarget),
  // React reports what a handler throws here. It ends the program.
  reportError(error: unknown) { queueMicrotask(() => { throw error; }); },
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals))
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
Object.defineProperty(globalThis, "location", { get: () => history.url, configurable: true });

/** Mounts a component on the page. Returns the page's element and a way to take it away. */
export async function mount(node: ReactNode) {
  const { createRoot } = await import("react-dom/client");
  const container = new DomElement("div");
  dom.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(node));
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.body.removeChild(container);
    },
  };
}

/** Lets answered requests and the updates that follow them finish, or some time pass. */
export const settle = (wait = 0) => act(async () => { await new Promise((resolve) => setTimeout(resolve, wait)); });

/** The browser's Back button. */
export const goBack = () => travel(() => history.backButton());
/** The Back button twice, the second time before the page has caught up with the first. */
export const goBackTwice = (gap = 0) => travel(() => {
  history.backButton();
  setTimeout(() => history.backButton(), gap);
}, gap);
/** A page chosen from the browser's list, so many before this one. */
export const jumpBack = (pages: number) => travel(() => history.go(-pages));
export const goForward = () => travel(() => history.forward());
export const enterAddress = (address: string) => travel(() => history.visit(address));
async function travel(move: () => void, wait = 0) {
  // A browser shows what one press changed before the next. `act` would hold it back.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  move();
  // The move itself, then what the page does once it has arrived, moves of its own included.
  for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setTimeout(resolve, turn ? 0 : wait));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await settle();
}

const visible = (container: DomElement, selector: string) =>
  container.querySelectorAll(selector).filter((element) => !element.hiddenFromUser);

/** The one visible element with this selector and, when given, this text. */
export function get(container: DomElement, selector: string, text?: string) {
  const found = visible(container, selector).filter((element) => text === undefined || element.textContent === text);
  if (found.length !== 1)
    throw new Error(`Expected one ${selector} ${text ?? ""}, found ${found.length} in: ${container.textContent}`);
  return found[0]!;
}
export const getAll = visible;

/** What the page asks before it loses something, and an answer to it. */
const asking = () => dom.querySelector("[role='alertdialog']");
export const question = () => asking()?.querySelector("p")?.textContent ?? null;
export const reply = (answer: string) => click(get(asking()!, "button", answer));

function activate(element: DomElement, isTrusted = true) {
  if (element.disabled) return;
  if (isTrusted) history.press();
  const box = element instanceof DomInput && (element.type === "checkbox" || (element.type === "radio" && !element.checked)) ? element : null;
  box?.toggle();
  const allowed = element.dispatchEvent(new DomEvent("click", { isTrusted }));
  if (box) return;
  const address = element.closest("a")?.getAttribute("href");
  if (allowed && address?.startsWith("#")) return history.visit(address);
  // A submit button sends its form, the one around it or the one it names, unless a required
  // field is empty.
  const named = element.getAttribute("form");
  const form = element.localName !== "button" || element.getAttribute("type") === "button" ? null
    : named ? dom.getElementById(named) : element.closest("form");
  if (form) {
    const empty = form.querySelectorAll("[required]").some((field) => !(field as DomInput).value);
    if (allowed && !empty) form.dispatchEvent(new DomEvent("submit"));
    return;
  }
  // A label passes its click on to the control inside it.
  const label = element.closest("label");
  const control = label?.querySelector("input");
  if (control && control !== element && !element.closest("a")) activate(control, isTrusted);
}

/** A press and click. A hidden element can't be clicked, and a disabled one does nothing. */
export async function click(element: DomElement) {
  if (!element.isConnected || element.hiddenFromUser) throw new Error("The element isn't on the page.");
  await act(async () => { if (!element.disabled) element.dispatchEvent(new DomEvent("pointerdown")); });
  await act(async () => {
    element.focus();
    activate(element);
  });
}

/** One key on the focused element, then the browser's default action for it unless prevented. */
export async function press(key: string, init: Init = {}) {
  let allowed = false;
  await act(async () => {
    if (!["Escape", "Shift", "Control", "Alt", "Meta"].includes(key)) history.press();
    allowed = dom.activeElement.dispatchEvent(new DomEvent("keydown", { isTrusted: true, ...init, key }));
  });
  if (allowed && !init.isComposing && !init.ctrlKey && !init.metaKey && !init.altKey) await act(async () => {
    const focused = dom.activeElement;
    if (focused.localName === "button" && (key === "Enter" || key === " ")) activate(focused);
    else if (focused instanceof DomInput && focused.type !== "checkbox") {
      if (key.length === 1) focused.enter(focused.value + key);
      else if (key === "Backspace" && focused.value) focused.enter(focused.value.slice(0, -1));
    }
  });
  return allowed;
}

export async function type(text: string) {
  for (const key of text) await press(key);
}

/** Picks an option from a <select>. */
export async function choose(list: DomElement, value: string) {
  if (!(list instanceof DomSelect) || list.disabled || !list.options.some((option) => option.value === value))
    throw new Error(`Can't choose ${value} here.`);
  await act(async () => {
    history.press();
    for (const option of list.options) option.selected = option.value === value;
    list.dispatchEvent(new DomEvent("change"));
  });
}
