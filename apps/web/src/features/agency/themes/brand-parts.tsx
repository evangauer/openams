"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  GripVertical,
  LayoutGrid,
  MessagesSquare,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Settings,
  X,
  type LucideIcon,
} from "lucide-react";
import { useBackCloses } from "@/components/ui/back";
import {
  AGENCY_SCHEMES,
  setAgencyScheme,
  useAgencyScheme,
  useAgencyTheme,
} from "../theme";
import { useTeamChat } from "../team-chat";
import {
  DEFAULT_SIDEBAR_VIEWS,
  arrangeSidebar,
  layoutFrom,
  moveInSidebar,
  parseSidebarLayout,
  type SidebarLayout,
} from "../sidebar-layout";

/** Settings → Appearance in the OpenAMS take: pick the agency's color scheme. */
export function BrandSchemePicker() {
  const theme = useAgencyTheme();
  const scheme = useAgencyScheme();
  if (theme !== "brand") return null;
  return (
    <section
      className="agency-panel agency-settings brand-schemes"
      aria-labelledby="brand-schemes-title"
    >
      <h2 id="brand-schemes-title">Appearance</h2>
      <p>
        Choose your color scheme. It applies on this device; every scheme keeps
        text readable (WCAG AA).
      </p>
      <div className="brand-scheme-grid" role="group" aria-label="Color scheme">
        {AGENCY_SCHEMES.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={scheme === option.id}
            onClick={() => setAgencyScheme(option.id)}
          >
            <span className="brand-scheme-dots" aria-hidden="true">
              {option.palette.map((color) => (
                <i key={color} style={{ background: color }} />
              ))}
            </span>
            <span className="brand-scheme-name">
              <span>
                {option.label}
                <small>{option.detail}</small>
              </span>
              {scheme === option.id && <Check size={16} aria-hidden="true" />}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ navigation */

/** `app`: a connected app. `position`: where the deployment suggests it sits. */
export type NavItem = { view: string; label: string; icon: LucideIcon; app?: boolean; position?: number };

const SETTINGS_ITEM: NavItem = { view: "settings", label: "Settings", icon: Settings };
const SIDEBAR_STORAGE_KEY = "openams.sidebar";
/** Pins from before a person could arrange the whole sidebar; read until they do. */
const PIN_STORAGE_KEY = "openams.pins";
type SidebarChoice = { layout: SidebarLayout | null; pins: string[] };
const NO_CHOICE: SidebarChoice = { layout: null, pins: [] };
const sidebarListeners = new Set<() => void>();
let sidebarSnapshot: SidebarChoice | null = null;

function readSidebarChoice(): SidebarChoice {
  if (sidebarSnapshot) return sidebarSnapshot;
  let pins: string[] = [];
  let layout: SidebarLayout | null = null;
  try {
    layout = parseSidebarLayout(localStorage.getItem(SIDEBAR_STORAGE_KEY));
    const value: unknown = JSON.parse(localStorage.getItem(PIN_STORAGE_KEY) || "[]");
    if (Array.isArray(value)) pins = value.filter((item): item is string => typeof item === "string");
  } catch {
    // The default sidebar applies when browser storage is unavailable.
  }
  sidebarSnapshot = { layout, pins };
  return sidebarSnapshot;
}

function writeSidebarLayout(layout: SidebarLayout | null) {
  sidebarSnapshot = { layout, pins: layout ? [] : readSidebarChoice().pins };
  try {
    if (layout) localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify(layout));
    else {
      localStorage.removeItem(SIDEBAR_STORAGE_KEY);
      localStorage.removeItem(PIN_STORAGE_KEY);
      sidebarSnapshot = NO_CHOICE;
    }
  } catch {
    // The arrangement still applies until the page reloads.
  }
  sidebarListeners.forEach((listener) => listener());
}

/**
 * A person's sidebar: the pages and connected apps they can open, split into the ones in
 * their sidebar (in their order) and the rest, with the ways to change that. Kept on
 * this device.
 */
function useSidebar(items: NavItem[]) {
  const choice = useSyncExternalStore(
    (listener) => {
      sidebarListeners.add(listener);
      return () => sidebarListeners.delete(listener);
    },
    readSidebarChoice,
    () => NO_CHOICE,
  );
  const entries = [...items, SETTINGS_ITEM];
  const { shown, rest } = arrangeSidebar(entries, choice.layout, choice.pins);
  const find = (views: string[]) => views.flatMap((view) => entries.filter((item) => item.view === view));
  const save = (nextShown: string[]) => {
    const inSidebar = new Set(nextShown);
    writeSidebarLayout(layoutFrom(nextShown, entries.map((item) => item.view).filter((view) => !inSidebar.has(view)), choice.layout));
  };
  return {
    entries,
    shown: find(shown),
    rest: find(rest),
    arranged: choice.layout !== null,
    add: (view: string) => save([...shown.filter((item) => item !== view), view]),
    remove: (view: string) => save(shown.filter((item) => item !== view)),
    move: (view: string, to: number) => save(moveInSidebar(shown, view, to)),
    reset: () => writeSidebarLayout(null),
  };
}

/** Settings → Sidebar in the OpenAMS take: a person arranges their own sidebar. */
export function BrandSidebarSettings({ items }: { items: NavItem[] }) {
  const theme = useAgencyTheme();
  const sidebar = useSidebar(items);
  const [dragging, setDragging] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  if (theme !== "brand") return null;
  const move = (item: NavItem, to: number) => {
    sidebar.move(item.view, to);
    setSaid(`${item.label} moved to position ${Math.max(0, Math.min(sidebar.shown.length - 1, to)) + 1}.`);
  };
  return (
    <section className="agency-panel agency-settings brand-sidebar-settings" aria-labelledby="brand-sidebar-title">
      <h2 id="brand-sidebar-title">Sidebar</h2>
      <p>
        Put the pages and apps you use most in your sidebar, in the order you want. The
        rest stay one click away under Tools. This is your own layout, kept on this device.
      </p>
      <div className="brand-sidebar-columns">
        <div>
          <h3>In your sidebar</h3>
          {sidebar.shown.length === 0 && <p className="brand-sidebar-empty">Nothing here. Everything is under Tools.</p>}
          <ol aria-label="In your sidebar">
            {sidebar.shown.map((item, index) => (
              <li
                key={item.view}
                draggable
                data-dragging={dragging === item.view || undefined}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", item.view);
                  setDragging(item.view);
                }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const moved = sidebar.shown.find((entry) => entry.view === dragging);
                  if (moved) move(moved, index);
                  setDragging(null);
                }}
              >
                <GripVertical size={15} className="brand-sidebar-grip" aria-hidden="true" />
                <item.icon size={16} aria-hidden="true" />
                <span>{item.label}</span>
                {item.app && <em>App</em>}
                <span className="brand-sidebar-actions">
                  <button type="button" disabled={index === 0} aria-label={`Move ${item.label} up`} title="Move up" onClick={() => move(item, index - 1)}>
                    <ArrowUp size={15} />
                  </button>
                  <button type="button" disabled={index === sidebar.shown.length - 1} aria-label={`Move ${item.label} down`} title="Move down" onClick={() => move(item, index + 1)}>
                    <ArrowDown size={15} />
                  </button>
                  <button type="button" aria-label={`Remove ${item.label} from your sidebar`} title="Remove from sidebar"
                    onClick={() => { sidebar.remove(item.view); setSaid(`${item.label} moved to Tools.`); }}>
                    <X size={15} />
                  </button>
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <h3>Under Tools</h3>
          {sidebar.rest.length === 0 && <p className="brand-sidebar-empty">Everything is in your sidebar.</p>}
          <ul aria-label="Under Tools">
            {sidebar.rest.map((item) => (
              <li key={item.view}>
                <item.icon size={16} aria-hidden="true" />
                <span>{item.label}</span>
                {item.app && <em>App</em>}
                <span className="brand-sidebar-actions">
                  <button type="button" className="brand-sidebar-add" aria-label={`Add ${item.label} to your sidebar`}
                    onClick={() => { sidebar.add(item.view); setSaid(`${item.label} added to your sidebar.`); }}>
                    <Plus size={14} /> Add
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="brand-sidebar-foot">
        <button type="button" className="agency-button" disabled={!sidebar.arranged}
          onClick={() => { sidebar.reset(); setSaid("Sidebar reset."); }}>
          <RotateCcw size={14} /> Reset to the standard sidebar
        </button>
        <span role="status" aria-live="polite">{said}</span>
      </div>
    </section>
  );
}

export interface BrandDemoActions {
  busy: boolean;
  restart: () => void;
  /** Back to the working agency. Absent in the public demo, which has none. */
  exit?: () => void;
  /** The public demo's way onward (AMS_DEMO_LINK_URL). */
  link?: { url: string; label: string } | null;
}

/**
 * The OpenAMS take's sidebar: the pages and connected apps a person keeps there, in their
 * order (My day, Accounts, Renewals, Tasks and any connected apps until they change it),
 * then a Tools flyout (hover or click) with the rest and the demo controls. Anything
 * can be pinned from Tools; Settings → Sidebar arranges the whole list.
 */
export function BrandNav({
  items,
  isCurrent,
  navigate,
  taskCount,
  demo,
}: {
  /** Every page and connected app this person can open. */
  items: NavItem[];
  isCurrent: (view: string) => boolean;
  navigate: (view: string) => void;
  /** Null while it isn't known. */
  taskCount: number | null;
  demo: BrandDemoActions | null;
}) {
  const sidebar = useSidebar(items);
  const pins = sidebar.shown.map((item) => item.view);
  const chat = useTeamChat();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(
    null,
  );
  // On wide screens the panel floats beside the sidebar, rendered at the document
  // root so no stacking context can bury it; in the phone menu it opens inline.
  const [floating, setFloating] = useState(true);
  const toolsButton = useRef<HTMLButtonElement>(null);
  const toolsArea = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusPanel = useRef(false);
  const closeTimer = useRef<number | undefined>(undefined);

  // Tools lists everything that isn't a fixture of the standard sidebar, pinned or not,
  // plus any standard page this person has taken out, so nothing is ever unreachable.
  const tools = sidebar.entries.filter(
    (item) => !DEFAULT_SIDEBAR_VIEWS.includes(item.view) || !pins.includes(item.view),
  );
  const groups = [
    ["Client work", ["inbox", "notes", "forms", "documents", "portal"]],
    ["Sales", ["opportunities", "carriers"]],
    ["Policy service", ["services", "policies", "policychanges", "certificates", "claims"]],
    ["Money and reporting", ["financials", "reports", "audit"]],
    ["Agency", ["team", "suggestions", "settings"]],
  ] as const;
  const groupedTools: { heading: string; entries: typeof tools }[] = groups.map(([heading, keys]) => ({
    heading, entries: tools.filter(item => keys.some(key => key === item.view)),
  }));
  groupedTools.unshift({
    heading: "Other tools",
    entries: tools.filter(item => !groups.some(([, keys]) => keys.some(key => key === item.view))),
  });
  const hoverOnly = useRef(false);
  const toolsCurrent = sidebar.rest.some((item) => isCurrent(item.view));
  // In the phone menu, Back closes the menu it is in.
  useBackCloses(() => setOpen(false), open && floating);

  function show() {
    window.clearTimeout(closeTimer.current);
    const float = !window.matchMedia("(max-width: 780px)").matches;
    setFloating(float);
    const box = toolsButton.current?.getBoundingClientRect();
    const edge = toolsButton.current
      ?.closest(".agency-sidebar")
      ?.getBoundingClientRect().right;
    if (box && float)
      setPosition({
        top: Math.max(12, Math.min(box.top - 8, window.innerHeight - 572)),
        left: (edge ?? box.right) + 12,
      });
    setOpen(true);
  }
  function hideSoon() {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 180);
  }
  function go(view: string) {
    setOpen(false);
    navigate(view);
  }
  function togglePin(view: string) {
    if (pins.includes(view)) sidebar.remove(view);
    else sidebar.add(view);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toolsButton.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!toolsArea.current?.contains(target) && !panel.current?.contains(target))
        setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  // Opened from the keyboard or a click: move focus into the panel, which sits
  // outside the sidebar in the document when floating.
  useEffect(() => {
    if (!open || !focusPanel.current) return;
    focusPanel.current = false;
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [open]);

  const toolsPanel = (
    <div
      id="brand-tools-panel"
      className="brand-tools-panel"
      role="region"
      aria-label="Tools"
      ref={panel}
      style={floating ? (position ?? undefined) : undefined}
      onMouseEnter={floating ? show : undefined}
      onMouseLeave={floating ? () => { if (hoverOnly.current) hideSoon(); } : undefined}
    >
      <p className="brand-tools-title">
        Tools <small>Pin the ones you use to the sidebar</small>
      </p>
      {groupedTools.map(({heading, entries}) => entries.length > 0 && (
        <section key={heading} className="brand-tools-section">
          <h3>{heading}</h3>
          <ul>
        {entries.map(({ view, label, icon: Icon }) => {
          const isPinned = pins.includes(view);
          return (
            <li key={view} data-pinned={isPinned || undefined}>
              <button
                type="button"
                className="brand-tools-item"
                aria-current={isCurrent(view) ? "page" : undefined}
      title={label}
                onClick={() => go(view)}
              >
                <Icon size={16} />
                <span>{label}</span>
              </button>
              <button
                type="button"
                className="brand-tools-pin"
                aria-pressed={isPinned}
                aria-label={
                  isPinned ? `Unpin ${label}` : `Pin ${label} to the sidebar`
                }
                title={isPinned ? "Unpin" : "Pin to sidebar"}
                onClick={() => togglePin(view)}
              >
                {isPinned ? <PinOff size={14} /> : <Pin size={14} />}
              </button>
            </li>
          );
        })}
          </ul>
        </section>
      ))}
      {demo && (
        <div className="brand-tools-demo">
          <p>
            <strong>Demo agency</strong> · Fictional records
          </p>
          <div>
            <button
              type="button"
              disabled={demo.busy}
              onClick={() => {
                setOpen(false);
                demo.restart();
              }}
            >
              <RotateCcw size={14} /> Fresh demo
            </button>
            {demo.exit && (
              <button
                type="button"
                disabled={demo.busy}
                onClick={() => {
                  setOpen(false);
                  demo.exit?.();
                }}
              >
                Leave demo <ArrowRight size={14} />
              </button>
            )}
            {demo.link && (
              <a href={demo.link.url}>
                {demo.link.label} <ArrowRight size={14} />
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );

  const navButton = ({ view, label, icon: Icon }: NavItem) => (
    <button
      key={view}
      type="button"
      aria-current={isCurrent(view) ? "page" : undefined}
      onClick={() => navigate(view)}
    >
      <Icon size={17} />
      <span>{label}</span>
      {view === "tasks" && taskCount !== null && <em>{taskCount}</em>}
    </button>
  );

  const chatButton = chat && (<button key="chat"
          type="button"
          className="team-chat-nav"
          title="Team chat"
          aria-expanded={chat.isOpen}
          aria-controls={chat.isOpen ? "team-chat" : undefined}
          aria-label={
            chat.unread()
              ? `Team chat, ${chat.unread()} unread`
              : "Team chat"
          }
          onClick={chat.toggle}
        >
          <MessagesSquare size={17} />
          <span>Team chat</span>
          {chat.unread() > 0 && <em aria-hidden="true">{chat.unread()}</em>}
        </button>);
  const pinnedButton = (item: NavItem) => (<div className="brand-nav-pin-row" key={item.view}>
              {navButton(item)}
              <button
                type="button"
                className="brand-unpin"
                aria-label={`Unpin ${item.label}`}
                onClick={() => togglePin(item.view)}
              >
                <PinOff size={14} />
              </button>
            </div>);
  const toolsButtonGroup = (<div key="tools"
        className="brand-tools"
        ref={toolsArea}
        onPointerEnter={event => {
          if (event.pointerType !== "mouse" || !window.matchMedia("(hover: hover)").matches) return;
          window.clearTimeout(closeTimer.current);
          if (open) return;
          hoverOnly.current = true;
          show();
        }}
        onMouseLeave={() => { if (hoverOnly.current) hideSoon(); }}
      >
        <button
          type="button"
          ref={toolsButton}
          className="brand-tools-button"
          title="Tools"
          aria-expanded={open}
          aria-controls="brand-tools-panel"
          aria-current={toolsCurrent ? "page" : undefined}
          onClick={() => {
            if (open && !hoverOnly.current) return setOpen(false);
            hoverOnly.current = false;
            if (open) panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
            else focusPanel.current = true;
            show();
          }}
        >
          <LayoutGrid size={17} />
          <span>Tools</span>
          <ChevronRight size={15} className="brand-tools-chevron" />
        </button>
        {open && !floating && toolsPanel}
      </div>);
  return (
    <nav aria-label="Agency navigation" className="brand-nav">
      {sidebar.shown.map((item) =>
        DEFAULT_SIDEBAR_VIEWS.includes(item.view) ? navButton(item) : pinnedButton(item),
      )}
      {chatButton}
      {toolsButtonGroup}
      {open && floating && createPortal(toolsPanel, document.body)}
    </nav>
  );
}
