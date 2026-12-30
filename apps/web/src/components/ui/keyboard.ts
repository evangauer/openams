import { useEffect } from "react";

/** More than a phone browser's own bars take up, less than its keyboard. */
const KEYBOARD_HEIGHT = 120;
const TYPED_IN =
  "textarea, input:not([type='checkbox'], [type='radio'], [type='file'], [type='submit'])";

/**
 * Phones draw the keyboard over the page and leave the page's height as it was, which
 * puts an open window's buttons on top of the field being typed in. While the keyboard
 * is up this marks the page and says which part can still be seen, for windows to fit
 * themselves into.
 */
export function useKeyboardSpace() {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const page = document.documentElement;
    const isUp = () => page.hasAttribute("data-keyboard");
    let field: Element | null = null;
    /** Where the page behind the window was: Safari scrolls it too, to show the field. */
    let behind: { address: string; top: number } | null = null;
    // In the middle, so the fields around it show too: Safari's Next stops at a hidden one.
    const center = () => {
      if (field?.isConnected && field.closest("[role='dialog']"))
        field.scrollIntoView({ block: "center" });
    };
    const clear = () => {
      page.removeAttribute("data-keyboard");
      page.style.removeProperty("--visible-top");
      page.style.removeProperty("--visible-height");
    };
    const fit = () => {
      const was = isUp();
      const up = page.clientHeight - view.height * view.scale > KEYBOARD_HEIGHT;
      if (up) {
        page.setAttribute("data-keyboard", "");
        page.style.setProperty("--visible-top", `${view.offsetTop}px`);
        page.style.setProperty("--visible-height", `${view.height}px`);
      } else if (was) clear();
      if (up === was) return;
      center();
      if (!up && behind?.address === window.location.href)
        window.scrollTo(0, behind.top);
    };
    const move = ({ target }: FocusEvent) => {
      field = target instanceof Element && target.matches(TYPED_IN) ? target : null;
      if (isUp()) center();
      else
        behind = field?.closest("[role='dialog']")
          ? { address: window.location.href, top: window.scrollY }
          : null;
    };
    document.addEventListener("focusin", move);
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      document.removeEventListener("focusin", move);
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      clear();
    };
  }, []);
}
