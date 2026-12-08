import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseConnectedApps } from "@openams/contracts/connected-apps";
import { receiveConnectedAppMessage } from "../src/features/agency/connected-app-page";
import type { IdentityMe } from "../src/features/agency/identity-model";
import {
  bindListingEntryTenant, captureListingEntry, clearListingHandoff, listingEntryFor,
  listingEntryFromUrl, listingEntryOtherEmail, markListingLanded, markSignInCompleted, recoverListingEntry,
  rememberListingSignInEmail, sendListingContext, takesListingEntry, waitingListingApp,
} from "../src/features/agency/listing-entry";
import { parseSetupSuggestion, type SetupSuggestion } from "../src/features/agency/setup-suggestion";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const {
  createAgency, enterListing, followListingHint, hintedListingTenant, JoinOrSetUp, ListingConnectionChoice, ListingOtherEmail,
  needsListingChoice, SignInForm, suggestedDisplayName, yourNameValue,
} = await import("../src/features/agency/hosted-identity");

const origin = "https://workspace.example";
const email = "owner@example.test";
const agencyName = "Second Fixture Agency";
const handoff = "opaque-fixture";
const fragment = `${origin}/?entry=listing#handoff=${handoff}&email=owner%40example.test&agency=Second+Fixture+Agency`;
const listing = parseConnectedApps(JSON.stringify([{
  id: "listing", label: "Sample Listing", icon: "store", url: "https://listing.example/start", availableWithoutPlan: true,
}]), origin, false)[0]!;
const first = { tenantId: "fixture-first", agencyName: "First Fixture Agency", role: "admin" as const, name: "Fixture owner", active: true };
const second = { ...first, tenantId: "fixture-second", agencyName };
const me: IdentityMe = {
  uid: "fixture-owner", email, setupAvailable: true, signup: "open",
  membership: first, memberships: [{ ...first, access: { state: "active", message: null } }],
  access: { state: "active", message: null }, pendingInvitations: [], freeAppIds: [listing.id],
};

function capture(href = fragment) {
  const store = new Map<string, string>();
  const location = { href };
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location,
    history: { replaceState: (_state: unknown, _title: string, url: string) => { location.href = new URL(url, location.href).href; } },
    dispatchEvent: () => true,
  } });
  Object.defineProperty(globalThis, "HashChangeEvent", { configurable: true, value: Event });
  captureListingEntry(true);
  return { location, store };
}

test("listing entry captures the agency and email from fragment or legacy query links", () => {
  const query = `${origin}/?agency=Second+Fixture+Agency&email=owner%40example.test&entry=listing&handoff=${handoff}`;
  const entry = { savedAt: 1, email, handoff, agencyName };
  assert.deepEqual(listingEntryFromUrl(query, 1), {
    entry, href: `${origin}/?agency=Second+Fixture+Agency&email=owner%40example.test`,
  });
  assert.deepEqual(listingEntryFromUrl(fragment, 1), {
    entry, href: `${origin}/#email=owner%40example.test&agency=Second+Fixture+Agency`,
  });
  const { location } = capture();
  assert.equal(listingEntryFromUrl(location.href, 1), null);
  assert.equal(listingEntryFor("different@example.test"), null);
  location.href = `${origin}/?entry=listing`;
  captureListingEntry(true);
  assert.equal(listingEntryFor(email)?.handoff, handoff);
});

