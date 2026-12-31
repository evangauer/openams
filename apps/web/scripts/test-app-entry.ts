import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseConnectedApps } from "@openams/contracts/connected-apps";
import { signInApps } from "../src/lib/server/sign-in-apps";
import { receiveConnectedAppMessage } from "../src/features/agency/connected-app-page";
import type { IdentityMe } from "../src/features/agency/identity-model";
import {
  bindAppEntryTenant, captureAppEntry, clearAppHandoff, appEntryFor,
  appEntryFromUrl, appEntryOtherEmail, markAppLanded, markSignInCompleted, recoverAppEntry,
  rememberEntrySignInEmail, sendAppContext, waitingEntryApp, appHandoffFor, entryApp,
} from "../src/features/agency/app-entry";
import { parseSetupSuggestion, type SetupSuggestion } from "../src/features/agency/setup-suggestion";
import {
  signInHelp, suggestedAgencyName, timeZoneOptions, US_TIME_ZONES,
} from "../src/features/agency/agency-setup-model";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const {
  continueAccessFor, createAgency, enterApp, followEntryHint, hintedEntryTenant, JoinOrSetUp, AgencyChoice, EntryOtherEmail,
  needsAgencyChoice, SignInForm, suggestedDisplayName, yourNameValue,
} = await import("../src/features/agency/hosted-identity");

const origin = "https://workspace.example";
const email = "owner@example.test";
const agencyName = "Second Fixture Agency";
const handoff = "opaque-fixture";
const fragment = `${origin}/?entry=directory#handoff=${handoff}&email=owner%40example.test&agency=Second+Fixture+Agency`;
const sampleApp = parseConnectedApps(JSON.stringify([{
  id: "directory", label: "Sample Directory", icon: "store", url: "https://directory.example/start", openWhilePending: true, entryLinks: true,
}]), origin, false)[0]!;
const first = { tenantId: "fixture-first", agencyName: "First Fixture Agency", role: "admin" as const, name: "Fixture owner", active: true };
const second = { ...first, tenantId: "fixture-second", agencyName };
const me: IdentityMe = {
  uid: "fixture-owner", email, setupAvailable: true, signup: "open",
  membership: first, memberships: [{ ...first, access: { state: "active", message: null } }],
  access: { state: "active", message: null }, pendingInvitations: [], freeAppIds: [sampleApp.id],
};

function capture(href = fragment, apps: readonly (typeof sampleApp)[] = [sampleApp]) {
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
  captureAppEntry(apps);
  return { location, store };
}

test("an entry link captures the app, agency and email from fragment or legacy query links", () => {
  const query = `${origin}/?agency=Second+Fixture+Agency&email=owner%40example.test&entry=directory&handoff=${handoff}`;
  const entry = { appId: "directory", savedAt: 1, email, handoff, agencyName };
  assert.deepEqual(appEntryFromUrl(query, 1), {
    entry, href: `${origin}/?agency=Second+Fixture+Agency&email=owner%40example.test`,
  });
  assert.deepEqual(appEntryFromUrl(fragment, 1), {
    entry, href: `${origin}/#email=owner%40example.test&agency=Second+Fixture+Agency`,
  });
  // Only a well-formed app id makes an entry link.
  for (const id of ["", "Not-An-App", "x", "app/../team"])
    assert.equal(appEntryFromUrl(`${origin}/?entry=${encodeURIComponent(id)}#handoff=${handoff}`, 1), null, id);
  const { location } = capture();
  assert.equal(appEntryFromUrl(location.href, 1), null);
  assert.equal(appEntryFor("different@example.test"), null);
  location.href = `${origin}/?entry=directory`;
  captureAppEntry([sampleApp]);
  assert.equal(appEntryFor(email)?.handoff, handoff);
});

test("a signed-in user chooses the target, and only the new agency receives and acknowledges its handoff", async ({ mock }) => {
  const { location } = capture();
  const entry = appEntryFor(email);
  assert.ok(needsAgencyChoice(me, entry));
  const choice = renderToStaticMarkup(createElement(AgencyChoice, {
    me, appLabel: sampleApp.label, agencyName: entry?.agencyName, onCreate: () => {}, onLink: async () => {}, onDismiss: () => {},
  }));
  assert.match(choice, /<h1>Connect Second Fixture Agency<\/h1>/);
  assert.match(choice, /Or create &quot;Second Fixture Agency&quot;/);
  assert.match(choice, /Your agencies/);
  assert.match(choice, /First Fixture Agency/);
  assert.match(choice, /Cancel/);
  assert.doesNotMatch(choice, /<iframe/);
  enterApp(me, [sampleApp]);
  assert.notEqual(new URL(location.href).hash, "#app/directory");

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
    assert.equal(url, "/api/apps/directory/token");
    return Response.json(launch);
  });
  const receive = (
    type: string, tenantId: string, origin = sampleApp.origin, source: Window | null = frame, app = sampleApp,
  ) => receiveConnectedAppMessage(
    { origin, source, data: { openams: 1, type, requestId: "fixture-request" } } as MessageEvent,
    {
      source: frame, app, tenantId, handoffEmail: email, signal: new AbortController().signal,
      actions: { onOpenAccount: () => {}, onToast: () => {} },
    },
  );

  sendAppContext(frame, sampleApp, "light", email, first.tenantId);
  await receive("token.request", first.tenantId);
  assert.deepEqual(messages, [[context, sampleApp.origin], [response, sampleApp.origin]]);
  assert.equal(appEntryFor(email)?.targetTenantId, undefined);

  // A previous landing in the current workspace cannot count for the new target.
  markAppLanded(email, first.tenantId);
  await createAgency(email, setup);
  assert.equal(appEntryFor(email)?.targetTenantId, second.tenantId);
  assert.equal(needsAgencyChoice(me, appEntryFor(email)), false);
  enterApp(me, [sampleApp]);
  assert.notEqual(new URL(location.href).hash, "#app/directory");
  enterApp({ ...me, membership: second }, [sampleApp]);
  assert.equal(new URL(location.href).hash, "#app/directory");
  assert.equal(appEntryFor(email)?.landedTenantId, second.tenantId);

  await receive("token.request", first.tenantId);
  assert.deepEqual(messages.at(-1), [response, sampleApp.origin]);
  await receive("token.request", second.tenantId); // The first exchange can start before iframe load.
  assert.equal(new Headers(request.mock.calls.at(-1)?.arguments[1]?.headers).get("X-OpenAMS-Workspace"), second.tenantId);
  assert.deepEqual(messages.at(-1), [{ ...response, handoff }, sampleApp.origin]);
  sendAppContext(frame, sampleApp, "light", email, second.tenantId);
  assert.deepEqual(messages.at(-1), [{ ...context, handoff }, sampleApp.origin]);
  for (const [app, address, tenantId] of [
    [{ ...sampleApp, id: "sample-app" }, email, second.tenantId],
    [sampleApp, "different@example.test", second.tenantId],
    [sampleApp, email, first.tenantId],
    [sampleApp, email, undefined],
  ] as const) {
    sendAppContext(frame, app, "light", address, tenantId);
    assert.deepEqual(messages.at(-1), [context, sampleApp.origin]);
  }

  await receive("handoff.done", first.tenantId);
  await receive("handoff.done", second.tenantId, "https://wrong.example");
  await receive("handoff.done", second.tenantId, sampleApp.origin, null);
  await receive("handoff.done", second.tenantId, sampleApp.origin, frame, { ...sampleApp, id: "sample-app" });
  assert.equal(appEntryFor(email)?.handoff, handoff);
  await receive("handoff.done", second.tenantId);
  assert.equal(appEntryFor(email)?.handoff, undefined);
  assert.equal(appEntryFor(email)?.landedTenantId, second.tenantId);
  await receive("token.request", second.tenantId);
  assert.deepEqual(messages.at(-1), [response, sampleApp.origin]);
});

