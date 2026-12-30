"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useBackCloses } from "@/components/ui/back";

/** Where the workspace sidebar becomes a drawer behind a menu button (connected-app-layout.css). */
export const NARROW_WORKSPACE_QUERY = "(max-width: 780px)";

/**
 * The narrow-screen workspace menu. A button in the top bar opens the sidebar as a drawer;
 * while it is open, the top bar and the page are inert. Escape, Back, the close button, a
 * tap outside the drawer, navigation (a hash change) or a window that becomes wide closes it.
 * Focus moves into the drawer when it opens and back to the menu button when it closes.
 */
export function useWorkspaceMenu() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const restoreFocus = useRef(false);
  const close = useCallback(() => {
    restoreFocus.current = true;
    setOpen(false);
  }, []);
  const toggle = useCallback(() => setOpen((value) => !value), []);
  useBackCloses(close, open);
  useEffect(() => {
    if (!open) {
      // The button is focusable again once the top bar stops being inert.
      if (restoreFocus.current) button.current?.focus();
      restoreFocus.current = false;
      return;
    }
    drawer.current?.querySelector<HTMLElement>("button:not(:disabled), select:not(:disabled), a[href]")?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    const narrow = window.matchMedia(NARROW_WORKSPACE_QUERY);
    // Wide again: the sidebar is back in place, and the menu button is hidden.
    const resized = () => {
      if (!narrow.matches) setOpen(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("hashchange", close);
    narrow.addEventListener("change", resized);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("hashchange", close);
      narrow.removeEventListener("change", resized);
    };
  }, [open, close]);
  return { open, toggle, close, button, drawer };
}