test("a signed-in user chooses the target, and only the new agency receives and acknowledges its handoff", async ({ mock }) => {
  const { location } = capture();
  const entry = listingEntryFor(email);
  assert.ok(needsListingChoice(me, entry));
  const choice = renderToStaticMarkup(createElement(ListingConnectionChoice, {
    me, agencyName: entry?.agencyName, onCreate: () => {}, onLink: async () => {}, onDismiss: () => {},
  }));
  assert.match(choice, /<h1>Connect Second Fixture Agency<\/h1>/);
  assert.match(choice, /Or create &quot;Second Fixture Agency&quot;/);
  assert.match(choice, /Your agencies/);
  assert.match(choice, /First Fixture Agency/);
  assert.match(choice, /Cancel/);
  assert.doesNotMatch(choice, /<iframe/);
  enterListing(me, [listing]);
  assert.notEqual(new URL(location.href).hash, "#app/listing");

  const messages: unknown[][] = [];
  const frame = { postMessage: (...args: unknown[]) => { messages.push(args); } } as unknown as Window;
  const context = { openams: 1, type: "context", theme: "light" };
  const setup = { name: agencyName, timeZone: "UTC" };
  const launch = { token: "signed-fixture", expiresAt: "2026-01-01T00:00:00Z" };
  const response = { openams: 1, type: "token.response", requestId: "fixture-request", ...launch };
  const request = mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/identity/agencies") {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(String(init.body)), setup);
      return Response.json({ membership: second });
    }
    assert.equal(url, "/api/apps/listing/token");
    return Response.json(launch);
  });
  const receive = (
    type: string, tenantId: string, origin = listing.origin, source: Window | null = frame, app = listing,
  ) => receiveConnectedAppMessage(
    { origin, source, data: { openams: 1, type, requestId: "fixture-request" } } as MessageEvent,
    {
      source: frame, app, tenantId, handoffEmail: email, signal: new AbortController().signal,
      actions: { onOpenAccount: () => {}, onToast: () => {} },
    },
  );

  sendListingContext(frame, listing, "light", email, first.tenantId);
  await receive("token.request", first.tenantId);
  assert.deepEqual(messages, [[context, listing.origin], [response, listing.origin]]);
  assert.equal(listingEntryFor(email)?.targetTenantId, undefined);

  // A previous landing in the current workspace cannot count for the new target.
  markListingLanded(email, first.tenantId);
  await createAgency(email, setup);
  assert.equal(listingEntryFor(email)?.targetTenantId, second.tenantId);
  assert.equal(needsListingChoice(me, listingEntryFor(email)), false);
  enterListing(me, [listing]);
  assert.notEqual(new URL(location.href).hash, "#app/listing");
  enterListing({ ...me, membership: second }, [listing]);
  assert.equal(new URL(location.href).hash, "#app/listing");
  assert.equal(listingEntryFor(email)?.landedTenantId, second.tenantId);

  await receive("token.request", first.tenantId);
  assert.deepEqual(messages.at(-1), [response, listing.origin]);
  await receive("token.request", second.tenantId); // The first exchange can start before iframe load.
  assert.equal(new Headers(request.mock.calls.at(-1)?.arguments[1]?.headers).get("X-OpenAMS-Workspace"), second.tenantId);
  assert.deepEqual(messages.at(-1), [{ ...response, handoff }, listing.origin]);
  sendListingContext(frame, listing, "light", email, second.tenantId);
  assert.deepEqual(messages.at(-1), [{ ...context, handoff }, listing.origin]);
  for (const [app, address, tenantId] of [
    [{ ...listing, id: "sample-app" }, email, second.tenantId],
    [listing, "different@example.test", second.tenantId],
    [listing, email, first.tenantId],
    [listing, email, undefined],
  ] as const) {
    sendListingContext(frame, app, "light", address, tenantId);
    assert.deepEqual(messages.at(-1), [context, listing.origin]);
  }

  await receive("handoff.done", first.tenantId);
  await receive("handoff.done", second.tenantId, "https://wrong.example");
  await receive("handoff.done", second.tenantId, listing.origin, null);
  await receive("handoff.done", second.tenantId, listing.origin, frame, { ...listing, id: "sample-app" });
  assert.equal(listingEntryFor(email)?.handoff, handoff);
  await receive("handoff.done", second.tenantId);
  assert.equal(listingEntryFor(email)?.handoff, undefined);
  assert.equal(listingEntryFor(email)?.landedTenantId, second.tenantId);
  await receive("token.request", second.tenantId);
  assert.deepEqual(messages.at(-1), [response, listing.origin]);
});

test("the first agency can bind the handoff directly through setup", async ({ mock }) => {
  const { location } = capture();
  assert.equal(needsListingChoice({ ...me, membership: null, memberships: [] }, listingEntryFor(email)), false);
  mock.method(globalThis, "fetch", async () => Response.json({ membership: second }));
  await createAgency(email, { name: agencyName, timeZone: "UTC" });
  assert.equal(listingEntryFor(email)?.targetTenantId, second.tenantId);
  enterListing({ ...me, membership: second }, [listing]);
  assert.equal(new URL(location.href).hash, "#app/listing");
});

