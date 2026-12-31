// Stands in for @radix-ui/react-dropdown-menu on the small page: see screens.ts.
import { createContext, createElement, useContext, type ReactNode } from "react";

type Props = { children?: ReactNode; className?: string };
const Menu = createContext({ open: false, change: (_open: boolean) => {} });

export const Root = ({ open = false, onOpenChange = () => {}, children }: Props & { open?: boolean; onOpenChange?: (open: boolean) => void }) =>
  createElement(Menu.Provider, { value: { open, change: onOpenChange } }, children);
/** Around the page's own button. The menu opens when that is pressed down, before the click. */
export function Trigger({ children }: Props) {
  const { open, change } = useContext(Menu);
  return createElement("span", { onPointerDown: () => change(!open) }, children);
}
export const Portal = ({ children }: Props) => children;
export function Content({ children, className }: Props) {
  return useContext(Menu).open ? createElement("div", { role: "menu", className }, children) : null;
}
export const Group = "div";
export const Label = "div";
export const Separator = "hr";
export function Item({ children, onSelect }: Props & { onSelect?: () => void }) {
  const { change } = useContext(Menu);
  return createElement("button", { type: "button", role: "menuitem", onClick: () => { onSelect?.(); change(false); } }, children);
}