test("the first agency can bind the handoff directly through setup", async ({ mock }) => {
  const { location } = capture();
  assert.equal(needsAgencyChoice({ ...me, membership: null, memberships: [] }, appEntryFor(email)), false);
  mock.method(globalThis, "fetch", async () => Response.json({ membership: second }));
  await createAgency(email, { name: agencyName, timeZone: "UTC" });
  assert.equal(appEntryFor(email)?.targetTenantId, second.tenantId);
  enterApp({ ...me, membership: second }, [sampleApp]);
  assert.equal(new URL(location.href).hash, "#app/directory");
});

test("connected app context reads workspace colors afresh and omits invalid values", (t) => {
  capture();
  bindAppEntryTenant(email, second.tenantId);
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
  sendAppContext(frame, sampleApp, "light", email, second.tenantId);
  const colors = {
    ink: "#16181d", muted: "#3f434c", canvas: "#f3f1ec", surface: "#ffffff", line: "#e6e3dc",
    accent: "#f7cc2e", onAccent: "#16181d", accentSoft: "#fdf4d2", link: "#2e5a88",
    positive: "#186e42",
  };
  assert.deepEqual(messages.at(-1), [{
    openams: 1, type: "context", theme: "light", appearance: { colors: { ...colors, danger: "#b42318" } }, handoff,
  }, sampleApp.origin]);

  tokens.delete("--s-on-accent");
  tokens.delete("--portal-teal-ink");
  tokens.set("--color-ink", "#f6f5f1");
  tokens.set("--color-danger", "invalid");
  const app = { ...sampleApp, id: "sample-app" };
  sendAppContext(frame, app, "dark", email, second.tenantId);
  assert.deepEqual(messages.at(-1), [{
    openams: 1, type: "context", theme: "dark",
    appearance: { colors: { ...colors, ink: "#f6f5f1", onAccent: "#ffffff", link: "#6b5000" } },
  }, app.origin]);
});

test("an existing agency choice binds once, and dismissal drops the pending entry", () => {
  const { location } = capture();
  bindAppEntryTenant(email, first.tenantId);
  bindAppEntryTenant(email, second.tenantId);
  assert.equal(appEntryFor(email)?.targetTenantId, first.tenantId);
  enterApp(me, [sampleApp]);
  assert.equal(new URL(location.href).hash, "#app/directory");
  clearAppHandoff("different@example.test");
  assert.equal(appEntryFor(email)?.handoff, handoff);
  clearAppHandoff(email);
  assert.equal(appEntryFor(email), null);
});

test("an entry handoff expires after an hour", ({ mock }) => {
  let now = 10_000;
  mock.method(Date, "now", () => now);
  const { store } = capture();
  bindAppEntryTenant(email, second.tenantId);
  now += 60 * 60_000;
  assert.equal(appEntryFor(email), null);
  assert.equal(store.size, 0);
});

const hinted = `${origin}/?entry=directory&billing=canceled#handoff=${handoff}&email=owner%40example.test&tenant=${second.tenantId}&agency=Second+Fixture+Agency`;
const both: IdentityMe = {
  ...me,
  memberships: [
    { ...first, access: { state: "active", message: null } },
    { ...second, access: { state: "active", message: null } },
  ],
};