test("connected app context reads workspace colors afresh and omits invalid values", (t) => {
  capture();
  bindListingEntryTenant(email, second.tenantId);
  const root = {};
  const tokens = new Map([
    ["--color-ink", "  #16181d "], ["--color-ink-muted", "#3f434c"], ["--color-bg", "#f3f1ec"],
    ["--color-surface", "#ffffff"], ["--color-border", "#e6e3dc"], ["--color-accent", "#f7cc2e"],
    ["--s-on-accent", "#16181d"], ["--color-ink-inverse", "#ffffff"],
    ["--color-accent-soft", "#fdf4d2"], ["--portal-teal-ink", "#2e5a88"], ["--color-accent-ink", "#6b5000"],
    ["--color-success", "#186e42"], ["--color-danger", "#b42318"],
  ]);
  const browser = {
    document: { documentElement: root },
    getComputedStyle: (element: unknown) => {
      assert.equal(element, root);
      return { getPropertyValue: (name: string) => tokens.get(name) ?? "" };
    },
    CSS: { supports: (property: string, value: string) => property === "color" && /^#[0-9a-f]{6}$/i.test(value) },
  };
  for (const [name, value] of Object.entries(browser)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const messages: unknown[][] = [];
  const frame = { postMessage: (...args: unknown[]) => { messages.push(args); } };
  sendListingContext(frame, listing, "light", email, second.tenantId);
  const colors = {
    ink: "#16181d", muted: "#3f434c", canvas: "#f3f1ec", surface: "#ffffff", line: "#e6e3dc",
    accent: "#f7cc2e", onAccent: "#16181d", accentSoft: "#fdf4d2", link: "#2e5a88",
    positive: "#186e42",
  };
  assert.deepEqual(messages.at(-1), [{
    openams: 1, type: "context", theme: "light", appearance: { colors: { ...colors, danger: "#b42318" } }, handoff,
  }, listing.origin]);

  tokens.delete("--s-on-accent");
  tokens.delete("--portal-teal-ink");
  tokens.set("--color-ink", "#f6f5f1");
  tokens.set("--color-danger", "invalid");
  const app = { ...listing, id: "sample-app" };
  sendListingContext(frame, app, "dark", email, second.tenantId);
  assert.deepEqual(messages.at(-1), [{
    openams: 1, type: "context", theme: "dark",
    appearance: { colors: { ...colors, ink: "#f6f5f1", onAccent: "#ffffff", link: "#6b5000" } },
  }, app.origin]);
});

test("an existing agency choice binds once, and dismissal drops the pending entry", () => {
  const { location } = capture();
  bindListingEntryTenant(email, first.tenantId);
  bindListingEntryTenant(email, second.tenantId);
  assert.equal(listingEntryFor(email)?.targetTenantId, first.tenantId);
  enterListing(me, [listing]);
  assert.equal(new URL(location.href).hash, "#app/listing");
  clearListingHandoff("different@example.test");
  assert.equal(listingEntryFor(email)?.handoff, handoff);
  clearListingHandoff(email);
  assert.equal(listingEntryFor(email), null);
});

test("a listing handoff expires after an hour", ({ mock }) => {
  let now = 10_000;
  mock.method(Date, "now", () => now);
  const { store } = capture();
  bindListingEntryTenant(email, second.tenantId);
  now += 60 * 60_000;
  assert.equal(listingEntryFor(email), null);
  assert.equal(store.size, 0);
});

const hinted = `${origin}/?entry=listing&billing=canceled#handoff=${handoff}&email=owner%40example.test&tenant=${second.tenantId}&agency=Second+Fixture+Agency`;
const both: IdentityMe = {
  ...me,
  memberships: [
    { ...first, access: { state: "active", message: null } },
    { ...second, access: { state: "active", message: null } },
  ],
};

test("a tenant hint is captured and stripped; a malformed one is ignored", () => {
  assert.deepEqual(listingEntryFromUrl(hinted, 1), {
    entry: { savedAt: 1, email, handoff, agencyName, tenantHint: second.tenantId },
    href: `${origin}/?billing=canceled#email=owner%40example.test&agency=Second+Fixture+Agency`,
  });
  const query = `${origin}/?entry=listing&handoff=${handoff}&tenant=${second.tenantId}`;
  assert.deepEqual(listingEntryFromUrl(query, 1), {
    entry: { savedAt: 1, handoff, tenantHint: second.tenantId }, href: `${origin}/`,
  });
  for (const tenant of ["bad%20tenant", "a/b", "", "x".repeat(129)]) {
    const result = listingEntryFromUrl(`${origin}/?entry=listing#handoff=${handoff}&tenant=${tenant}`, 1);
    assert.deepEqual(result, { entry: { savedAt: 1, handoff }, href: `${origin}/` });
  }
  const { location } = capture(hinted);
  assert.equal(new URL(location.href).hash, "#email=owner%40example.test&agency=Second+Fixture+Agency");
  assert.equal(listingEntryFor(email)?.tenantHint, second.tenantId);

  capture(`${origin}/?entry=listing#handoff=${handoff}&tenant=bad.tenant`);
  const entry = listingEntryFor(email);
  assert.equal(entry?.tenantHint, undefined);
  assert.equal(hintedListingTenant(both, entry), undefined);
  assert.ok(needsListingChoice(both, entry));
});

test("a hint naming one of the user's agencies binds and opens it without a prompt", async ({ mock }) => {
  const { location } = capture(hinted);
  assert.equal(hintedListingTenant(both, listingEntryFor(email)), second.tenantId);
  const switched: IdentityMe = { ...both, membership: second };
  const request = mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/auth/active-tenant") {
      assert.deepEqual(JSON.parse(String(init.body)), { tenantId: second.tenantId });
      return Response.json({});
    }
    assert.equal(url, "/api/identity/me");
    return Response.json(switched);
  });
  const result = await followListingHint(both, new AbortController().signal);
  assert.equal(request.mock.callCount(), 2);
  assert.equal(result.membership?.tenantId, second.tenantId);
  const entry = listingEntryFor(email);
  assert.equal(entry?.targetTenantId, second.tenantId);
  assert.equal(needsListingChoice(result, entry), false); // HostedAgency renders the choice only when this holds.
  // Switching agency leaves no access-page return behind, whatever its value.
  assert.equal(new URL(location.href).searchParams.has("billing"), false);
  enterListing(result, [listing]);
  assert.equal(new URL(location.href).hash, "#app/listing");
  assert.equal(listingEntryFor(email)?.landedTenantId, second.tenantId);
  assert.equal(await followListingHint(result, new AbortController().signal), result);
  assert.equal(request.mock.callCount(), 2);
});

