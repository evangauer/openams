// One look for the things every page has. A list is searched with the shared box (.agency-search)
// and filtered with the shared tabs (.portal-tabs), and a window's main button stays in view.
// What still differs is listed or counted below: those numbers may go down, never up.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const features = new URL("../src/features/", import.meta.url);
const files = (readdirSync(features, { recursive: true }) as string[]).sort();
const read = (name: string) => readFileSync(new URL(name, features), "utf8");

type Element = { name: string; attributes: string; parent?: Element };
/** The elements in a page's source, each with the one around it. */
function elements(source: string) {
  const text = source.replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gm, "");
  const found: Element[] = [];
  const open: Element[] = [];
  for (const { index, 0: start, 1: closing, 2: name = "" } of text.matchAll(/<(\/?)([A-Za-z][\w.]*)(?=[\s/>])/g)) {
    if (closing) {
      // Whatever is still open inside it was a type, such as useState<string>.
      const at = open.findLastIndex((element) => element.name === name);
      if (at >= 0) open.length = at;
      continue;
    }
    let end = index + start.length;
    for (let depth = 0, quote = ""; end < text.length; end++) {
      const at = text[end]!;
      if (quote) {
        if (at === "\\") end++;
        else if (at === quote) quote = "";
      } else if ("\"'`".includes(at)) quote = at;
      else if (at === "{") depth++;
      else if (at === "}") depth--;
      else if (at === ">" && !depth) break;
    }
    const element = { name, attributes: text.slice(index + start.length, end), parent: open.at(-1) };
    found.push(element);
    if (!element.attributes.endsWith("/")) open.push(element);
  }
  return found;
}
const pages = files.filter((name) => name.endsWith(".tsx")).map((name) => [name, elements(read(name))] as const);
const has = (element: Element | undefined, name: string) =>
  new RegExp(`className=(?:"|\\{[^}]*")(?:[^"]* )?${name}[ "]`).test(element?.attributes ?? "");
/** What each page has of something, against what it may have. */
const only = (found: string[], allowed: Record<string, number>, what: string) => {
  for (const name of new Set(found)) {
    const count = found.filter((each) => each === name).length, limit = allowed[name] ?? 0;
    assert.ok(count <= limit, `${name}: ${count} ${what}, and it may have ${limit}`);
  }
  for (const [name, limit] of Object.entries(allowed))
    if (found.filter((each) => each === name).length < limit) console.log(`${name} has fewer than ${limit} ${what} now: lower its limit.`);
};

// 1. One look for tabs, whether they open a section or filter a list. A button that stays pressed
// is one of them, unless its page is listed here.
const bars = new Set<Element>();
const pressed = pages.flatMap(([name, all]) => all.flatMap((element) => {
  if (element.name !== "button" || !/\baria-pressed=/.test(element.attributes)) return [];
  if (!has(element.parent, "portal-tabs")) return [name];
  bars.add(element.parent!);
  return [];
}));
only(pressed, {
  // Lists that still have filters of their own.
  "agency/al3-comparison.tsx": 1,
  "agency/application-editor.tsx": 1,
  "agency/certificate-templates.tsx": 1,
  "agency/download-exceptions.tsx": 2,
  "agency/statement-review.tsx": 1,
  // The client's portal, which has a look of its own.
  "portal/client-pages.tsx": 2,
  // A choice in a form, a view of a report, a switch or a reaction.
  "agency/agency-bill-report.tsx": 1,
  "agency/change-detail.tsx": 1,
  "agency/download-decision.tsx": 1,
  "agency/editor.tsx": 1,
  "agency/exception-home.tsx": 2,
  "agency/feature-preview.tsx": 1,
  "agency/form-builder.tsx": 3,
  "agency/forms.tsx": 1,
  "agency/issued-policy.tsx": 1,
  "agency/renewal-marketing.tsx": 1,
  "agency/renewal-report.tsx": 2,
  "agency/suggestions.tsx": 3,
  "agency/team-chat.tsx": 2,
  "agency/themes/brand-parts.tsx": 2,
}, 'pressed buttons outside a bar of tabs (className="portal-tabs")');
assert.ok(bars.size >= 11, "the lists' filters were found");
for (const [name, all] of pages)
  for (const element of all)
    if (/\brole="tablist"/.test(element.attributes) && name !== "agency/suggestions.tsx")
      assert.ok(has(element, "portal-tabs"), `${name}: tabs use className="portal-tabs"`);