test("a tenant hint is captured and stripped; a malformed one is ignored", () => {
  assert.deepEqual(appEntryFromUrl(hinted, 1), {
    entry: { appId: "directory", savedAt: 1, email, handoff, agencyName, tenantHint: second.tenantId },
    href: `${origin}/?billing=canceled#email=owner%40example.test&agency=Second+Fixture+Agency`,
  });
  const query = `${origin}/?entry=directory&handoff=${handoff}&tenant=${second.tenantId}`;
  assert.deepEqual(appEntryFromUrl(query, 1), {
    entry: { appId: "directory", savedAt: 1, handoff, tenantHint: second.tenantId }, href: `${origin}/`,
  });
  for (const tenant of ["bad%20tenant", "a/b", "", "x".repeat(129)]) {
    const result = appEntryFromUrl(`${origin}/?entry=directory#handoff=${handoff}&tenant=${tenant}`, 1);
    assert.deepEqual(result, { entry: { appId: "directory", savedAt: 1, handoff }, href: `${origin}/` });
  }
  const { location } = capture(hinted);
  assert.equal(new URL(location.href).hash, "#email=owner%40example.test&agency=Second+Fixture+Agency");
  assert.equal(appEntryFor(email)?.tenantHint, second.tenantId);

  capture(`${origin}/?entry=directory#handoff=${handoff}&tenant=bad.tenant`);
  const entry = appEntryFor(email);
  assert.equal(entry?.tenantHint, undefined);
  assert.equal(hintedEntryTenant(both, entry), undefined);
  assert.ok(needsAgencyChoice(both, entry));
});

test("a hint naming one of the user's agencies binds and opens it without a prompt", async ({ mock }) => {
  const { location } = capture(hinted);
  assert.equal(hintedEntryTenant(both, appEntryFor(email)), second.tenantId);
  const switched: IdentityMe = { ...both, membership: second };
  const request = mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/auth/active-tenant") {
      assert.deepEqual(JSON.parse(String(init.body)), { tenantId: second.tenantId });
      return Response.json({});
    }
    assert.equal(url, "/api/identity/me");
    return Response.json(switched);
  });
  const result = await followEntryHint(both, new AbortController().signal);
  assert.equal(request.mock.callCount(), 2);
  assert.equal(result.membership?.tenantId, second.tenantId);
  const entry = appEntryFor(email);
  assert.equal(entry?.targetTenantId, second.tenantId);
  assert.equal(needsAgencyChoice(result, entry), false); // HostedAgency renders the choice only when this holds.
  // Switching agency leaves no access-page return behind, whatever its value.
  assert.equal(new URL(location.href).searchParams.has("billing"), false);
  enterApp(result, [sampleApp]);
  assert.equal(new URL(location.href).hash, "#app/directory");
  assert.equal(appEntryFor(email)?.landedTenantId, second.tenantId);
  assert.equal(await followEntryHint(result, new AbortController().signal), result);
  assert.equal(request.mock.callCount(), 2);
});

test("a hint naming the active agency binds without switching, even for a non-admin", async ({ mock }) => {
  const { location } = capture(hinted);
  const member = { ...second, role: "member" as const };
  const current: IdentityMe = { ...me, membership: member, memberships: [{ ...member, access: { state: "active", message: null } }] };
  const request = mock.method(globalThis, "fetch", async () => Response.json({}));
  assert.equal(await followEntryHint(current, new AbortController().signal), current);
  assert.equal(request.mock.callCount(), 0);
  assert.equal(appEntryFor(email)?.targetTenantId, second.tenantId);
  enterApp(current, [{ ...sampleApp, roles: [...sampleApp.roles, "member"] }]);
  assert.equal(new URL(location.href).hash, "#app/directory");
});

const plainHint = hinted.replace(`handoff=${handoff}&`, "");

test("a plain entry link switches to a hinted agency where the person is active", async ({ mock }) => {
  const { location } = capture(plainHint);
  assert.equal(needsAgencyChoice(both, appEntryFor(email)), false);
  const switched: IdentityMe = { ...both, membership: second };
  const request = mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/auth/active-tenant") {
      assert.deepEqual(JSON.parse(String(init.body)), { tenantId: second.tenantId });
      return Response.json({});
    }
    assert.equal(url, "/api/identity/me");
    return Response.json(switched);
  });
  const result = await followEntryHint(both, new AbortController().signal);
  assert.equal(result.membership?.tenantId, second.tenantId);
  assert.equal(appEntryFor(email)?.targetTenantId, undefined);
  enterApp(result, [sampleApp]);
  assert.equal(new URL(location.href).hash, "#app/directory");
  assert.equal(appEntryFor(email)?.landedTenantId, second.tenantId);
  assert.equal(await followEntryHint(both, new AbortController().signal), both);
  assert.equal(request.mock.callCount(), 2);
});

test("a named entry for a different agency offers a choice", () => {
  const { location } = capture(plainHint);
  assert.ok(needsAgencyChoice(me, appEntryFor(email)));
  enterApp(me, [sampleApp]);
  assert.notEqual(new URL(location.href).hash, "#app/directory");
  bindAppEntryTenant(email, first.tenantId, true);
  enterApp(me, [sampleApp]);
  assert.equal(appEntryFor(email)?.landedTenantId, first.tenantId);
});

test("a plain entry link waits if the switch to the hinted agency fails", async ({ mock }) => {
  const { location } = capture(plainHint);
  mock.method(globalThis, "fetch", async () => Response.json({ error: "unavailable" }, { status: 503 }));
  const result = await followEntryHint(both, new AbortController().signal);
  assert.equal(result, both);
  enterApp(result, [sampleApp]);
  assert.notEqual(new URL(location.href).hash, "#app/directory");
  assert.equal(appEntryFor(email)?.landedTenantId, undefined);
});

