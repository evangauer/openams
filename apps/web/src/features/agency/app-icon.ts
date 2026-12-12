import { createElement } from "react";
import {
  BadgeCheck, Blocks, Calculator, ChartColumn, Mail, MapPin, Megaphone, Phone, Sparkles, Store, type LucideIcon,
  type LucideProps,
} from "lucide-react";
import type { ConnectedApp } from "@/lib/connected-apps";

const icons: Record<NonNullable<ConnectedApp["icon"]>, LucideIcon> = {
  blocks: Blocks, store: Store, sparkles: Sparkles, "map-pin": MapPin, megaphone: Megaphone,
  "badge-check": BadgeCheck, calculator: Calculator, "chart-column": ChartColumn, mail: Mail, phone: Phone,
};

const logos = new Map<string, LucideIcon>();

/**
 * A registered logo drawn where an icon goes, at the icon's size. Decorative: the app's name
 * is always next to it. One component per logo, so React keeps the image between renders.
 */
function logoIcon(src: string): LucideIcon {
  let Logo = logos.get(src);
  if (!Logo) {
    const draw = ({ size = 24, className }: LucideProps) => createElement("img", {
      src, alt: "", "aria-hidden": true, width: Number(size), height: Number(size), decoding: "async",
      className: ["agency-app-logo", className].filter(Boolean).join(" "),
    });
    Logo = draw as unknown as LucideIcon;
    logos.set(src, Logo);
  }
  return Logo;
}

/** The connected app's logo, or the sidebar icon it registered, or the default. */
export const appIcon = (app: Pick<ConnectedApp, "icon" | "logo">) =>
  app.logo ? logoIcon(app.logo) : icons[app.icon ?? "blocks"];
