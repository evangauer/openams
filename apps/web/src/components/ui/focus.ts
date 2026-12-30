import { useEffect, useRef } from "react";

/** For a window opened without a trigger: closing it returns to whatever opened it. */
export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    onCloseAutoFocus: (event: Event) => {
      if (!opener.current?.isConnected) return;
      event.preventDefault();
      opener.current.focus();
    },
  };
}

/**
 * Browsers take focus off a control that is disabled while it works, which sends a
 * keyboard user back to the top of the page. This returns it once the control is on again.
 */
export function useKeptFocus() {
  useEffect(() => {
    let last: HTMLElement | null = null;
    const remember = ({ target }: FocusEvent) => {
      last = target instanceof HTMLElement ? target : null;
    };
    const watch = new MutationObserver((changes) => {
      if (
        last?.isConnected &&
        !last.matches(":disabled") &&
        (document.activeElement ?? document.body) === document.body &&
        changes.some(({ target }) => target.contains(last))
      )
        last.focus({ preventScroll: true });
    });
    document.addEventListener("focusin", remember);
    watch.observe(document.body, { subtree: true, attributeFilter: ["disabled"] });
    return () => {
      document.removeEventListener("focusin", remember);
      watch.disconnect();
    };
  }, []);
}