test("a hint for an agency the user isn't in still asks, existing agencies first", async ({ mock }) => {
  capture(hinted.replace(second.tenantId, "fixture-elsewhere"));
  const viewer = { ...second, role: "viewer" as const };
  const mixed: IdentityMe = { ...me, memberships: [
    { ...first, access: { state: "active", message: null } },
    { ...viewer, access: { state: "active", message: null } },
  ] };
  const entry = appEntryFor(email);
  assert.equal(entry?.tenantHint, "fixture-elsewhere");
  assert.equal(hintedEntryTenant(mixed, entry), undefined);
  const request = mock.method(globalThis, "fetch", async () => Response.json({}));
  assert.equal(await followEntryHint(mixed, new AbortController().signal), mixed);
  assert.equal(request.mock.callCount(), 0);
  assert.ok(needsAgencyChoice(mixed, appEntryFor(email)));

  const render = (tenantHint?: string) => renderToStaticMarkup(createElement(AgencyChoice, {
    me: mixed, appLabel: sampleApp.label, agencyName, tenantHint, onCreate: () => {}, onLink: async () => {}, onDismiss: () => {},
  }));
  const choice = render(entry?.tenantHint);
  const firstAt = choice.indexOf("First Fixture Agency");
  const createAt = choice.indexOf("Or create &quot;Second Fixture Agency&quot;");
  assert.ok(firstAt > 0 && createAt > firstAt, "existing agencies come before Create");
  assert.doesNotMatch(choice, /class="agency-button primary"/);
  assert.match(choice, /<button class="agency-button">Or create/);
  // A non-admin agency stays listed, but can't be linked.
  assert.match(choice, /<button class="agency-button" disabled="" aria-describedby="entry-agency-fixture-second">Second Fixture Agency<\/button>/);
  assert.match(choice, /Only an administrator of this agency can link it\./);
  assert.match(choice, /<button class="agency-button">First Fixture Agency<\/button>/);
  assert.match(choice, /Cancel/);

  // An agency already linked to the app can be opened by any member.
  const linked = render(second.tenantId);
  assert.match(linked, /<button class="agency-button" aria-describedby="entry-agency-fixture-second">Second Fixture Agency<\/button>/);
  assert.match(linked, /Already linked to Sample Directory\./);
  assert.doesNotMatch(linked, /Only an administrator/);
});

test("a failed switch to the hinted agency leaves the choice", async ({ mock }) => {
  capture(hinted);
  mock.method(globalThis, "fetch", async () => Response.json({ error: "unavailable" }, { status: 503 }));
  assert.equal(await followEntryHint(both, new AbortController().signal), both);
  assert.equal(appEntryFor(email)?.targetTenantId, undefined);
  assert.ok(needsAgencyChoice(both, appEntryFor(email)));
});

test("only an app registered with entryLinks takes entry links; others lose the link and what was kept", () => {
  const withoutEntryLinks = { ...sampleApp, entryLinks: undefined };
  assert.equal(entryApp([sampleApp], "directory"), sampleApp);
  assert.equal(entryApp([], "directory"), undefined);
  assert.equal(entryApp([{ ...sampleApp, id: "sample-app" }], "directory"), undefined);
  assert.equal(entryApp([withoutEntryLinks], "directory"), undefined);
  // An app that never asked for entry links gets none, and its handoff stays unused.
  const ignored = capture(fragment, [withoutEntryLinks]);
  assert.equal(new URL(ignored.location.href).searchParams.has("entry"), false);
  assert.equal(ignored.store.size, 0);
  const { location, store } = capture();
  assert.ok(appEntryFor(email)?.handoff);
  // A later visit to the same link once the app no longer takes them: its parameters go, and so does what was kept.
  location.href = fragment;
  captureAppEntry([withoutEntryLinks]);
  assert.equal(new URL(location.href).searchParams.has("entry"), false);
  assert.doesNotMatch(location.href, /handoff/);
  assert.equal(store.size, 0);
  assert.equal(appEntryFor(email), null);
  assert.equal(needsAgencyChoice(me, appEntryFor(email)), false);
});

test("any app registered with entryLinks can be opened by a link, and only it gets the handoff", () => {
  const quoting = parseConnectedApps(JSON.stringify([{
    id: "quoting", label: "Sample Quoting", url: "https://quoting.example/", entryLinks: true,
  }]), origin, false)[0]!;
  const apps = [sampleApp, quoting];
  const { location } = capture(`${origin}/?entry=quoting#handoff=${handoff}&email=owner%40example.test`, apps);
  assert.equal(appEntryFor(email)?.appId, "quoting");
  assert.equal(waitingEntryApp(apps)?.label, "Sample Quoting");
  bindAppEntryTenant(email, first.tenantId);
  assert.equal(appHandoffFor(quoting, email, first.tenantId), handoff);
  assert.equal(appHandoffFor(sampleApp, email, first.tenantId), undefined);
  // While the agency is pending, only an app that opens then (openWhilePending) is entered.
  enterApp({ ...me, access: { state: "pending", message: null }, freeAppIds: [sampleApp.id] }, apps);
  assert.notEqual(new URL(location.href).hash, "#app/quoting");
  enterApp(me, apps);
  assert.equal(new URL(location.href).hash, "#app/quoting");
});

test("sign-in keeps the welcome copy when no products are configured", () => {
  const page = renderToStaticMarkup(createElement(SignInForm, {
    suggestion: null, signup: "open", welcomeApps: signInApps([sampleApp], "[]"),
  }));
  assert.doesNotMatch(page, /class="auth-products"/);
  assert.match(page, /Keep clients, policies and renewals together in your open-source agency management system\./);
});