test("a hint naming the active agency binds without switching, even for a non-admin", async ({ mock }) => {
  const { location } = capture(hinted);
  const member = { ...second, role: "member" as const };
  const current: IdentityMe = { ...me, membership: member, memberships: [{ ...member, access: { state: "active", message: null } }] };
  const request = mock.method(globalThis, "fetch", async () => Response.json({}));
  assert.equal(await followListingHint(current, new AbortController().signal), current);
  assert.equal(request.mock.callCount(), 0);
  assert.equal(listingEntryFor(email)?.targetTenantId, second.tenantId);
  enterListing(current, [{ ...listing, roles: [...listing.roles, "member"] }]);
  assert.equal(new URL(location.href).hash, "#app/listing");
});

const plainHint = hinted.replace(`handoff=${handoff}&`, "");

test("a plain listing link switches to a hinted agency where the person is active", async ({ mock }) => {
  const { location } = capture(plainHint);
  assert.equal(needsListingChoice(both, listingEntryFor(email)), false);
  const switched: IdentityMe = { ...both, membership: second };
  const request = mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/auth/active-tenant") {
      assert.deepEqual(JSON.parse(String(init.body)), { tenantId: second.tenantId });
      return Response.json({});
    }
    assert.equal(url, "/api/identity/me");
    return Response.json(switched);
  });
  const result = await followListingHint(both, new AbortController().signal);
  assert.equal(result.membership?.tenantId, second.tenantId);
  assert.equal(listingEntryFor(email)?.targetTenantId, undefined);
  enterListing(result, [listing]);
  assert.equal(new URL(location.href).hash, "#app/listing");
  assert.equal(listingEntryFor(email)?.landedTenantId, second.tenantId);
  assert.equal(await followListingHint(both, new AbortController().signal), both);
  assert.equal(request.mock.callCount(), 2);
});

