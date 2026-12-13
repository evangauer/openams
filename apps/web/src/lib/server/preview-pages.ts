import { z } from "zod";
import type { ConnectedApp } from "../connected-apps";

const text = (length: number) => z.string().trim().min(1).max(length);
const page = z.object({
  heading: text(56),
  emphasis: text(56),
  places: z.array(z.object({ code: text(4), name: text(32) }).strict()).min(1).max(12).optional(),
  quotes: z.array(z.object({ quote: text(180), attribution: text(72), place: text(4).optional() }).strict()).max(2).optional(),
  questions: z.array(z.object({ question: text(96), answer: text(320) }).strict()).min(1).max(4),
}).strict().refine(({ places = [], quotes = [] }) => {
  const codes = new Set(places.map(place => place.code));
  return codes.size === places.length && quotes.every(quote => !quote.place || codes.has(quote.place));
});
const pages = z.array(z.object({ id: text(32), label: text(40), page }).strict()).max(4);

export type PreviewPage = z.infer<typeof page>;
export type PreviewApp = ConnectedApp & { page?: PreviewPage };

/** Public text only. An optional page never registers an app or changes its access, frames or actions. */
export function withPreviewPages(apps: ConnectedApp[], value = process.env.AMS_PREVIEW_PAGES): PreviewApp[] {
  if (!value) return apps;
  try {
    const entries = pages.parse(JSON.parse(value));
    if (new Set(entries.map(row => row.id)).size !== entries.length) return apps;
    return apps.map(app => {
      // Preserve the existing link layout for apps with a direct action.
      if (!app.preview?.embedUrl || app.preview.action) return app;
      const entry = entries.find(item => item.id === app.id && item.label === app.label);
      return entry ? { ...app, page: entry.page } : app;
    });
  } catch {
    return apps;
  }
}
