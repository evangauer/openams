import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Home } from "lucide-react";
import { parseConnectedApps } from "@openams/contracts/connected-apps";
import { withPreviewPages } from "../src/lib/server/preview-pages";
import { BADGE_LIMIT, badgeSlots } from "../src/features/agency/overview-badges";
import { freeWorkspaceRoute } from "../src/features/agency/free-workspace-model";
import type { IdentityMe } from "../src/features/agency/identity-model";

// This test renders the React shell in Node. The browser's CSS imports have no effect here.
registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { AgencySwitcher, FeaturePreview, FreeAgencyWorkspace, isPageLink } = await import("../src/features/agency/workspace");
const { AppPreview, OpenAmsPreview, ToolPreview } = await import("../src/features/agency/feature-preview");
const { FEATURED_TOOLS, OPENAMS_PREVIEW, TOOL_GROUPS, TOOL_PREVIEWS, toolDemoUrl } = await import("../src/features/agency/tool-previews");

const origin = "https://workspace.example";
const listing = parseConnectedApps(JSON.stringify([{
  id: "listing", label: "Sample Listing", url: "https://listing.example/start", openWhilePending: true,
}]), origin, false)[0]!;
const otherApp = { ...listing, id: "sample-app", label: "Sample app" };
const previews = ["home", "accounts", "renewals", "reports"];
// With no route, the first app (in sidebar order) opens.
assert.equal(freeWorkspaceRoute("", [otherApp, listing], previews), "app/sample-app");
assert.equal(freeWorkspaceRoute("", [listing, otherApp], previews), "app/listing");
assert.equal(freeWorkspaceRoute("#accounts/account-fixture", [listing], previews), "app/listing");
assert.equal(freeWorkspaceRoute("#app/unavailable", [listing], previews), "app/listing");
assert.equal(freeWorkspaceRoute("#reports", [listing], previews), "reports");
assert.equal(freeWorkspaceRoute("#team", [listing], previews), "team");
assert.equal(freeWorkspaceRoute("#openams", [listing], ["openams", ...previews]), "openams");
assert.equal(freeWorkspaceRoute("", [otherApp], previews), "app/sample-app");

const membership = {
  tenantId: "fixture-first", role: "admin" as const, active: true, name: "Fixture owner", agencyName: "First Fixture Agency",
};
const me: IdentityMe = {
  uid: "fixture-owner", email: "owner@example.test", setupAvailable: true, signup: "open", membership,
  access: { state: "pending", message: null }, activeTenantId: membership.tenantId, pendingInvitations: [],
  memberships: [
    { ...membership, access: { state: "pending", message: null } },
    { tenantId: "fixture-second", agencyName: "Second Fixture Agency", role: "member", access: { state: "active", message: null } },
  ],
};
const action = async () => {};
const switcher = createElement(AgencySwitcher, { me, switchTenant: action, addAgency: () => {} });
const workspaceProps = { me, membership, apps: [listing], switcher, signOut: action };
const shell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, { ...workspaceProps, activate: action }));
for (const label of ["Available", "Our Other Tools", "Sample Listing", "Team", "Add another agency", "Second Fixture Agency"])
  assert.ok(shell.includes(label), label);