test("a plain listing link ignores a tenant hint outside the person's active agencies", async ({ mock }) => {
  const { location } = capture(plainHint);
  assert.equal(hintedListingTenant(me, listingEntryFor(email)), undefined);
  const request = mock.method(globalThis, "fetch", async () => Response.json({}));
  const result = await followListingHint(me, new AbortController().signal);
  assert.equal(result, me);
  assert.equal(request.mock.callCount(), 0);
  enterListing(result, [listing]);
  assert.equal(new URL(location.href).hash, "#app/listing");
  assert.equal(listingEntryFor(email)?.landedTenantId, first.tenantId);
  assert.equal(listingEntryFor(email)?.targetTenantId, undefined);
});

test("a plain listing link waits if the switch to the hinted agency fails", async ({ mock }) => {
  const { location } = capture(plainHint);
  mock.method(globalThis, "fetch", async () => Response.json({ error: "unavailable" }, { status: 503 }));
  const result = await followListingHint(both, new AbortController().signal);
  assert.equal(result, both);
  enterListing(result, [listing]);
  assert.notEqual(new URL(location.href).hash, "#app/listing");
  assert.equal(listingEntryFor(email)?.landedTenantId, undefined);
});

test("a hint for an agency the user isn't in still asks, existing agencies first", async ({ mock }) => {
  capture(hinted.replace(second.tenantId, "fixture-elsewhere"));
  const viewer = { ...second, role: "viewer" as const };
  const mixed: IdentityMe = { ...me, memberships: [
    { ...first, access: { state: "active", message: null } },
    { ...viewer, access: { state: "active", message: null } },
  ] };
  const entry = listingEntryFor(email);
  assert.equal(entry?.tenantHint, "fixture-elsewhere");
  assert.equal(hintedListingTenant(mixed, entry), undefined);
  const request = mock.method(globalThis, "fetch", async () => Response.json({}));
  assert.equal(await followListingHint(mixed, new AbortController().signal), mixed);
  assert.equal(request.mock.callCount(), 0);
  assert.ok(needsListingChoice(mixed, listingEntryFor(email)));

  const render = (tenantHint?: string) => renderToStaticMarkup(createElement(ListingConnectionChoice, {
    me: mixed, agencyName, tenantHint, onCreate: () => {}, onLink: async () => {}, onDismiss: () => {},
  }));
  const choice = render(entry?.tenantHint);
  const firstAt = choice.indexOf("First Fixture Agency");
  const createAt = choice.indexOf("Or create &quot;Second Fixture Agency&quot;");
  assert.ok(firstAt > 0 && createAt > firstAt, "existing agencies come before Create");
  assert.doesNotMatch(choice, /class="agency-button primary"/);
  assert.match(choice, /<button class="agency-button">Or create/);
  // A non-admin agency stays listed, but can't be linked.
  assert.match(choice, /<button class="agency-button" disabled="" aria-describedby="listing-agency-fixture-second">Second Fixture Agency<\/button>/);
  assert.match(choice, /Only an administrator of this agency can link it\./);
  assert.match(choice, /<button class="agency-button">First Fixture Agency<\/button>/);
  assert.match(choice, /Cancel/);

  // An agency already linked to the listing can be opened by any member.
  const linked = render(second.tenantId);
  assert.match(linked, /<button class="agency-button" aria-describedby="listing-agency-fixture-second">Second Fixture Agency<\/button>/);
  assert.match(linked, /Already linked to this listing\./);
  assert.doesNotMatch(linked, /Only an administrator/);
});

test("a failed switch to the hinted agency leaves the choice", async ({ mock }) => {
  capture(hinted);
  mock.method(globalThis, "fetch", async () => Response.json({ error: "unavailable" }, { status: 503 }));
  assert.equal(await followListingHint(both, new AbortController().signal), both);
  assert.equal(listingEntryFor(email)?.targetTenantId, undefined);
  assert.ok(needsListingChoice(both, listingEntryFor(email)));
});

