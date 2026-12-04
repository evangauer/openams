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
  listingEntryFromUrl, markListingLanded, sendListingContext,
} from "../src/features/agency/listing-entry";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { createAgency, enterListing, ListingConnectionChoice, needsListingChoice } =
  await import("../src/features/agency/hosted-identity");

const origin = "https://workspace.example";
const email = "owner@example.test";
const agencyName = "Second Fixture Agency";
const handoff = "opaque-fixture";
const fragment = `${origin}/?entry=listing#handoff=${handoff}&email=owner%40example.test&agency=Second+Fixture+Agency`;
const listing = parseConnectedApps(JSON.stringify([{
  id: "listing", label: "Sample Listing", url: "https://listing.example/start", availableWithoutPlan: true,
}]), origin, false)[0]!;
const first = { tenantId: "fixture-first", agencyName: "First Fixture Agency", role: "admin" as const, name: "Fixture owner", active: true };
const second = { ...first, tenantId: "fixture-second", agencyName };
const me: IdentityMe = {
  uid: "fixture-owner", email, setupAvailable: true, signup: "open",
  membership: first, memberships: [{ ...first, access: { state: "active", message: null } }],
  access: { state: "active", message: null }, pendingInvitations: [], freeAppIds: [listing.id],
};

function capture() {
  const store = new Map<string, string>();
  const location = { href: fragment };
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
  captureListingEntry();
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
  captureListingEntry();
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
  assert.match(choice, /Create &quot;Second Fixture Agency&quot;/);
  assert.match(choice, /Or link to an existing agency/);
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
