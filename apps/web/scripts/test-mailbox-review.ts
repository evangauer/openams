// Reviewing incoming mail: one bar of buttons outside the forms, so it stays in view however
// long the message is, and what filing and dismissing send. Fictional mail.
import assert from "node:assert/strict";
import { choose, click, dom, get, getAll, mount, settle, type } from "./dom";
import "./screens";
import { createElement } from "react";
import { AmsAccountSchema, type AmsIncomingMessage, type AmsRecord } from "@openams/contracts";
import type { AgencySession, Book } from "../src/features/agency/model";

const bakery = {
  kind: "accounts", id: "account-1", version: "v4", revision: 4, archivedAt: null,
  data: AmsAccountSchema.parse({ name: "Fixture Bakery", status: "active" }),
} as unknown as AmsRecord;
const mail = (id: string, more: Partial<AmsIncomingMessage> = {}) => ({
  id, revision: 3, connectionId: "box", status: "review", subject: `Offer ${id}`, from: "Fixture Mutual", to: "office@example.test",
  receivedAt: "2026-12-01T15:00:00.000Z", queuedAt: "2026-12-01T15:00:00.000Z", body: "Terms attached. ".repeat(200),
  bodyTruncated: false, attachmentCount: 1, originalAvailable: true, direction: "inbound",
  accountId: null, policyId: null, correspondenceId: null, reviewReason: null, error: null, ...more,
}) as unknown as AmsIncomingMessage;
const inbox = [mail("one"), mail("two"), mail("three", { status: "error", originalAvailable: false })];
const sent: [string, unknown][] = [];
const lists: string[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const path = url.replace("/api/agency/mailboxes", "");
  if (path.includes("status=")) lists.push(new URLSearchParams(path.split("?")[1]).get("status")!);
  if (!init?.body) return Response.json(path ? { items: inbox, nextCursor: null } : { items: [], providers: [], syncMode: "manual", nextCursor: null, attention: [] });
  const [, , id, action] = path.split("/");
  sent.push([`${id}/${action}`, JSON.parse(String(init.body))]);
  const status = action === "file" ? "filed" : action === "dismiss" ? "dismissed" : "review";
  return Response.json(mail(id!, { status, revision: 4 }));
}) as typeof fetch;
const session = {
  actor: { userId: "me", tenantId: "agency", role: "admin" }, mailboxReviewEnabled: true, writableKinds: ["correspondence"],
} as unknown as AgencySession;

const { MailboxInbox } = await import("../src/features/agency/mailbox-inbox");
const { KeptLists } = await import("../src/features/agency/list-filters");
const kept = new Map<string, unknown>();
const show = () => mount(createElement(KeptLists, { value: kept }, createElement(MailboxInbox, {
  session, book: { accounts: [bakery], policies: [] } as unknown as Book, refreshBook() {}, openAccount() {},
})));
const { container, unmount } = await show();
await settle();
const window = () => get(container, "[role='dialog']");
const open = async (subject: string) => {
  await click(getAll(container, ".mailbox-message-row").find((row) => row.querySelector("strong")!.textContent === subject)!);
  await settle();
};
const bar = () => {
  const [found, ...more] = getAll(window(), ".agency-form-footer");
  assert.ok(found && !more.length, "one bar of buttons");
  assert.equal(found.parentElement, window(), "the bar belongs to the window, not to a form further down");
  return found.querySelectorAll("button").map((button) => button.textContent + (button.disabled ? " (off)" : ""));
};

await open("Offer one");
assert.deepEqual(bar(), ["Dismiss message", "File to account (off)"]);
await click(get(window(), "[id='incoming-account']"));
await click(getAll(dom.body, "[role='option']").find((option) => option.textContent.includes("Fixture Bakery"))!);
await click(get(window(), "input[type='checkbox']"));
assert.deepEqual(bar(), ["Dismiss message", "File to account"]);
await click(get(window(), "button", "File to account"));
await settle();
assert.deepEqual(sent.splice(0), [["one/file", {
  expectedRevision: 3, accountId: "account-1", expectedVersion: "v4", policyId: null, direction: "inbound", shareWithAgency: true,
}]]);
assert.equal(getAll(window(), ".agency-form-footer").length, 0);
await click(get(window(), "[aria-label='Close']"));

// Dismissing asks why first, and can be taken back.
await open("Offer two");
await click(get(window(), "button", "Dismiss message"));
assert.deepEqual(bar(), ["Keep message", "Dismiss message (off)"]);
await click(get(window(), "button", "Keep message"));
assert.deepEqual(bar(), ["Dismiss message", "File to account (off)"]);
await click(get(window(), "button", "Dismiss message"));
const reason = get(window(), "textarea");
reason.focus();
await type("Not ours");
assert.deepEqual(bar(), ["Keep message", "Dismiss message"]);
await click(get(window(), "button", "Dismiss message"));
await settle();
assert.deepEqual(sent.splice(0), [["two/dismiss", { expectedRevision: 3, reason: "Not ours" }]]);
assert.deepEqual(bar(), ["Return to review"]);
await click(get(window(), "[aria-label='Close']"));

// One that could not be read is tried again, or dismissed.
await open("Offer three");
assert.deepEqual(bar(), ["Dismiss message", "Retry import"]);
await click(get(window(), "button", "Retry import"));
await settle();
assert.deepEqual(sent.splice(0), [["three/retry", { expectedRevision: 3 }]]);
await click(get(window(), "[aria-label='Close']"));

// The list is as it was left after a trip to another page.
assert.equal(lists.at(-1), "review");
await choose(getAll(container, "select").find((list) => list.textContent.includes("Dismissed"))!, "dismissed");
await settle();
assert.equal(lists.at(-1), "dismissed");
await unmount();
lists.length = 0;
const again = await show();
await settle();
assert.deepEqual([...new Set(lists)], ["dismissed"]);
await again.unmount();
console.log("Mail review: one bar of buttons in view, filing and dismissing, and a list that stays as it was");