test("a deployment without the listing app ignores listing links and keeps nothing", () => {
  assert.equal(takesListingEntry([listing]), true);
  assert.equal(takesListingEntry([]), false);
  assert.equal(takesListingEntry([{ ...listing, id: "sample-app" }]), false);
  assert.equal(takesListingEntry([{ ...listing, availableWithoutPlan: false }]), false);
  const { location, store } = capture();
  assert.ok(listingEntryFor(email)?.handoff);
  // A later visit to the same link without the app: its parameters go, and so does what was kept.
  location.href = fragment;
  captureListingEntry(false);
  assert.equal(new URL(location.href).searchParams.has("entry"), false);
  assert.doesNotMatch(location.href, /handoff/);
  assert.equal(store.size, 0);
  assert.equal(listingEntryFor(email), null);
  assert.equal(needsListingChoice(me, listingEntryFor(email)), false);
});

test("the sign-in card shows the waiting registered app's label and icon", () => {
  capture(plainHint);
  const renderSignIn = (apps: typeof listing[]) => renderToStaticMarkup(createElement(SignInForm, {
    suggestion: listingEntryFor(email), listingApp: waitingListingApp(apps),
  }));
  const card = renderSignIn([listing]);
  assert.match(card, /<h1>Sign in to continue to Sample Listing<\/h1>/);
  assert.match(card, /lucide-store/);
  assert.match(card, /value="owner@example.test"/);
  for (const apps of [[], [{ ...listing, availableWithoutPlan: false }], [{ ...listing, id: "sample-app" }]]) {
    const ordinary = renderSignIn(apps);
    assert.match(ordinary, /<h1>Sign in to your agency<\/h1>/);
    assert.doesNotMatch(ordinary, /Sample Listing|lucide-store/);
  }
  markListingLanded(email, first.tenantId);
  assert.match(renderSignIn([listing]), /<h1>Sign in to your agency<\/h1>/);
});

test("a link sent to another email says so instead of being dropped silently", () => {
  capture();
  assert.equal(listingEntryOtherEmail(email), undefined);
  assert.equal(listingEntryOtherEmail("different@example.test"), email);
  assert.equal(listingEntryFor("different@example.test"), null);
  const notice = renderToStaticMarkup(createElement(ListingOtherEmail, {
    linkEmail: email, email: "different@example.test", onSignOut: async () => {}, onStay: () => {},
  }));
  assert.match(notice, /<h1>This link is for another email<\/h1>/);
  assert.match(notice, /It was sent to owner@example\.test\. You(&#x27;|')re signed in as different@example\.test\./);
  assert.match(notice, /Sign out and continue as (<!-- -->)?owner@example\.test/);
  // A link without a handoff (a plain visit) needs no notice.
  capture(`${origin}/?entry=listing#email=owner%40example.test`);
  assert.equal(listingEntryOtherEmail("different@example.test"), undefined);
});

// Two tabs of one browser: each has its own session storage; local storage is shared.
function tabs() {
  const shared = new Map<string, string>();
  const storage = (store: Map<string, string>) => ({
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage(shared) });
  // The handover waits on a timer; the tab stub from capture() has none.
  Object.assign(window, { setTimeout, clearTimeout });
  const sessions = { asked: new Map<string, string>(), finished: new Map<string, string>() };
  const use = (tab: keyof typeof sessions) =>
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage(sessions[tab]) });
  return { shared, use };
}

test("a sign-in finished in another tab picks up the link when the first tab can't answer", async () => {
  capture(`${origin}/?entry=listing#handoff=${handoff}&agency=Second+Fixture+Agency`);
  const { shared, use } = tabs();
  // The tab that opened the link asks for a sign-in email, then is closed or frozen.
  use("asked");
  sessionStorage.setItem("openams.listingEntry", JSON.stringify({ savedAt: Date.now(), handoff, agencyName }));
  assert.equal(shared.size, 0, "nothing is shared before a sign-in is asked for");
  rememberListingSignInEmail(email);
  assert.equal(JSON.parse(shared.get("openams.listingEntry.pending")!).handoff, handoff);

  // Someone else finishing a sign-in in this browser doesn't get it.
  use("finished");
  markSignInCompleted();
  await recoverListingEntry("different@example.test");
  assert.equal(listingEntryFor("different@example.test"), null);
  assert.ok(shared.has("openams.listingEntry.pending"));

  // The link opens in a new tab. Nothing answers on the channel, so the copy is used, once.
  markSignInCompleted();
  await recoverListingEntry(email);
  assert.equal(listingEntryFor(email)?.handoff, handoff);
  assert.equal(listingEntryFor(email)?.agencyName, agencyName);
  assert.equal(shared.has("openams.listingEntry.pending"), false);
  assert.ok(needsListingChoice(me, listingEntryFor(email)));

  // If the first tab comes back, it no longer holds the handoff: it is used from one place.
  use("asked");
  assert.equal(listingEntryFor(email), null);
  use("finished");
  assert.equal(listingEntryFor(email)?.handoff, handoff);
});

