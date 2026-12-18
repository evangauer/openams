// Each person's own sidebar: which pages and connected apps sit in it, and in what
// order. Everything else stays reachable under Tools. Pure, so tests can replay it.

/** What a person has chosen. `hidden` tells a page they removed from one that is new. */
export type SidebarLayout = { order: string[]; hidden: string[] };
export type SidebarEntry = {
  view: string;
  /** A connected app (docs/connected-apps.md). `position` is where the deployment suggests it. */
  app?: boolean;
  position?: number;
};

/** In the sidebar until a person arranges their own. */
export const DEFAULT_SIDEBAR_VIEWS = ["home", "accounts", "renewals", "tasks"];

export function parseSidebarLayout(raw: string | null): SidebarLayout | null {
  try {
    const value = JSON.parse(raw ?? "null") as { order?: unknown; hidden?: unknown } | null;
    const strings = (list: unknown) =>
      Array.isArray(list) ? [...new Set(list.filter((item): item is string => typeof item === "string"))].slice(0, 200) : null;
    const order = strings(value?.order);
    const hidden = strings(value?.hidden);
    return order && hidden ? { order, hidden } : null;
  } catch {
    return null;
  }
}

/**
 * Splits what a person can open into their sidebar, in order, and the rest (Tools).
 * Without a saved layout: the default pages, anything pinned earlier, then connected apps.
 * With one: their order; a connected app they have never seen joins the end of the sidebar,
 * and a new built-in page waits under Tools.
 */
export function arrangeSidebar(available: SidebarEntry[], layout: SidebarLayout | null, legacyPins: string[] = []) {
  const views = available.map((entry) => entry.view);
  const has = new Set(views);
  let shown: string[];
  if (!layout) {
    shown = [...new Set([...DEFAULT_SIDEBAR_VIEWS, ...legacyPins])].filter((view) => has.has(view));
    const apps = available.filter((entry) => entry.app);
    let previous = -1;
    for (const app of apps.filter((entry) => entry.position !== undefined).sort((a, b) => a.position! - b.position!)) {
      previous = Math.min(shown.length, Math.max(previous + 1, app.position! - 1));
      shown.splice(previous, 0, app.view);
    }
    shown.push(...apps.filter((entry) => entry.position === undefined).map((entry) => entry.view));
  } else {
    const known = new Set([...layout.order, ...layout.hidden]);
    shown = [
      ...layout.order.filter((view) => has.has(view)),
      ...available.filter((entry) => entry.app && !known.has(entry.view)).map((entry) => entry.view),
    ];
  }
  const inSidebar = new Set(shown);
  return { shown, rest: views.filter((view) => !inSidebar.has(view)) };
}

/** The layout to save after a change, keeping choices about pages that aren't available right now. */
export function layoutFrom(shown: string[], rest: string[], previous: SidebarLayout | null): SidebarLayout {
  const current = new Set([...shown, ...rest]);
  return {
    order: [...shown, ...(previous?.order.filter((view) => !current.has(view)) ?? [])],
    hidden: [...rest, ...(previous?.hidden.filter((view) => !current.has(view)) ?? [])],
  };
}

export function moveInSidebar(shown: string[], view: string, to: number) {
  const from = shown.indexOf(view);
  if (from < 0) return shown;
  const next = shown.filter((item) => item !== view);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, view);
  return next;
}
