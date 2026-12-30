// Team chat's failure rules: what each refusal means, how long to wait before trying
// again, and what an undelivered message honestly says. Then how Back leaves it on a phone.
import assert from "node:assert/strict";
import { click, get, getAll, goBack, goForward, mount, press, settle } from "./dom";
import "./screens";
import { act, createElement } from "react";
import { AgencyRequestError, type AgencySession } from "../src/features/agency/model";
import {
  CONVERSATION_MAX_MS,
  CONVERSATION_POLL_MS,
  PULSE_MAX_MS,
  PULSE_VISIBLE_MS,
  chatFailure,
  conversationInterval,
  retryDelay,
  undeliveredLabel,
} from "../src/features/agency/team-chat-model";

const refusal = (status: number, code = "request_failed", message = "Refused.") =>
  new AgencyRequestError(status, code, message);

// An ended session pauses chat; the workspace explains and resumes it.
assert.equal(chatFailure(refusal(401, "unauthorized")), "paused");
assert.equal(chatFailure(refusal(403, "membership_inactive")), "paused");
assert.equal(chatFailure(refusal(403, "agency_required")), "paused");
// Refused for good: retrying the same request can't help.
assert.equal(chatFailure(refusal(404, "not_found")), "rejected");
assert.equal(chatFailure(refusal(403, "chat_members_only")), "rejected");
assert.equal(chatFailure(refusal(400, "invalid_request")), "rejected");
assert.equal(chatFailure(refusal(409, "chat_id_reused")), "rejected");
// The service or the network: try again later.
for (const status of [408, 429, 500, 502, 503])
  assert.equal(chatFailure(refusal(status)), "offline", String(status));
assert.equal(chatFailure(new TypeError("Failed to fetch")), "offline");
assert.equal(chatFailure(new DOMException("aborted", "AbortError")), "offline");

// Backoff: the usual interval when healthy, doubling per failure, capped.
assert.equal(retryDelay(CONVERSATION_POLL_MS, 0, CONVERSATION_MAX_MS), 3_000);
assert.deepEqual(
  [1, 2, 3, 4, 5, 50].map((n) => retryDelay(CONVERSATION_POLL_MS, n, CONVERSATION_MAX_MS)),
  [6_000, 12_000, 24_000, 30_000, 30_000, 30_000],
);
assert.deepEqual(
  [0, 1, 2, 3, 4].map((n) => retryDelay(PULSE_VISIBLE_MS, n, PULSE_MAX_MS)),
  [15_000, 30_000, 60_000, 120_000, 120_000],
);
assert.equal(retryDelay(3_000, 10_000, 30_000), 30_000, "huge failure counts don't overflow");

// A quiet conversation is checked less often; an active one every 3 seconds.
assert.deepEqual(
  [0, 60_000, 119_999, 120_000, 599_999, 600_000, 3_600_000].map(conversationInterval),
  [3_000, 3_000, 3_000, 6_000, 6_000, 10_000, 10_000],
);

// Only a refusal says "not sent"; no answer means it may have been saved.
assert.equal(undeliveredLabel("offline"), "Delivery unconfirmed.");
assert.equal(undeliveredLabel("paused"), "Not sent: you're signed out.");
assert.equal(undeliveredLabel("rejected", "Teammate not found."), "Not sent: Teammate not found.");
assert.equal(undeliveredLabel("rejected", "Teammate not found"), "Not sent: Teammate not found.");
assert.equal(undeliveredLabel("rejected"), "Not sent: the message was refused.");

// On a phone it covers the page. Back leaves a conversation, then the list of them, and Forward
// closes both. On a wide screen it stands beside the page, which Back leaves.
const session = {
  chatEnabled: true, workspaceName: "Fixture Agency",
  actor: { userId: "me", tenantId: "agency", role: "admin", name: "Riley Fixture" },
  members: [
    { id: "me", name: "Riley Fixture", role: "admin", active: true },
    { id: "other", name: "Jordan Example", role: "member", active: true },
  ],
} as unknown as AgencySession;
globalThis.fetch = (async (url: string) =>
  Response.json(url.endsWith("pulse") ? { now: new Date().toISOString(), seen: {}, threads: [] } : { messages: [], read: 0 })) as typeof fetch;
const { visit } = await import("../src/components/ui/back");
const { TeamChatProvider, useTeamChat } = await import("../src/features/agency/team-chat");
const Page = () => createElement("button", { onClick: useTeamChat()!.toggle }, "Chat");
for (const [initial, phone, first] of [
  [true, true], [false, false], [false, true], [true, false], [false, true, true],
]) {
  const listeners = new Set<() => void>();
  const screen = {
    matches: initial,
    addEventListener: (type: string, fn: () => void) => { if (type === "change") listeners.add(fn); },
    removeEventListener: (type: string, fn: () => void) => { if (type === "change") listeners.delete(fn); },
  };
  Object.assign(globalThis, { matchMedia: () => screen });
  const { container, unmount } = await mount(createElement(TeamChatProvider, { session, children: createElement(Page) }));
  const shown = () => getAll(container, "[id='team-chat-title']").map((title) => title.textContent);
  const open = async () => {
    await click(get(container, "button", "Chat"));
    await click(getAll(container, "button").find((button) => button.textContent.includes("Jordan Example"))!);
    await settle();
    assert.deepEqual(shown(), ["Jordan Example"]);
  };
  const go = async (address: string) => {
    await press("Tab");
    visit(address);
  };
  history.replaceState({}, "", first ? "#tasks" : "#home");
  if (!first) await go("#tasks");
  await open();
  // Rotate long after the click that opened chat. Back should follow the current layout
  // without trying to push a history entry on the resize.
  const now = Date.now;
  const length = history.length;
  try {
    Date.now = () => now() + 60_000;
    if (initial !== phone) await act(async () => {
      screen.matches = phone;
      for (const changed of [...listeners]) changed();
    });
    assert.equal(history.length, length);
    await goBack();
  } finally {
    Date.now = now;
  }
  assert.deepEqual([shown(), location.hash], phone ? [["Team chat"], "#tasks"] : [["Jordan Example"], "#home"]);
  if (phone) {
    await goBack();
    assert.deepEqual([shown(), location.hash], [[], "#tasks"]);
    await open();
    await click(get(container, "[aria-label='Close team chat']"));
    await go("#next");
    await goBack();
    await open();
    await goForward();
    assert.deepEqual([shown(), location.hash], [[], "#next"]);
  } else {
    // Interacting with a sidebar after Back must leave Forward available.
    await click(get(container, "[aria-label='Close team chat']"));
    await goForward();
    assert.deepEqual([shown(), location.hash], [[], "#tasks"]);
  }
  await unmount();
  assert.equal(listeners.size, 0);
}

console.log("Team chat: failures classified, backoff capped, undelivered messages labelled honestly, and Back leaves it on a phone.");
