// Lets a regression program use the app's own screens on the small page (dom.ts): styles are
// left out, and windows are drawn in place by the parts below, which stand in for
// @radix-ui/react-dialog, and menus by those in menu.ts. The app's own dialog.tsx runs as it is.
// Import this after dom.ts, then the screens with `await import(…)`.
import { registerHooks } from "node:module";
import { createContext, createElement, useContext, useEffect, useRef, type ReactNode } from "react";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".css"))
      return { url: "data:text/javascript,export%20default%20{}", shortCircuit: true };
    if (specifier === "@radix-ui/react-dialog") return { url: import.meta.url, shortCircuit: true };
    if (specifier === "@radix-ui/react-dropdown-menu") return next(new URL("menu.ts", import.meta.url).href, context);
    return next(specifier, context);
  },
});

type Props = { children?: ReactNode; className?: string };
const Window = createContext({ open: false, change: (_open: boolean) => {} });

export const Root = ({ open = false, onOpenChange, children }: Props & { open?: boolean; onOpenChange?: (open: boolean) => void }) =>
  createElement(Window.Provider, { value: { open, change: onOpenChange ?? (() => {}) } }, children);
export const Trigger = () => null;
export const Overlay = () => null;
export const Portal = ({ children }: Props) => children;
export const Title = ({ children }: Props) => createElement("h2", null, children);
export const Description = ({ children }: Props) => createElement("p", null, children);

/** A window takes the keyboard when it opens, and leaves it nowhere when it closes. */
export function Content({ children, className, onInput }: Props & { onInput?: () => void }) {
  const { open } = useContext(Window);
  return open ? createElement(Opened, { className, onInput }, children) : null;
}
function Opened({ children, className, onInput }: Props & { onInput?: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  return createElement("div", { ref: box, role: "dialog", tabIndex: -1, className, onInput }, children);
}
export function Close({ onClick, children, ...props }: Props & { onClick?: (event: { defaultPrevented: boolean }) => void; ref?: never }) {
  const { change } = useContext(Window);
  return createElement("button", {
    ...props,
    onClick: (event: { defaultPrevented: boolean }) => {
      onClick?.(event);
      if (!event.defaultPrevented) change(false);
    },
  }, children);
}
