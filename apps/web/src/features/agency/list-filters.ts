import { createContext, useContext, useState } from "react";

const EVERYTHING = { query: "", status: "all" };
type Filter = typeof EVERYTHING;
type Kept = Map<string, unknown>;

/** What the lists on the page being shown were left on. */
const Page = createContext<Kept>(new Map());
export const KeptLists = Page.Provider;

/**
 * `useState` for how a list is shown, such as its search, its tab or how far it was drawn.
 * Back finds the list the way it was left. Opening its page from the menu starts it over.
 */
export function useKept<T>(name: string, first: T) {
  const page = useContext(Page);
  const [, redraw] = useState(0);
  const now = () => (page.has(name) ? (page.get(name) as T) : first);
  const set = (next: T | ((now: T) => T)) => {
    page.set(name, typeof next === "function" ? (next as (now: T) => T)(now()) : next);
    redraw((n) => n + 1);
  };
  return [now(), set] as const;
}

/**
 * The search and status on each list, kept with the page they were set on. Back finds a
 * list the way it was left, and what was typed on one page never hides another's records.
 */
export function useListFilters(page: string) {
  const [filters, setFilters] = useState<Record<string, Filter>>({});
  const [kept] = useState(() => new Map<string, Kept>());
  if (!kept.has(page)) kept.set(page, new Map());
  const set = (patch: Partial<Filter>, on = page) =>
    setFilters((all) => ({ ...all, [on]: { ...(all[on] ?? EVERYTHING), ...patch } }));
  return {
    ...(filters[page] ?? EVERYTHING),
    /** For the lists that have more to keep: see `useKept`. */
    kept: kept.get(page)!,
    setQuery: (query: string) => set({ query }),
    setStatus: (status: string, on?: string) => set({ status }, on),
    /** Shows everything on a page again, or on every page. */
    clear: (on?: string) => {
      if (on === undefined) kept.clear();
      else kept.delete(on);
      setFilters((all) =>
        on === undefined
          ? {}
          : Object.fromEntries(Object.entries(all).filter(([key]) => key !== on)),
      );
    },
  };
}
