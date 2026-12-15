import { z } from "zod";
import type { ConnectedApp } from "../connected-apps";

// This is public copy. A deployment must opt in to showing a registered app
// before sign-in. Never take names, marks or instructions from a link.
const copy = z.array(z.object({
  id: z.string().min(1).max(64),
  summary: z.string().trim().min(1).max(48),
  brandName: z.string().trim().min(1).max(48).optional(),
  lettering: z.enum(["dm-sans", "dm-serif-display"]).optional(),
  title: z.string().trim().min(1).max(60).optional(),
  lead: z.string().trim().min(1).max(160).optional(),
  agencyNameHint: z.string().trim().min(1).max(120).optional(),
}).strict()).max(2);

export type SignInApp = Pick<ConnectedApp, "id" | "label" | "icon" | "logo"> & {
  summary: string;
  brandName?: string;
  lettering?: "dm-sans" | "dm-serif-display";
  accent?: string;
  title?: string;
  lead?: string;
  agencyNameHint?: string;
};

export function signInApps(apps: ConnectedApp[], value = process.env.AMS_SIGN_IN_APPS): SignInApp[] {
  if (!value) return [];
  try {
    const rows = copy.parse(JSON.parse(value));
    if (new Set(rows.map(row => row.id)).size !== rows.length) return [];
    return rows.flatMap(row => {
      const app = apps.find(item => item.id === row.id && (item.entryLinks || item.preview));
      if (!app) return [];
      const { id, label, icon, logo } = app;
      return [{ id, label, icon, logo, summary: row.summary,
        brandName: row.brandName, lettering: row.lettering, accent: app.preview?.accent,
        ...(app.entryLinks ? { title: row.title, lead: row.lead, agencyNameHint: row.agencyNameHint } : {}) }];
    });
  } catch {
    return [];
  }
}