test("the pending copy goes when the link is used, dismissed, or too old", async ({ mock }) => {
  const { shared, use } = tabs();
  const start = () => {
    use("asked");
    sessionStorage.setItem("openams.listingEntry", JSON.stringify({ savedAt: Date.now(), handoff, agencyName }));
    rememberListingSignInEmail(email);
    assert.ok(shared.has("openams.listingEntry.pending"));
  };
  // Used in the same tab that asked: acknowledged by the listing.
  start();
  bindListingEntryTenant(email, second.tenantId);
  clearListingHandoff(email, second.tenantId);
  assert.equal(shared.has("openams.listingEntry.pending"), false);
  // Dismissed.
  start();
  clearListingHandoff(email);
  assert.equal(shared.has("openams.listingEntry.pending"), false);
  // Left for more than an hour: not handed to anyone.
  start();
  mock.timers.enable({ apis: ["Date"], now: Date.now() + 61 * 60_000 });
  use("finished");
  markSignInCompleted();
  await recoverListingEntry(email);
  assert.equal(listingEntryFor(email), null);
  assert.equal(shared.has("openams.listingEntry.pending"), false);
});

const named = `${origin}/?entry=listing#handoff=${handoff}&email=owner%40example.test&agency=Second+Fixture+Agency&name=%20Riley%20%20Fixture%20`;

test("a listing link's name is read from the fragment or the query, cleaned and capped", () => {
  const entry = { savedAt: 1, email, handoff, agencyName, displayName: "Riley Fixture" };
  // The fragment is read first; the name stays in the address for takeSetupSuggestion, like agency and email.
  assert.deepEqual(listingEntryFromUrl(`${named.replace("?entry=listing", "?entry=listing&name=Query+Name")}`, 1), {
    entry, href: `${origin}/?name=Query+Name#email=owner%40example.test&agency=Second+Fixture+Agency&name=+Riley++Fixture+`,
  });
  const query = `${origin}/?entry=listing&handoff=${handoff}&name=Riley+Fixture`;
  assert.deepEqual(listingEntryFromUrl(query, 1)?.entry, { savedAt: 1, handoff, displayName: "Riley Fixture" });
  const long = listingEntryFromUrl(`${origin}/?entry=listing#handoff=${handoff}&name=${"r".repeat(400)}`, 1)?.entry;
  assert.equal(long?.displayName, "r".repeat(120));
  assert.equal(listingEntryFromUrl(`${origin}/?entry=listing#handoff=${handoff}&name=%0A%20`, 1)?.entry.displayName, undefined);
  capture(named);
  assert.equal(listingEntryFor(email)?.displayName, "Riley Fixture");
});

test("the name travels with the copy kept for a sign-in finished in another tab, and is checked again", async () => {
  const { shared, use } = tabs();
  use("asked");
  sessionStorage.setItem("openams.listingEntry", JSON.stringify({ savedAt: Date.now(), handoff, agencyName, displayName: "Riley Fixture" }));
  rememberListingSignInEmail(email);
  assert.equal(JSON.parse(shared.get("openams.listingEntry.pending")!).displayName, "Riley Fixture");
  use("finished");
  markSignInCompleted();
  await recoverListingEntry(email);
  assert.equal(listingEntryFor(email)?.displayName, "Riley Fixture");

  // Whatever storage hands back is cleaned and capped again; a name that isn't text is dropped, the entry kept.
  sessionStorage.setItem("openams.listingEntry", JSON.stringify({ savedAt: Date.now(), handoff, displayName: `\u0007Riley\u202e ${"x".repeat(300)}` }));
  assert.equal(listingEntryFor(email)?.displayName, `Riley ${"x".repeat(114)}`);
  sessionStorage.setItem("openams.listingEntry", JSON.stringify({ savedAt: Date.now(), handoff, displayName: { text: "Riley" } }));
  assert.equal(listingEntryFor(email)?.handoff, handoff);
  assert.equal(listingEntryFor(email)?.displayName, undefined);
});

