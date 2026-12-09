import {
  BadgeCheck, Blocks, Calculator, ChartColumn, Mail, MapPin, Megaphone, Phone, Sparkles, Store, type LucideIcon,
} from "lucide-react";
import type { ConnectedApp } from "@/lib/connected-apps";

const icons: Record<NonNullable<ConnectedApp["icon"]>, LucideIcon> = {
  blocks: Blocks, store: Store, sparkles: Sparkles, "map-pin": MapPin, megaphone: Megaphone,
  "badge-check": BadgeCheck, calculator: Calculator, "chart-column": ChartColumn, mail: Mail, phone: Phone,
};

/** The sidebar icon a connected app registered, or the default. */
export const appIcon = (app: Pick<ConnectedApp, "icon">) => icons[app.icon ?? "blocks"];