// 2. One search box, whether or not it has an icon.
let boxes = 0;
const searches = pages.flatMap(([name, all]) => all.flatMap((element) => {
  if (element.name !== "input") return [];
  const search = /\btype="search"|\b(?:aria-label|placeholder)=(?:"|\{`)(?:Search|Find)\b/.test(element.attributes) ||
    all.some((other) => other.name === "Search" && other.parent === element.parent);
  if (!search) return [];
  if (!has(element.parent, "agency-search")) return [name];
  boxes++;
  return [];
}));
only(searches, {
  // Inside a list that opens from a field or a menu, and in a form or a window's own list.
  "agency/account-profile.tsx": 1,
  "agency/agency-switcher.tsx": 1,
  "agency/application-fields.tsx": 1,
  "agency/editor.tsx": 1,
  "agency/picker.tsx": 1,
  "portal/account-picker.tsx": 1,
  // One of a row of filters, each with its name above it.
  "portal/service-pages.tsx": 1,
}, 'search fields outside the shared box (className="agency-search")');
assert.ok(boxes >= 17, "the pages' search boxes were found");

// 3. Save, Send or File is in a window's bottom bar, which stays in view on a phone however far
// the form above it goes. The service inbox and the client's portal have drawers for windows.
const inside = (element: Element | undefined, test: (each: Element) => boolean): boolean =>
  !!element && (test(element) || inside(element.parent, test));
let pinned = 0;
const loose = pages.flatMap(([name, all]) => all.flatMap((element) => {
  const drawer = has(element, "cp-primary");
  if (element.name !== "button" || !(drawer || has(element, "primary")) ||
    !inside(element.parent, (each) => each.name === (drawer ? "Drawer" : "DialogContent"))) return [];
  if (!inside(element.parent, (each) => drawer ? each.name === "footer" :
    each.name === "DialogFooter" || has(each, "agency-form-footer"))) return [name];
  pinned++;
  return [];
}));
only(loose, {
  // They open another page, start the next step, or answer a short question.
  "agency/account-workspace.tsx": 1,
  "agency/binding-dialog.tsx": 2,
  "agency/carrier-files.tsx": 2,
  "agency/email-composer.tsx": 1,
  "agency/opportunity-editor.tsx": 2,
  "agency/workspace.tsx": 4,
  "portal/client-pages.tsx": 2,
  "portal/self-service-client.tsx": 2,
  "portal/service-pages.tsx": 2,
}, 'main buttons outside a window\'s bottom bar (<DialogFooter> or className="agency-form-footer", or a drawer\'s <footer>)');
assert.ok(pinned >= 45, "the windows' main buttons were found");

// 4. The app asks its own questions (ui/question.tsx). On an iPhone, Safari stops showing the
// browser's once someone has gone back within the page, and answers no: the button seems dead.
only(
  files.filter((name) => /\.tsx?$/.test(name)).flatMap((name) =>
    [...read(name).matchAll(/\bwindow\.(?:confirm|alert|prompt)\(/g)].map(() => name)),
  {
    // An answer about another person or agency, outside the work itself.
    "agency/hosted-identity.tsx": 2,
    "agency/team.tsx": 1,
  },
  "questions the browser asks (use useUnsaved or useQuestion)",
);
// One that isn't drawn leaves a window that can't be closed.
let asking = 0;
for (const [name] of pages) {
  const asks = read(name).match(/\buse(?:Unsaved|Question)\(/g)?.length;
  if (!asks) continue;
  assert.equal(read(name).match(/\{question\}/g)?.length, asks, `${name} draws the {question} it asks`);
  asking += asks;
}
assert.ok(asking >= 13, "the windows that ask were found");

// The styles: every rule, in or out of a media query, as [file, one selector, its declarations].
const sheets = files.filter((name) => /^agency\/.*\.css$/.test(name)).map((name) => [name, read(name).replace(/\/\*[\s\S]*?\*\//g, "")] as const);
const rules = sheets.flatMap(([name, css]) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors = "", body = ""]) =>
    selectors.split(/,(?![^(]*\))/).map((selector) => [name, selector.trim(), body.trim()] as const),
  ),
);
// 5. A page may say where the shared tabs and search box go, not how they look.
const places = /^(?:--tab-pad|(?:min-|max-)?width|margin(?:-\w+)*|flex(?:-\w+)?|align-self|order|border-bottom: 0$)/;
for (const [name, selector, body] of rules)
  if (!/(?:workspace|themes\/\w+)\.css$/.test(name) || name.endsWith("account-workspace.css"))
    if (/\.(?:portal-tabs|agency-tabs|agency-search)(?![\w-])/.test(selector.replace(/:not\([^)]*\)/g, "")))
      for (const declaration of body.split(";").map((each) => each.trim()).filter(Boolean))
        assert.match(declaration, places, `${name}: ${selector} changes the shared look`);
// Under a page's sections, the status filter is the menu: never tabs on tabs, and never no filter.
const underSections = (what: string) =>
  rules.find(([, selector]) => selector.endsWith(`.agency-tabs ~ .agency-table-toolbar > ${what}`))?.[2] ?? "";
assert.match(underSections(".portal-status-tabs"), /display:\s*none/);
assert.match(underSections("select"), /display:\s*block/);

// 6. A sale that is won, lost or still open: three looks.
const stage = (name: string) => rules.filter(([, selector]) => selector.startsWith(".op-stage") && selector.includes(`"${name}"`)).map(([, , body]) => body);
const looks = ["won", "lost", "quoted"].map((name) => stage(name).join(" "));
assert.ok(looks.every(Boolean), "won, lost and quoted have looks of their own");
assert.equal(new Set(looks).size, 3, "won, lost and quoted don't look alike");

// 7. On an iPhone every kind of date field the app has needs the reset, or it runs past its row.
const [, reset = ""] = readFileSync(new URL("../app/globals.css", features), "utf8").match(
  /@supports \(-webkit-touch-callout: none\) \{\s*input:is\(([^{]*)\) \{ appearance: none; \}\s*::-webkit-date-and-time-value \{ min-height: 1lh;/,
) ?? [];
const dates = new Set(pages.flatMap(([, all]) => all.flatMap(({ name, attributes }) =>
  (name === "input" && attributes.match(/\btype="(date|datetime-local|month|time|week)"/)?.[1]) || [])));
assert.ok(dates.size >= 2, "the date fields were found");
for (const kind of dates) assert.ok(reset.includes(`[type="${kind}"]`), `globals.css: reset [type="${kind}"] for iPhones`);

// 8. What is still different from page to page. Lower a limit when a count drops.
const last = (selector: string, pattern: RegExp) => [...selector.matchAll(pattern)].at(-1)?.[1];
const css = sheets.map(([, text]) => text).join("\n");
const counts: [what: string, reuse: string, limit: number, found: Set<string | undefined>][] = [
  [
    "looks for a chosen tab or button",
    "Use className=\"portal-tabs\" with aria-pressed",
    26,
    new Set(
      rules
        .filter(([, selector]) => /\[aria-(?:pressed|selected|current)(?!="false")/.test(selector))
        .map(([, selector]) => last(selector.replace(/^html\S* /, "").split(/\[aria-(?:pressed|selected|current)/)[0]!, /(\.[\w-]+)/g)),
    ),
  ],
  [
    "row layouts for lists",
    "Use the shared record table (.agency-records)",
    22,
    new Set(
      rules
        .filter(([, , body]) => body.includes("grid-template-columns"))
        .map(([, selector]) => last(selector, /\.([\w-]*(?:rows?|line|items?|columns|list|labels|head))(?![\w-])/g))
        .filter(Boolean),
    ),
  ],
  [
    "colors",
    "Use one of the theme's, such as var(--portal-navy) or var(--color-danger)",
    467,
    new Set([
      ...[...css.matchAll(/#[0-9a-f]{3,8}\b/gi)].map(([color]) => (color.length < 6 ? color.replace(/[0-9a-f]/gi, "$&$&") : color).toLowerCase()),
      ...[...css.matchAll(/\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch)a?\([^()]*\)/gi)].map(([color]) => color.toLowerCase().replace(/\s+/g, "")),
      ...[...css.matchAll(/:[^;{}]*?(?<![\w-])(white|black|red|green|blue|gr[ae]y|silver|navy|orange|yellow|teal)(?![\w-])/gi)].map(([, color]) => color!.toLowerCase()),
    ]),
  ],
];
for (const [what, reuse, limit, found] of counts)
  assert.ok(found.size <= limit, `The agency's styles have ${found.size} ${what}; the limit is ${limit}. ${reuse}.`);
for (const [what, , limit, found] of counts)
  if (found.size < limit) console.log(`Only ${found.size} ${what} now: lower the limit of ${limit}.`);

console.log(`Design rules: ${bars.size} filter bars and ${boxes} search boxes share one look; ${counts.map(([what, , , found]) => `${found.size} ${what}`).join(", ")}.`);