/** The value of the setup form's "Your name" field. */
const yourName = (markup: string) => markup.match(/<span>Your name<\/span><input [^>]*\bvalue="([^"]*)"/)?.[1];
const terms = { url: "https://terms.example/fixture", version: "fixture-1" };
const newcomer: IdentityMe = { ...me, membership: null, memberships: [], terms };
const render = (identity: IdentityMe, suggestion: SetupSuggestion | null) =>
  renderToStaticMarkup(createElement(JoinOrSetUp, { me: identity, reload: () => {}, suggestion }));

test("Your name starts with the listing's name after a handoff, before the terms are accepted", () => {
  capture(named);
  const form = render(newcomer, listingEntryFor(email));
  assert.match(form, /<h1>Create your agency<\/h1>/);
  assert.equal(yourName(form), "Riley Fixture");
  assert.match(form, /value="Second Fixture Agency"/);
  assert.match(form, /<input type="checkbox" required=""\/>/, "the terms are still unchecked");
  // Rendered as a field value only: markup in the name stays text.
  const marked = render(newcomer, { displayName: "<b>Riley</b>" });
  assert.equal(yourName(marked), "&lt;b&gt;Riley&lt;/b&gt;");
  assert.doesNotMatch(marked, /<b>/);
  // The field (and the API) take 100 characters: a longer suggestion is cut to fit.
  assert.equal(yourName(render(newcomer, { displayName: "r".repeat(120) })), "r".repeat(100));
  assert.equal(yourName(render(newcomer, null)), "");
});

test("Add another agency starts with the name the person already has, and never replaces what they type", () => {
  const owner: IdentityMe = { ...me, terms };
  // No listing: the name they use in OpenAMS, even before the terms box is checked (Dec 4 report).
  const plain = render(owner, null);
  assert.match(plain, /<h1>Add another agency<\/h1>/);
  assert.equal(yourName(plain), "Fixture owner");
  // With a listing's name too, their OpenAMS name wins.
  assert.equal(yourName(render(owner, { displayName: "Riley Fixture" })), "Fixture owner");
  assert.equal(suggestedDisplayName(owner, { displayName: "Riley Fixture" }), "Fixture owner");
  // A name the server made from the email address (none was given) isn't theirs: the listing's is used.
  const unnamed = { ...owner, membership: { ...first, name: "owner" } };
  assert.equal(yourName(render(unnamed, { displayName: "Riley Fixture" })), "Riley Fixture");
  assert.equal(suggestedDisplayName(unnamed, null), "");
  // Once the person types, their text stays, including an empty field.
  assert.equal(yourNameValue(null, "Fixture owner"), "Fixture owner");
  assert.equal(yourNameValue("Sam Typed", "Fixture owner"), "Sam Typed");
  assert.equal(yourNameValue("Sam Typed", suggestedDisplayName(unnamed, { displayName: "Riley Fixture" })), "Sam Typed");
  assert.equal(yourNameValue("", "Fixture owner"), "");
});

test("the suggested zone survives sign-in in another tab and prefills both agency forms", async () => {
  const zone = "America/New_York";
  const { store } = capture(`${plainHint}&tz=${zone}`);
  const entry = store.get("openams.listingEntry")!;
  const { shared, use } = tabs();
  use("asked");
  sessionStorage.setItem("openams.listingEntry", entry);
  rememberListingSignInEmail(email);
  assert.equal(JSON.parse(shared.get("openams.listingEntry.pending")!).timeZone, zone);
  use("finished");
  markSignInCompleted();
  await recoverListingEntry(email);
  const suggestion = listingEntryFor(email);
  assert.equal(suggestion?.timeZone, zone);
  for (const identity of [newcomer, me]) {
    assert.equal(render(identity, suggestion).match(/<option value="([^"]+)" selected=""/)?.[1], zone);
    const invalid = parseSetupSuggestion("?tz=Not/A_Zone");
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    assert.equal(render(identity, invalid).match(/<option value="([^"]+)" selected=""/)?.[1], browserZone);
  }
  sessionStorage.setItem("openams.listingEntry", JSON.stringify({ ...suggestion, timeZone: "Not/A_Zone" }));
  assert.equal(listingEntryFor(email)?.timeZone, undefined);
});