const directory = { id: sampleApp.id, summary: "Find team contacts" };
const notebook = { id: "notebook", summary: "Collect meeting notes" };
for (const rows of [[directory], [directory, notebook], [notebook, directory]]) {
  test(`both sign-in lists show OpenAMS first, then ${rows.map(row => row.id).join(", ")}`, () => {
    const apps = [sampleApp, { ...sampleApp, id: notebook.id, label: "Sample Notebook" }];
    const page = renderToStaticMarkup(createElement(SignInForm, {
      suggestion: null, signup: "open", welcomeApps: signInApps(apps, JSON.stringify(rows)),
    }));
    const lists = [...page.matchAll(/<ul class="auth-products">([\s\S]*?)<\/ul>/g)];
    assert.equal(lists.length, 2);
    for (const [, list] of lists) {
      const items = [...list!.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(([, item]) => item!);
      assert.equal(items.length, rows.length + 1);
      assert.match(items[0]!, /alt="OpenAMS"[^>]*><span>Agency management system<\/span>$/);
      rows.forEach((row, index) => {
        const label = row.id === directory.id ? "Sample Directory" : "Sample Notebook";
        assert.ok(items[index + 1]!.endsWith(`>${label}</span></strong><span>${row.summary}</span>`));
      });
    }
  });
}

test("a welcome message follows only a registered entry and never grants access", () => {
  const copy = { id: sampleApp.id, summary: "Profiles and contacts", title: "Open your directory", lead: "Use your directory email." };
  const entries = signInApps([sampleApp], JSON.stringify([copy]));
  assert.equal(entries.length, 1);
  const render = (entryApp?: typeof sampleApp) => renderToStaticMarkup(createElement(SignInForm, {
    suggestion: null, signup: "open", welcomeApps: entries, entryApp,
  }));
  assert.match(render(sampleApp), /<h1>Open your directory<\/h1>/);
  assert.match(render(sampleApp), /Use your directory email/);
  assert.doesNotMatch(render(), /Open your directory|Use your directory email/);
  assert.match(render(), /Profiles and contacts/);
  const branded = { ...copy, brandName: "Sample Directory Network", lettering: "dm-serif-display" };
  const welcomeApps = signInApps([sampleApp], JSON.stringify([branded]));
  const page = renderToStaticMarkup(createElement(SignInForm, { suggestion: null, signup: "open", welcomeApps, entryApp: sampleApp }));
  assert.match(page, /class="auth-path".*data-lettering="dm-serif-display".*Sample Directory Network/);
  assert.doesNotMatch(page, /class="auth-products"|src="\/brand\/openams-lockup-horizontal\.svg"/);
  assert.equal(page.match(/Sample Directory Network/g)?.length, 1);
  assert.match(page, /src="\/brand\/openams-lockup-horizontal-inverse\.svg"/);
  assert.deepEqual(signInApps([sampleApp], JSON.stringify([{ ...copy, lettering: "url(font)" }])), []);
  assert.deepEqual(signInApps([sampleApp], JSON.stringify([{ ...copy, brandName: "x".repeat(49) }])), []);
  assert.deepEqual(signInApps([], JSON.stringify([copy])), []);
  assert.deepEqual(signInApps([{ ...sampleApp, entryLinks: undefined }], JSON.stringify([copy])), []);
  assert.deepEqual(signInApps([sampleApp], JSON.stringify([copy, copy])), []);
  for (const invalid of ["bad", "", JSON.stringify([{...copy, url: "https://example.org"}])])
    assert.deepEqual(signInApps([sampleApp], invalid), []);
});

test("the sign-in card shows the waiting registered app's label and icon", () => {
  capture(plainHint);
  const renderSignIn = (apps: typeof sampleApp[]) => renderToStaticMarkup(createElement(SignInForm, {
    suggestion: appEntryFor(email), entryApp: waitingEntryApp(apps),
  }));
  const card = renderSignIn([sampleApp]);
  assert.match(card, /<h1>Sign in to continue to Sample Directory<\/h1>/);
  assert.match(card, /lucide-store/);
  assert.match(card, /value="owner@example.test"/);
  for (const apps of [[], [{ ...sampleApp, entryLinks: undefined }], [{ ...sampleApp, id: "sample-app" }]]) {
    const ordinary = renderSignIn(apps);
    assert.match(ordinary, /<h1>Sign in to your agency<\/h1>/);
    assert.doesNotMatch(ordinary, /Sample Directory|lucide-store/);
  }
  markAppLanded(email, first.tenantId);
  assert.match(renderSignIn([sampleApp]), /<h1>Sign in to your agency<\/h1>/);
});

test("a link sent to another email says so instead of being dropped silently", () => {
  capture();
  assert.equal(appEntryOtherEmail(email), undefined);
  assert.equal(appEntryOtherEmail("different@example.test"), email);
  assert.equal(appEntryFor("different@example.test"), null);
  const notice = renderToStaticMarkup(createElement(EntryOtherEmail, {
    linkEmail: email, email: "different@example.test", onSignOut: async () => {}, onStay: () => {},
  }));
  assert.match(notice, /<h1>This link is for another email<\/h1>/);
  assert.match(notice, /It was sent to owner@example\.test\. You(&#x27;|')re signed in as different@example\.test\./);
  assert.match(notice, /Sign out and continue as (<!-- -->)?owner@example\.test/);
  // An email hint also protects a plain entry from opening the wrong account.
  capture(`${origin}/?entry=directory#email=owner%40example.test`);
  assert.equal(appEntryOtherEmail("different@example.test"), email);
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
  capture(`${origin}/?entry=directory#handoff=${handoff}&agency=Second+Fixture+Agency`);
  const { shared, use } = tabs();
  // The tab that opened the link asks for a sign-in email, then is closed or frozen.
  use("asked");
  sessionStorage.setItem("openams.appEntry", JSON.stringify({ appId: "directory", savedAt: Date.now(), handoff, agencyName }));
  assert.equal(shared.size, 0, "nothing is shared before a sign-in is asked for");
  rememberEntrySignInEmail(email);
  assert.equal(JSON.parse(shared.get("openams.appEntry.pending")!).handoff, handoff);

  // Someone else finishing a sign-in in this browser doesn't get it.
  use("finished");
  markSignInCompleted();
  await recoverAppEntry("different@example.test");
  assert.equal(appEntryFor("different@example.test"), null);
  assert.ok(shared.has("openams.appEntry.pending"));

  // The link opens in a new tab. Nothing answers on the channel, so the copy is used, once.
  markSignInCompleted();
  await recoverAppEntry(email);
  assert.equal(appEntryFor(email)?.handoff, handoff);
  assert.equal(appEntryFor(email)?.agencyName, agencyName);
  assert.equal(shared.has("openams.appEntry.pending"), false);
  assert.ok(needsAgencyChoice(me, appEntryFor(email)));

  // If the first tab comes back, it no longer holds the handoff: it is used from one place.
  use("asked");
  assert.equal(appEntryFor(email), null);
  use("finished");
  assert.equal(appEntryFor(email)?.handoff, handoff);
});

test("the pending copy goes when the link is used, dismissed, or too old", async ({ mock }) => {
  const { shared, use } = tabs();
  const start = () => {
    use("asked");
    sessionStorage.setItem("openams.appEntry", JSON.stringify({ appId: "directory", savedAt: Date.now(), handoff, agencyName }));
    rememberEntrySignInEmail(email);
    assert.ok(shared.has("openams.appEntry.pending"));
  };
  // Used in the same tab that asked: acknowledged by the app.
  start();
  bindAppEntryTenant(email, second.tenantId);
  clearAppHandoff(email, second.tenantId);
  assert.equal(shared.has("openams.appEntry.pending"), false);
  // Dismissed.
  start();
  clearAppHandoff(email);
  assert.equal(shared.has("openams.appEntry.pending"), false);
  // Left for more than an hour: not handed to anyone.
  start();
  mock.timers.enable({ apis: ["Date"], now: Date.now() + 61 * 60_000 });
  use("finished");
  markSignInCompleted();
  await recoverAppEntry(email);
  assert.equal(appEntryFor(email), null);
  assert.equal(shared.has("openams.appEntry.pending"), false);
});

const named = `${origin}/?entry=directory#handoff=${handoff}&email=owner%40example.test&agency=Second+Fixture+Agency&name=%20Riley%20%20Fixture%20`;

test("an entry link's name is read from the fragment or the query, cleaned and capped", () => {
  const entry = { appId: "directory", savedAt: 1, email, handoff, agencyName, displayName: "Riley Fixture" };
  // The fragment is read first; the name stays in the address for takeSetupSuggestion, like agency and email.
  assert.deepEqual(appEntryFromUrl(`${named.replace("?entry=directory", "?entry=directory&name=Query+Name")}`, 1), {
    entry, href: `${origin}/?name=Query+Name#email=owner%40example.test&agency=Second+Fixture+Agency&name=+Riley++Fixture+`,
  });
  const query = `${origin}/?entry=directory&handoff=${handoff}&name=Riley+Fixture`;
  assert.deepEqual(appEntryFromUrl(query, 1)?.entry, { appId: "directory", savedAt: 1, handoff, displayName: "Riley Fixture" });
  const long = appEntryFromUrl(`${origin}/?entry=directory#handoff=${handoff}&name=${"r".repeat(400)}`, 1)?.entry;
  assert.equal(long?.displayName, "r".repeat(120));
  assert.equal(appEntryFromUrl(`${origin}/?entry=directory#handoff=${handoff}&name=%0A%20`, 1)?.entry.displayName, undefined);
  capture(named);
  assert.equal(appEntryFor(email)?.displayName, "Riley Fixture");
});

test("the name travels with the copy kept for a sign-in finished in another tab, and is checked again", async () => {
  const { shared, use } = tabs();
  use("asked");
  sessionStorage.setItem("openams.appEntry", JSON.stringify({ appId: "directory", savedAt: Date.now(), handoff, agencyName, displayName: "Riley Fixture" }));
  rememberEntrySignInEmail(email);
  assert.equal(JSON.parse(shared.get("openams.appEntry.pending")!).displayName, "Riley Fixture");
  use("finished");
  markSignInCompleted();
  await recoverAppEntry(email);
  assert.equal(appEntryFor(email)?.displayName, "Riley Fixture");

  // Whatever storage hands back is cleaned and capped again; a name that isn't text is dropped, the entry kept.
  sessionStorage.setItem("openams.appEntry", JSON.stringify({ appId: "directory", savedAt: Date.now(), handoff, displayName: `\u0007Riley\u202e ${"x".repeat(300)}` }));
  assert.equal(appEntryFor(email)?.displayName, `Riley ${"x".repeat(114)}`);
  sessionStorage.setItem("openams.appEntry", JSON.stringify({ appId: "directory", savedAt: Date.now(), handoff, displayName: { text: "Riley" } }));
  assert.equal(appEntryFor(email)?.handoff, handoff);
  assert.equal(appEntryFor(email)?.displayName, undefined);
});

/** The value of the setup form's "Your name" field. */
const yourName = (markup: string) => markup.match(/<span>Your name<\/span><input [^>]*\bvalue="([^"]*)"/)?.[1];
const terms = { url: "https://terms.example/fixture", version: "fixture-1" };
const newcomer: IdentityMe = { ...me, membership: null, memberships: [], terms };
const render = (identity: IdentityMe, suggestion: SetupSuggestion | null) =>
  renderToStaticMarkup(createElement(JoinOrSetUp, { me: identity, reload: () => {}, suggestion }));

test("first agency creation shares the sign-in products on desktop and mobile", () => {
  capture(origin);
  const apps = [sampleApp, { ...sampleApp, id: notebook.id, label: "Sample Notebook" }];
  const welcomeApps = signInApps(apps, JSON.stringify([notebook, directory]));
  const signIn = renderToStaticMarkup(createElement(SignInForm, {
    suggestion: null, signup: "open", welcomeApps,
  }));
  const setup = (identity: IdentityMe) => renderToStaticMarkup(createElement(JoinOrSetUp, {
    me: identity, reload: () => {}, suggestion: null, welcomeApps,
  }));
  const lists = (html: string) => html.match(/<ul class="auth-products">[\s\S]*?<\/ul>/g) ?? [];
  const page = setup(newcomer);
  assert.match(page, /<h1>Create your agency<\/h1>/);
  assert.equal(lists(page).length, 2);
  assert.deepEqual(lists(page), lists(signIn));
  assert.deepEqual(lists(setup(me)), []);
  assert.deepEqual(lists(render(newcomer, null)), []);
});

test("another address of an inbox that has an agency gets a way on, not a form", () => {
  capture(origin);
  const taken: IdentityMe = { ...newcomer, setupAvailable: false, mailboxInUse: true };
  const card = render(taken, null);
  assert.match(card, /<h1>This inbox already has an agency<\/h1>/);
  assert.match(card, /administrator to invite owner@example\.test\./);
  assert.match(card, /Using a different email signs you out of OpenAMS on all devices\./);
  assert.match(card, /<button class="agency-button primary">Use a different email<svg/);
  assert.doesNotMatch(card, /<form|Sign out|Waiting for an invitation/);
  assert.doesNotMatch(card, /Open the app link/);
  capture(fragment);
  assert.match(render(taken, null), /Open the app link again after signing in\./);
  // An invitation to this address comes first.
  const invitation = {
    id: "fixture", agencyName, agencyCreatedAt: null, invitedByEmail: null, role: "member" as const,
    expiresAt: "2026-12-08T15:00:00.000Z", linkRequired: true,
  };
  assert.match(render({ ...taken, pendingInvitations: [invitation] }, null), /<h1>You have an invitation<\/h1>.*Sign out/);
  assert.match(render({ ...taken, mailboxInUse: undefined }, null), /<h1>Waiting for an invitation<\/h1>.*Sign out/);
});

test("only the matching app can supply the agency name hint during setup", () => {
  const copy = { id: sampleApp.id, summary: "Profiles", agencyNameHint: "Use the name on your directory listing." };
  const welcomeApps = signInApps([sampleApp], JSON.stringify([copy]));
  const setup = (identity = newcomer) => renderToStaticMarkup(createElement(JoinOrSetUp, {
    me: identity, reload: () => {}, suggestion: null, welcomeApps,
  }));
  capture(fragment + "&agencyNameHint=Untrusted");
  const form = setup();
  assert.match(form, /<h1>Add an agency<\/h1>/);
  assert.doesNotMatch(form, /class="auth-products"/);
  assert.match(form, /Use the name on your directory listing\./);
  assert.match(form, />Add agency<svg/);
  assert.doesNotMatch(form, /Untrusted|Create agency/);
  assert.doesNotMatch(setup({ ...newcomer, email: "other@example.test" }), /directory listing/);
  const other = { ...sampleApp, id: "second-app" };
  capture(fragment.replace("entry=directory", "entry=second-app"), [other]);
  assert.doesNotMatch(setup(), /directory listing/);
  capture(origin);
  assert.match(setup(), /<h1>Create your agency<\/h1>/);
  assert.doesNotMatch(setup(), /directory listing/);
  assert.match(setup({ ...newcomer, signup: "admin" }), />Set up agency<svg/);
  for (const agencyNameHint of [" ", "x".repeat(121)]) {
    assert.deepEqual(signInApps([sampleApp], JSON.stringify([{ ...copy, agencyNameHint }])), []);
  }
});

test("Your name starts with the link's name after a handoff, before the terms are accepted", () => {
  capture(named);
  const form = render(newcomer, appEntryFor(email));
  assert.match(form, /<h1>Add an agency<\/h1>/);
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

test("Adding an agency starts with the existing person’s name and preserves edits", () => {
  capture(origin);
  const owner: IdentityMe = { ...me, terms };
  // No link: the name they use in OpenAMS, even before the terms box is checked (Dec 4 report).
  const plain = render(owner, null);
  assert.match(plain, /<h1>Add an agency<\/h1>/);
  assert.match(plain, />Add agency<svg/);
  assert.equal(yourName(plain), "Fixture owner");
  // With a link's name too, their OpenAMS name wins.
  assert.equal(yourName(render(owner, { displayName: "Riley Fixture" })), "Fixture owner");
  assert.equal(suggestedDisplayName(owner, { displayName: "Riley Fixture" }), "Fixture owner");
  // A name the server made from the email address (none was given) isn't theirs: the link's is used.
  const unnamed = { ...owner, membership: { ...first, name: "owner" } };
  assert.equal(yourName(render(unnamed, { displayName: "Riley Fixture" })), "Riley Fixture");
  assert.equal(suggestedDisplayName(unnamed, null), "");
  // Once the person types, their text stays, including an empty field.
  assert.equal(yourNameValue(null, "Fixture owner"), "Fixture owner");
  assert.equal(yourNameValue("Sam Typed", "Fixture owner"), "Sam Typed");
  assert.equal(yourNameValue("Sam Typed", suggestedDisplayName(unnamed, { displayName: "Riley Fixture" })), "Sam Typed");
  assert.equal(yourNameValue("", "Fixture owner"), "");
});

/** The value of the setup form's "Agency name" field. */
const agencyField = (markup: string) => markup.match(/<span>Agency name<\/span><input [^>]*\bvalue="([^"]*)"/)?.[1];

test("Adding an agency never preselects an existing agency name", () => {
  const owner: IdentityMe = { ...me, terms };
  // A link kept from an earlier visit names the agency they already made from it: no one-click duplicate.
  assert.equal(agencyField(render(owner, { agencyName: "First Fixture Agency" })), "");
  assert.equal(agencyField(render(owner, { agencyName: "  first fixture AGENCY " })), "");
  const both: IdentityMe = { ...owner, memberships: [
    ...owner.memberships!, { tenantId: second.tenantId, agencyName, role: "member", access: { state: "active", message: null } },
  ] };
  assert.equal(agencyField(render(both, { agencyName: agencyName.toUpperCase() })), "");
  assert.equal(suggestedAgencyName({ membership: first, memberships: undefined }, { agencyName: "First Fixture Agency" }), "");
  // Another name is still suggested, and first setup takes the link's name as it is.
  assert.equal(agencyField(render(owner, { agencyName })), agencyName);
  assert.equal(agencyField(render(newcomer, { agencyName: "First Fixture Agency" })), "First Fixture Agency");
  assert.equal(agencyField(render(owner, null)), "");
  assert.equal(suggestedAgencyName(newcomer, { agencyName: "   " }), "");
  // Going back and signing out sit on one line, apart.
  const withBack = renderToStaticMarkup(createElement(JoinOrSetUp, { me: owner, reload: () => {}, suggestion: null, back: () => {} }));
  assert.match(withBack, /<div class="auth-secondary-actions"><button class="agency-button quiet">.*?Back to workspace<\/button><button class="agency-button quiet">.*?Sign out<\/button><\/div>/);
});

test("the time zone list puts the US zones first, by the names people use", () => {
  const form = render(newcomer, { timeZone: "America/Chicago" });
  const group = (label: string) => form.match(new RegExp(`<optgroup label="${label}">(.*?)</optgroup>`))?.[1] ?? "";
  const values = (markup: string) => [...markup.matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]);
  const us = group("United States");
  assert.deepEqual(values(us), US_TIME_ZONES.map(({ value }) => value));
  assert.match(us, /<option value="America\/New_York">Eastern — New York<\/option>/);
  assert.match(us, /<option value="America\/Chicago" selected="">Central — Chicago<\/option>/);
  assert.match(us, /<option value="Pacific\/Honolulu">Hawaii — Honolulu<\/option>/);
  const others = values(group("Other time zones"));
  assert.ok(others.includes("Europe/London"));
  for (const { value } of US_TIME_ZONES) assert.ok(!others.includes(value), value);
  assert.ok(form.indexOf('label="United States"') < form.indexOf('label="Other time zones"'));
  // Stored values stay IANA names; a zone this browser doesn't list stays selected.
  assert.deepEqual(timeZoneOptions(["UTC", "America/New_York"], "America/Detroit").others.map(({ value }) => value), ["America/Detroit", "UTC"]);
  assert.deepEqual(timeZoneOptions(["America/Argentina/Buenos_Aires"], "America/Denver").others,
    [{ value: "America/Argentina/Buenos_Aires", label: "America/Argentina/Buenos Aires" }]);
});

test("the line under the sign-in button fits the deployment's sign-up mode", () => {
  const line = (signup?: IdentityMe["signup"], invited = false) =>
    renderToStaticMarkup(createElement(SignInForm, { suggestion: null, signup, invited })).match(/<small>([^<]*)<\/small>\s*<\/div><footer/)?.[1];
  assert.equal(line("open"), signInHelp("open"));
  assert.match(line("open")!, /create your agency or accept an invitation/);
  assert.equal(line("admin"), signInHelp("admin"));
  assert.match(line("admin")!, /the email address your invitation was sent to/);
  assert.equal(line(), signInHelp(undefined));
  for (const signup of ["open", "admin", undefined] as const) assert.ok(signInHelp(signup).length <= 90, String(signup));
  assert.equal(line("open", true), undefined);
});

test("the suggested zone survives sign-in in another tab and prefills both agency forms", async () => {
  const zone = "America/New_York";
  const { store } = capture(`${plainHint}&tz=${zone}`);
  const entry = store.get("openams.appEntry")!;
  const { shared, use } = tabs();
  use("asked");
  sessionStorage.setItem("openams.appEntry", entry);
  rememberEntrySignInEmail(email);
  assert.equal(JSON.parse(shared.get("openams.appEntry.pending")!).timeZone, zone);
  use("finished");
  markSignInCompleted();
  await recoverAppEntry(email);
  const suggestion = appEntryFor(email);
  assert.equal(suggestion?.timeZone, zone);
  for (const identity of [newcomer, me]) {
    assert.equal(render(identity, suggestion).match(/<option value="([^"]+)" selected=""/)?.[1], zone);
    const invalid = parseSetupSuggestion("?tz=Not/A_Zone");
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    assert.equal(render(identity, invalid).match(/<option value="([^"]+)" selected=""/)?.[1], browserZone);
  }
  sessionStorage.setItem("openams.appEntry", JSON.stringify({ ...suggestion, timeZone: "Not/A_Zone" }));
  assert.equal(appEntryFor(email)?.timeZone, undefined);
});

test("direct continuation belongs to one newly created agency", () => {
  capture(plainHint);
  Object.assign(window, { sessionStorage });
  window.sessionStorage.setItem("openams.continueAccess", first.tenantId);
  assert.equal(continueAccessFor(second.tenantId), false);
  assert.equal(continueAccessFor(first.tenantId), true);
  window.sessionStorage.removeItem("openams.continueAccess");
  assert.equal(continueAccessFor(first.tenantId), false);
});

test("an expired app launch can return to the same authorized workspace without replaying a handoff", async ({ mock }) => {
  const redirects: string[] = [];
  const replies: unknown[] = [];
  const frame = { postMessage: (data: unknown) => replies.push(data) } as unknown as Window;
  let status = 401;
  const request = mock.method(globalThis, "fetch", async () => new Response(null, { status }));
  const controller = new AbortController();
  const launch = (app = sampleApp, tenantId = first.tenantId, from = sampleApp.origin) =>
    receiveConnectedAppMessage(
      { origin: from, source: frame, data: { openams: 1, type: "token.request", requestId: "demo" } } as MessageEvent,
      { source: frame, app, signal: controller.signal, tenantId, handoffEmail: email,
        actions: { onOpenAccount() {}, onToast() {}, onSignInRequired: (href) => redirects.push(href) } },
    );

  await launch();
  assert.deepEqual(redirects, ["/?entry=directory#tenant=fixture-first"]);
  assert.equal(replies.length, 0);
  const resume = appEntryFromUrl(origin + redirects[0], 100);
  assert.deepEqual(resume?.entry, { appId: "directory", tenantHint: first.tenantId, savedAt: 100 });
  await launch(sampleApp, "invalid#hint");
  await launch({ ...sampleApp, entryLinks: undefined });
  assert.deepEqual(redirects.slice(1), ["/?entry=directory", "/"]);

  for (status of [403, 409, 503]) await launch();
  assert.equal(replies.length, 3);
  assert.equal(redirects.length, 3);
  status = 401;
  await launch(sampleApp, first.tenantId, "https://other.example");
  const pending = launch();
  controller.abort();
  await pending;
  assert.equal(redirects.length, 3);
  assert.equal(replies.length, 3);
  assert.equal(request.mock.callCount(), 7);
});
