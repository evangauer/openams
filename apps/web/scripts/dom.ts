// A small DOM for regression programs that mount React components and use them as a person
// would: a tree, bubbling events, focus, and the browser's default actions for clicks and
// keys. It has no layout or styles; check those in a browser. Import it before react-dom.
import { act, type ReactNode } from "react";

type Listener = (event: DomEvent) => void;
type Init = Partial<Pick<DomEvent, "bubbles" | "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing">>;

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
  /** One compound selector: a tag, .classes and [attributes] with = or ^=. */
  querySelectorAll(selector: string): DomElement[] {
    const parts = selector.match(/^([a-z0-9]*)((?:\.[\w-]+|\[[\w-]+(?:\^?=(?:"[^"]*"|'[^']*'))?\])*)$/);
    if (!selector || !parts) throw new Error(`Unsupported selector: ${selector}`);
    const [, tag, rest] = parts;
    const tests = rest!.match(/\.[\w-]+|\[[^\]]+\]/g) ?? [];
    return descendants(this).filter((element) => (!tag || element.localName === tag) && tests.every((test) => {
      if (test.startsWith(".")) return (element.getAttribute("class") ?? "").split(/\s+/).includes(test.slice(1));
      const [, name, operator, quoted] = test.match(/^\[([\w-]+)(?:(\^?=)(.*))?\]$/)!;
      const value = element.getAttribute(name!);
      if (!operator || value === null) return value !== null;
      const expected = quoted!.slice(1, -1);
      return operator === "=" ? value === expected : value.startsWith(expected);
    }));
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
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
  closest(test: (element: DomElement) => boolean): DomElement | null {
    return test(this) ? this : this.parentElement?.closest(test) ?? null;
  }
  get hiddenFromUser() { return Boolean(this.closest((element) => element.hasAttribute("hidden"))); }
  get disabled() {
    return ["button", "input", "select", "textarea"].includes(this.localName) && (this.hasAttribute("disabled") ||
      Boolean(this.closest((element) => element.localName === "fieldset" && element.hasAttribute("disabled"))));
  }
  focus() {
    const focusable = this.hasAttribute("tabindex") || ["button", "input", "select", "textarea", "a"].includes(this.localName);
    if (!focusable || this.disabled || !this.isConnected || this.hiddenFromUser || dom.activeElement === this) return;
    dom.activeElement.blur();
    dom.activeElement = this;
    this.dispatchEvent(new DomEvent("focus", { bubbles: false }));
    this.dispatchEvent(new DomEvent("focusin"));
  }
  blur() {
    if (dom.activeElement !== this || this === dom.body) return;
    dom.activeElement = dom.body;
    this.dispatchEvent(new DomEvent("blur", { bubbles: false }));
    this.dispatchEvent(new DomEvent("focusout"));
  }
}

/** React follows an input's value and checked through these prototype accessors. */
class DomInput extends DomElement {
  private currentValue: string | null = null;
  private currentChecked = false;
  defaultChecked = false;
  selectionStart = 0;
  selectionEnd = 0;
  setSelectionRange(start: number, end: number) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  constructor() { super("input"); }
  get type() { return this.getAttribute("type") ?? "text"; }
  set type(value: string) { this.setAttribute("type", value); }
  get defaultValue() { return this.getAttribute("value") ?? ""; }
  set defaultValue(value: string) { this.setAttribute("value", value); }
  get value() { return this.currentValue ?? this.defaultValue; }
  set value(value: string) { this.currentValue = String(value); }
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
  selected = false;
  defaultSelected = false;
  constructor() { super("option"); }
  get value() { return this.getAttribute("value") ?? this.textContent; }
}
class DomSelect extends DomElement {
  constructor() { super("select"); }
  get options() { return descendants(this).filter((element) => element instanceof DomOption); }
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
    return name === "input" ? new DomInput() : name === "select" ? new DomSelect() :
      name === "option" ? new DomOption() : new DomElement(name);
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

const windowTarget = new DomTarget();
export const dom = new DomDocument();
dom.appendChild(dom.documentElement);
dom.documentElement.appendChild(dom.head);
dom.documentElement.appendChild(dom.body);

let location = new URL("https://workspace.example/");
const globals: Record<string, unknown> = {
  window: globalThis,
  document: dom,
  history: {
    state: null,
    replaceState(_state: unknown, _title: string, url?: string | URL) {
      if (url !== undefined) location = new URL(url, location);
    },
  },
  localStorage: new DomStorage(),
  sessionStorage: new DomStorage(),
  Node: DomNode,
  Element: DomElement,
  HTMLElement: DomElement,
  HTMLInputElement: DomInput,
  HTMLIFrameElement: class {},
  HashChangeEvent: DomEvent,
  MutationObserver: class { observe() {} disconnect() {} },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  addEventListener: windowTarget.addEventListener.bind(windowTarget),
  removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
  dispatchEvent: windowTarget.dispatchEvent.bind(windowTarget),
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals))
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
Object.defineProperty(globalThis, "location", { get: () => location, configurable: true });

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

/** Lets answered requests and the updates that follow them finish. */
export const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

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

function activate(element: DomElement) {
  if (element.disabled) return;
  const box = element instanceof DomInput && element.type === "checkbox" ? element : null;
  box?.toggle();
  element.dispatchEvent(new DomEvent("click"));
  if (box) return;
  // A label passes its click on to the control inside it.
  const label = element.closest((ancestor) => ancestor.localName === "label");
  const control = label?.querySelector("input");
  if (control && !element.closest((ancestor) => ancestor.localName === "a")) activate(control);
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
  await act(async () => { allowed = dom.activeElement.dispatchEvent(new DomEvent("keydown", { ...init, key })); });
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