assert.match(shell, /<h2 id="agency-available">Available<\/h2><nav aria-labelledby="agency-available">/);
assert.match(shell, /<\/nav><h2 id="agency-other-tools">Our Other Tools<\/h2><div class="agency-preview-cards" role="group" aria-labelledby="agency-other-tools">/);
assert.doesNotMatch(shell, /Available now|agency-brand-name|openams-wordmark/);
// The OpenAMS card is still available when there are no other registered tools.
const cards = (markup: string) => markup.match(/<div class="agency-preview-cards" role="group" aria-labelledby="agency-other-tools">.*?<\/div>/)?.[0] ?? "";
const card = (markup: string) => [...cards(markup).matchAll(/<button type="button" class="agency-preview-card"[^>]*>(.*?)<\/button>/g)];
assert.deepEqual(card(shell).map(([, inner]) => inner.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|")),
  ["|OpenAMS|Agency Tools|"]);
assert.match(cards(shell), /<button type="button" class="agency-preview-card" data-mark=""><span class="agency-mark agency-preview-card-icon" aria-hidden="true"><svg/);
assert.doesNotMatch(shell, /\(Preview\)|Unlock OpenAMS|Activate OpenAMS|agency-unlock-card/);
for (const view of ["My day", "Accounts", "Audit history"]) assert.doesNotMatch(shell.slice(0, shell.indexOf("<main")), new RegExp(`>${view}<`), view);
assert.match(shell, /<iframe[^>]+src="https:\/\/listing.example\/start"/);
// The switcher: one button naming the agency in use, and a menu (closed) of every agency.
assert.match(shell, /<button type="button" class="agency-switcher-trigger" aria-label="Switch agency: First Fixture Agency" aria-haspopup="menu" aria-expanded="false" aria-controls="[^"]+">/);
assert.match(shell, /<div id="[^"]+" class="agency-switcher-menu" role="menu" aria-label="Agencies" hidden="">/);
assert.match(shell, /role="menuitemradio" aria-checked="true"[^>]*>(?:(?!<\/button>).)*First Fixture Agency/);
assert.match(shell, /role="menuitemradio" aria-checked="false"[^>]*>(?:(?!<\/button>).)*Second Fixture Agency/);
assert.match(shell, /role="separator"[^>]*><\/div><button type="button" role="menuitem"[^>]*>(?:(?!<\/button>).)*Add another agency/);
assert.doesNotMatch(shell, /<select|<label>\s*<span>Agency<\/span>/);
const memberShell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, workspaceProps));
assert.equal(card(memberShell).length, 1);
// A registered app this person can't open is listed, locked, only when it asked for a preview.
const locked = {
  ...otherApp, icon: "sparkles" as const,
  preview: { description: "A sample app description.", demoUrl: "https://tour.example/sample" },
};
assert.equal(freeWorkspaceRoute("#preview/sample-app", [listing], ["preview/sample-app", ...previews]), "preview/sample-app");
assert.equal(freeWorkspaceRoute("#preview/sample-app", [listing], previews), "app/listing");
const lockedShell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, { ...workspaceProps, lockedApps: [locked] }));
// Each locked app gets a card before OpenAMS's: its icon, name and "Explore this app" (or its tagline).
const [appCard, openAmsCard] = card(lockedShell);
assert.match(appCard[0], /^<button type="button" class="agency-preview-card">/);
assert.match(appCard[1], /^<span class="agency-preview-card-icon" aria-hidden="true"><svg[^>]*lucide-sparkles/);
assert.match(appCard[1], /<strong>Sample app<\/strong><small>Explore this app<\/small>/);
assert.doesNotMatch(cards(lockedShell), /agency-preview-card-tag|>Preview</);
assert.match(openAmsCard[1], /agency-preview-card-glyph.*lucide-layers/);
assert.match(openAmsCard[1], /<strong>OpenAMS<\/strong>/);
// An app's accent colors its card, with black or white on its tile, whichever reads better.
const accentShell = (accent: string) => card(renderToStaticMarkup(createElement(FreeAgencyWorkspace, {
  ...workspaceProps, lockedApps: [{ ...locked, preview: { ...locked.preview, tagline: "AI assistant", accent } }],
})))[0];
const darkCard = accentShell("#b4482c");
assert.match(darkCard[0], /style="--preview-card-accent:#b4482c;--preview-card-ink:#ffffff" data-accent=""/);
assert.match(darkCard[1], /<small>AI assistant<\/small>/);
assert.match(accentShell("#f6c56b")[0], /--preview-card-ink:#14171c/);
// A registered logo fills the card's tile in place of the icon, and stands in for the icon on its preview.
const logo = "data:image/jpeg;base64,/9j/4AAQ";
const logoShell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, { ...workspaceProps, lockedApps: [{ ...locked, logo }] }));
assert.match(card(logoShell)[0][1], /^<img class="agency-preview-card-icon agency-preview-card-logo" src="data:image\/jpeg;base64,\/9j\/4AAQ" alt="" aria-hidden="true" width="36" height="36"\/>/);
assert.match(card(logoShell)[0][1], /agency-preview-card-glyph" aria-hidden="true".*lucide-sparkles/);
const logoPreview = renderToStaticMarkup(createElement(AppPreview, { app: { ...locked, logo }, activate: action }));
assert.match(logoPreview, /<p class="agency-preview-eyebrow"><img class="agency-preview-icon agency-preview-logo" src="data:image\/jpeg;base64,\/9j\/4AAQ" alt="" aria-hidden="true" width="28" height="28"\/>App preview<\/p>/);
// Where the app is open, its logo takes the icon's place in the sidebar.
const openShell = renderToStaticMarkup(createElement(FreeAgencyWorkspace, { ...workspaceProps, apps: [{ ...listing, logo }] }));
assert.match(openShell, /<nav aria-labelledby="agency-available"><button[^>]*><img src="data:image\/jpeg;base64,\/9j\/4AAQ" alt="" aria-hidden="true" width="17" height="17" decoding="async" class="agency-app-logo"\/>/);
assert.match(lockedShell, /<nav aria-labelledby="agency-available"><button[^>]*><svg[^>]*lucide-blocks/);
assert.doesNotMatch(lockedShell, /tool\.example|tour\.example/);
// An app preview with only a description: "App preview", the activation button, the demo link.
const appPreview = renderToStaticMarkup(createElement(AppPreview, { app: locked, activate: action }));
assert.match(appPreview, /<p class="agency-preview-eyebrow">.*App preview<\/p>/);
assert.match(appPreview, /A sample app description\./);
assert.match(appPreview, /<a class="agency-button" href="https:\/\/tour\.example\/sample" target="_blank" rel="noopener noreferrer">.*Explore the demo<\/a>/);
assert.match(appPreview, /Activate OpenAMS/);
assert.doesNotMatch(appPreview, /<iframe|agency-preview-highlights/);
assert.doesNotMatch(appPreview, /data-visual/);
// A richer one: its tagline, highlights, a sandboxed frame that is sent nothing, and its own
// button in place of activating OpenAMS.
const richApp = parseConnectedApps(JSON.stringify([{
  id: "sample-app", label: "Sample app", url: "https://tool.example/work", icon: "sparkles",
  preview: {
    description: "A sample app description.", tagline: "Sample tagline", highlights: ["One sample point.", "Another sample point."],
    embedUrl: "https://media.example/walkthrough", action: { label: "Turn on Sample app", url: "https://tool.example/start" },
  },
}]), origin, false)[0]!;
const richPreview = renderToStaticMarkup(createElement(AppPreview, { app: richApp, activate: action }));
assert.match(richPreview, /<section class="agency-preview" aria-labelledby="agency-preview-title" data-visual="embed">/);
assert.match(richPreview, /<p class="agency-preview-eyebrow">.*Sample tagline<\/p><h1 id="agency-preview-title">Sample app<\/h1>/);
assert.doesNotMatch(richPreview, /App preview|Activate OpenAMS/);
assert.match(richPreview, /<ul class="agency-preview-highlights"><li>.*One sample point\.<\/li><li>.*Another sample point\.<\/li><\/ul>/);
const frame = richPreview.match(/<iframe[^>]*>/)?.[0] ?? "";
assert.match(frame, /src="https:\/\/media\.example\/walkthrough"/);
assert.match(frame, /title="Sample app preview"/);
assert.match(frame, /loading="eager"/);
assert.match(frame, /referrerPolicy="no-referrer"/i);
assert.match(frame, /sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"/);
assert.match(richPreview, /class="agency-preview-placeholder" aria-hidden="true"/);
assert.match(richPreview, /<a class="agency-button primary" href="https:\/\/tool\.example\/start" target="_blank" rel="noopener noreferrer">Turn on Sample app/);
// The visual comes right after the title, so a phone shows it first; wide screens set an embed under the copy, a screenshot beside it.
assert.ok(richPreview.indexOf("agency-preview-visual") < richPreview.indexOf("agency-preview-description"));
assert.ok(richPreview.indexOf("</h1>") < richPreview.indexOf("agency-preview-visual"));

// When an app offers a walkthrough and an interest form, only load the walkthrough on entry.
// The interest action and its sharing notice remain visible with the features folded away.
const interestApp = {
  ...richApp, logo,
  preview: {
    description: "A sample app description.", highlights: ["One sample point."],
    embedUrl: "https://media.example/walkthrough", demoUrl: "https://demo.example/example",
    interest: { label: "I'm interested", url: "https://interest.example/connect" },
  },
};
const interestPreview = renderToStaticMarkup(createElement(AppPreview, { app: interestApp, activate: action }));
const [intro, details] = interestPreview.split("<details");
assert.ok(intro && details);
assert.ok(intro.includes(frame));
assert.equal(interestPreview.match(/<iframe/g)?.length, 1);
const notice = intro.match(/aria-describedby="([^"]+)">I&#x27;m interested<\/button>/)?.[1];
assert.ok(notice);
assert.ok(intro.indexOf("</iframe>") < intro.indexOf("I&#x27;m interested"));
assert.ok(intro.indexOf("I&#x27;m interested") < intro.indexOf('id="' + notice + '"'));
assert.match(intro, /Shares your name, email, agency and role with Sample app\./);
assert.doesNotMatch(intro, /One sample point|Explore the demo|A sample app description/);
assert.doesNotMatch(interestPreview, /Activate OpenAMS|Turn on Sample app|interest\.example/);
assert.doesNotMatch(details.split(">")[0]!, /\bopen\b/);
assert.match(details, /<summary>.*agency-preview-logo.*Explore Sample app.*<\/summary>.*A sample app description.*One sample point.*Explore the demo.*<\/details>/);
const noVideo = { ...interestApp, preview: { ...interestApp.preview, embedUrl: undefined } };
const noVideoPreview = renderToStaticMarkup(createElement(AppPreview, { app: noVideo, activate: action }));
assert.match(noVideoPreview, /I&#x27;m interested.*Shares your name, email, agency and role with Sample app\./);
assert.doesNotMatch(noVideoPreview, /<iframe|<details|Activate OpenAMS/);

// Only matching, opt-in app previews receive extra copy. It cannot provide a new action or URL.
const page = {
  heading: "Work together.", emphasis: "Stay organized.",
  places: [{ code: "A", name: "Sample City" }, { code: "B", name: "Example Town" }],
  quotes: [{ quote: "A useful example.", attribution: "Sample agency", place: "B" }, { quote: "Another view.", attribution: "Another team" }],
  questions: [{ question: "How do I start?", answer: "Watch the sample tour." }],
};
const entry = { id: interestApp.id, label: interestApp.label, page };
const registered = [interestApp];
for (const invalid of ["bad json", [entry, entry], [{ ...entry, id: "wrong" }], [{ ...entry, label: "Other" }],
  [{ ...entry, page: { ...page, url: "https://unrelated.example" } }],
  [{ ...entry, page: { ...page, places: [page.places[0], page.places[0]] } }],
  [{ ...entry, page: { ...page, quotes: [{ ...page.quotes[0], place: "C" }] } }],
  [{ ...entry, page: { ...page, questions: [] } }], [{ ...entry, page: { ...page, heading: "x".repeat(57) } }]]) {
  assert.deepEqual(withPreviewPages(registered, typeof invalid === "string" ? invalid : JSON.stringify(invalid)), registered);
}
const configured = JSON.stringify([entry]);
assert.deepEqual(withPreviewPages([noVideo, richApp], configured), [noVideo, richApp]);
// A host can show the walkthrough before it has a form. Keep its button local to
// the disclosure and never infer sharing, activation or an external signup link.
const film = { ...interestApp, preview: { ...interestApp.preview, interest: undefined } };
const [filmPage] = withPreviewPages([film], configured);
assert.deepEqual(filmPage, { ...film, page });
for (const activate of [undefined, action]) {
  const markup = renderToStaticMarkup(createElement(AppPreview, { app: filmPage!, activate }));
  assert.match(markup, /Work together.*Explore features.*<iframe [^>]+allow="autoplay".*Explore Sample app.*How do I start/);
  assert.equal(markup.match(/<iframe/g)?.length, 1);
  assert.doesNotMatch(markup, /Activate OpenAMS|interested|Shares your name|interest\.example|Explore the tools/);
}
const [enhanced] = withPreviewPages(registered, configured);
assert.deepEqual(enhanced, { ...interestApp, page });
const landing = renderToStaticMarkup(createElement(AppPreview, { app: enhanced!, activate: action }));
assert.match(landing, /Work together\..*Stay organized\..*Used by agencies.* in Sample City, Example Town/);
assert.equal(landing.match(/<iframe/g)?.length, 1);
assert.equal(landing.match(/I&#x27;m interested/g)?.length, 1);
const notices = [...landing.matchAll(/aria-describedby="([^"]+)">I&#x27;m interested/g)].map(match => match[1]);
assert.equal(notices.length, 1);
for (const id of notices) assert.ok(landing.includes('id="' + id + '" class="agency-preview-note agency-interest-note"'));
assert.ok(landing.indexOf("I&#x27;m interested") < landing.indexOf("<iframe"));
assert.ok(landing.indexOf("agency-interest-note") < landing.indexOf("<iframe"));
assert.match(landing, /<iframe [^>]+allow="autoplay"/);
assert.doesNotMatch(interestPreview, /allow="autoplay"/);
assert.doesNotMatch(landing, /Pause locations|Resume locations/);
assert.match(landing, /data-tone="0" title="Sample City".*data-tone="1" title="Example Town"/);
assert.match(landing, /<figcaption>.*data-tone="1" title="Example Town".*<strong>Example Town<\/strong>Sample agency/);
assert.match(landing, /<figcaption><span>Another team<\/span><\/figcaption>/);
assert.match(landing, /Explore Sample app.*<blockquote>“A useful example\.”<\/blockquote>.*Sample agency.*Questions about Sample app.*How do I start\?.*Watch the sample tour\./);
assert.doesNotMatch(landing, /Activate OpenAMS|interest\.example/);

// The location row moves one badge at a time without repeating a visible place.
assert.equal(BADGE_LIMIT, 5);
for (let count = 1; count <= 12; count++) {
  const all = Array.from({ length: count }, (_, index) => ({ index }));
  assert.deepEqual(badgeSlots(count, null), all);
  assert.deepEqual(badgeSlots(count, 0), all.slice(0, BADGE_LIMIT));
  const seen = new Set<number>();
  for (let turn = 1; turn <= count * BADGE_LIMIT; turn++) {
    const before = badgeSlots(count, turn - 1);
    const after = badgeSlots(count, turn);
    assert.equal(after.length, Math.min(count, BADGE_LIMIT));
    assert.equal(new Set(after.map(slot => slot.index)).size, after.length);
    const changed = after.filter(({ index }, i) => index !== before[i]!.index);
    assert.equal(changed.length, count > BADGE_LIMIT ? 1 : 0);
    after.forEach(({ index, previous }, i) => {
      seen.add(index);
      assert.equal(previous, index === before[i]!.index ? undefined : before[i]!.index);
    });
  }
  assert.equal(seen.size, count);
}

// OpenAMS's own tools: a screenshot, a few points, activation, and "Try it live" in the demo.
assert.deepEqual(Object.keys(TOOL_PREVIEWS).sort(), ["accounts", "audit", "certificates", "claims", "documents", "financials",
  "forms", "home", "inbox", "policies", "policychanges", "renewals", "reports", "services", "tasks"]);
for (const [view, { description, highlights }] of Object.entries(TOOL_PREVIEWS)) {
  assert.ok(description.length <= 240, view);
  assert.ok(highlights.length >= 2 && highlights.length <= 3, view);
  for (const highlight of highlights) assert.ok(highlight.length <= 80, `${view}: ${highlight}`);
  assert.ok(existsSync(new URL(`../public/previews/${view}.webp`, import.meta.url)), `${view} screenshot`);
}
assert.equal(toolDemoUrl("https://demo.example/", "accounts"), "https://demo.example/#accounts");
assert.equal(toolDemoUrl("https://demo.example/tour", "home"), "https://demo.example/tour#home");
// The public demo opens a visitor's first sandbox on the page such a link names.
for (const hash of ["#accounts", "#policychanges", "#home"]) assert.ok(isPageLink(hash), hash);
for (const hash of ["", "#", "#preview/x", "#app/sample", "#Accounts", "#accounts?x"]) assert.ok(!isPageLink(hash), hash);
const tool = { view: "home" as const, label: "My day", icon: Home };
const adminPreview = renderToStaticMarkup(createElement(ToolPreview, { ...tool, activate: action, demoUrl: "https://demo.example/" }));
const memberPreview = renderToStaticMarkup(createElement(ToolPreview, tool));
assert.match(adminPreview, /Feature preview/);
assert.match(adminPreview, /Activate OpenAMS/);
assert.match(adminPreview, /<a class="agency-button" href="https:\/\/demo\.example\/#home" target="_blank" rel="noopener noreferrer">.*Try it live<\/a>/);
assert.match(adminPreview, /<figure class="agency-preview-frame agency-preview-browser">/);
assert.match(adminPreview, /<img src="\/previews\/home\.webp" alt="My day in OpenAMS, showing a fictional demo agency&#x27;s records\." width="1280" height="800" loading="lazy" decoding="async"\/>/);
for (const highlight of TOOL_PREVIEWS.home.highlights) assert.ok(adminPreview.includes(highlight), highlight);
assert.doesNotMatch(memberPreview, /Try it live|Activate OpenAMS/);
assert.match(memberPreview, /Ask your agency&#x27;s administrator to activate OpenAMS\./);
// The OpenAMS overview its card opens: what it is, a screenshot, activation, the demo, and every
// tool: a few leading, the rest by family, each colored by its family.
const tools = [
  { view: "audit" as const, label: "Audit history", icon: Home }, { view: "home" as const, label: "My day", icon: Home },
  { view: "tasks" as const, label: "Tasks", icon: Home }, { view: "accounts" as const, label: "Accounts", icon: Home },
];
const overview = renderToStaticMarkup(createElement(OpenAmsPreview, { tools, openTool: () => {}, activate: action, demoUrl: "https://demo.example/" }));
assert.match(overview, /src="\/brand\/openams-mark.svg"/);
assert.match(overview, /<p class="agency-preview-eyebrow">.*Agency Tools<\/p><h1 id="agency-preview-title">OpenAMS<\/h1>/);
assert.ok(overview.includes(OPENAMS_PREVIEW.description.replace(/'/g, "&#x27;")));
for (const highlight of OPENAMS_PREVIEW.highlights) assert.ok(overview.includes(highlight), highlight);
assert.match(overview, /<span class="agency-preview-browser-title">OpenAMS · My day<\/span><\/div><img src="\/previews\/home\.webp"/);
assert.match(overview, /Activate OpenAMS/);
assert.match(overview, /<a class="agency-button" href="https:\/\/demo\.example\/" target="_blank" rel="noopener noreferrer">.*Try the live demo<\/a>/);
// Under the screenshot: a button per leading tool, the one shown pressed, and a line about it.
assert.match(overview, /<\/figure><div class="agency-preview-peek"><div class="agency-preview-pills" role="group" aria-label="Show a tool"><button type="button" data-group="daily" aria-pressed="true">My day<\/button><button type="button" data-group="clients" aria-pressed="false">Accounts<\/button><\/div>/);
assert.match(overview, /<p class="agency-preview-peek-line" data-group="daily"><span><strong>My day<\/strong> See what&#x27;s due today.*?<\/span><button type="button">See more/);
const withTour = renderToStaticMarkup(createElement(OpenAmsPreview, {
  tools, openTool: () => {}, tourUrl: "https://video.example/tour",
}));
assert.match(withTour, /<iframe src="https:\/\/video.example\/tour" title="OpenAMS overview"/);
assert.match(withTour, /<iframe [^>]+allow="autoplay"/);
assert.match(withTour, /referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin"/i);
// The tour is always visible. Expanding the details is optional and never replaces the player.
const checkTour = (html: string) => {
  assert.equal(html.match(/<iframe /g)?.length, 1);
  assert.match(html, /<h1 id="agency-preview-title">.*Your agency\..*One workspace\..*<\/h1>/);
  assert.match(html, /Explore the tools.*<iframe.*Explore OpenAMS.*Questions about OpenAMS/);
  assert.equal(html.match(/<details>/g)?.length, 2);
  assert.doesNotMatch(html, /agency-preview-pills|agency-preview-highlights|<figure|\/previews\/|aria-pressed=|interest-note/);
  assert.ok(html.indexOf("</iframe>") < html.indexOf("<details"));
  assert.match(html, /<details class="agency-overview-details"><summary>.*Explore OpenAMS.*<\/summary>/);
  const details = html.match(/<details[^>]*>(.*?)<\/details>/)?.[1] ?? "";
  assert.match(details, /<ul class="agency-preview-more" aria-label="Agency tools">/);
  for (const { label } of tools) assert.equal(details.split(`<strong>${label}</strong>`).length, 2);
  assert.match(details, /href="https:\/\/video\.example\/tour" target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(html.replace(details, ""), /Activate OpenAMS|<a |agency-feature-preview-actions|agency-preview-tools/);
  return details;
};
assert.match(checkTour(withTour), /Ask your agency&#x27;s administrator/);
assert.doesNotMatch(withTour, /Activate OpenAMS|Try the live demo/);
const adminTour = checkTour(renderToStaticMarkup(createElement(OpenAmsPreview, {
  tools, openTool: () => {}, tourUrl: "https://video.example/tour", activate: action, demoUrl: "https://demo.example/",
})));
assert.match(adminTour, /Activate OpenAMS/);
assert.match(adminTour, /href="https:\/\/demo\.example\/" target="_blank" rel="noopener noreferrer">.*Try the live demo/);
assert.doesNotMatch(overview, /<iframe/);
const tiles = (list: string) => [...(overview.match(new RegExp(`<ul class="${list}">(.*?)</ul>`))?.[1] ?? "")
  .matchAll(/<li><button type="button" data-group="(\w+)"( data-shown="")?>.*?<strong>(.*?)<\/strong><small>(.*?)<\/small>.*?<\/button><\/li>/g)]
  .map(([, group, shown, label, description]) => ({ group, shown: Boolean(shown), label, description }));
assert.deepEqual(tiles("agency-preview-featured").map(({ label, group, shown }) => [label, group, shown]),
  [["My day", "daily", true], ["Accounts", "clients", false]], "the leading tools, in their own order");
assert.deepEqual(tiles("agency-preview-more").map(({ label, group, shown }) => [label, group, shown]),
  [["Tasks", "daily", false], ["Audit history", "books", false]], "the rest, by family");
assert.match(tiles("agency-preview-featured")[1].description, /^Keep each client/);
assert.match(overview, /<h3>More tools<\/h3><ul class="agency-preview-more">/);
assert.match(overview, /<ul class="agency-preview-legend" aria-label="Tool families"><li data-group="daily"><span aria-hidden="true"><\/span>Daily work<\/li><li data-group="clients">.*?Clients<\/li><li data-group="books">.*?Money and records<\/li><\/ul>/);
assert.ok(overview.indexOf("agency-feature-preview-actions") < overview.indexOf("agency-preview-tools"), "tools after the actions");
assert.deepEqual([...FEATURED_TOOLS], ["home", "accounts", "renewals", "forms"]);
for (const [view, { group }] of Object.entries(TOOL_PREVIEWS)) assert.ok(group in TOOL_GROUPS, `${view} has a family`);
// A tool's own preview carries its family's color.
assert.match(adminPreview, /<p class="agency-preview-eyebrow" data-group="daily">/);
const memberOverview = renderToStaticMarkup(createElement(OpenAmsPreview, { tools, openTool: () => {} }));
assert.doesNotMatch(memberOverview, /Activate OpenAMS|Try the live demo/);
assert.match(memberOverview, /Ask your agency&#x27;s administrator to activate OpenAMS\./);
assert.ok(OPENAMS_PREVIEW.description.length <= 240 && OPENAMS_PREVIEW.highlights.every((line) => line.length <= 80));
// A tool's preview leads back to the overview, above its title.
const backPreview = renderToStaticMarkup(createElement(ToolPreview, { ...tool, back: () => {} }));
assert.match(backPreview, /^<section[^>]*><button type="button" class="agency-preview-back"><svg[^>]*lucide-arrow-left.*?<\/svg> All of OpenAMS<\/button><div class="agency-preview-layout">/);
assert.doesNotMatch(adminPreview, /agency-preview-back/);
// The plain shape still renders for anything else that shows a locked page.
assert.match(renderToStaticMarkup(createElement(FeaturePreview, { label: "Sample", description: "Sample.", icon: Home })), /Feature preview/);
for (const markup of [shell, memberShell, lockedShell, adminPreview, memberPreview, appPreview, richPreview, overview, memberOverview])
  assert.doesNotMatch(markup.replace(/<[^>]*>/g, " "), /\b(?:trial|14-day|free|plan|upgrade)\b/i);

console.log("Workspace routing, previews, agency switching, and activation copy verified.");
