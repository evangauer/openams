import assert from "node:assert/strict";
import { mount, settle } from "./dom";
import { createElement } from "react";
import { AMS_DATA_SCHEMAS } from "@openams/contracts";
import { historyKey, readAccountHistory, withHistory } from "../src/features/agency/history";
import { historyFilters, readSome, useMentions } from "../src/features/agency/history-list";
import { groupAccountBook, matchingAccountIds } from "../src/features/agency/account-model";
import {
  HISTORY,
  readBook,
  type AgencySession,
  type AmsKind,
  type AmsRecord,
  type Book,
} from "../src/features/agency/model";

function record<K extends AmsKind>(kind: K, id: string, data: unknown, revision = 1): AmsRecord<K> {
  return {
    id, kind, revision, archivedAt: null, version: "a".repeat(64),
    createdAt: "2026-11-12T00:00:00Z", updatedAt: "2026-11-12T00:00:00Z",
    createdBy: "fictional-admin", updatedBy: "fictional-admin",
    data: data as AmsRecord<K>["data"],
  };
}
const account = (id: string, extra = {}) =>
  record("accounts", id, { ...AMS_DATA_SCHEMAS.accounts.parse({ name: `Fictional ${id}` }), ...extra });
const note = (id: string, accountId: string, body: string, revision = 1) =>
  record("notes", id, { accountId, policyId: null, body, category: "note", occurredAt: "2026-11-12T00:00:00Z", importOrigin: null }, revision);

const kinds: AmsKind[] = ["accounts", "tasks", "renewals", "notes", "correspondence", "documents", "reminders", "marketactivities"];
const session = { readableKinds: kinds } as AgencySession;
const signal = () => new AbortController().signal;
const original = globalThis.fetch;
const asked: URL[] = [];
const serve = (answer: (url: URL, kind: string) => unknown) => {
  asked.length = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://fictional.example.test");
    asked.push(url);
    return Response.json(answer(url, url.pathname.split("/").at(-1)!));
  };
};
const empty = { items: [], nextCursor: null };
try {
  // Working records have no ceiling; history is never read as a whole.
  const tasks = Array.from({ length: 12_000 }, (_, n) => record("tasks", `t${n}`, { accountId: null, title: `Task ${n}` }));
  const file = (id: string) => record("documents", id, { accountId: "a", name: `${id}.pdf` });
  serve((url, kind) => {
    if (kind === "accounts") return { items: [account("a")], nextCursor: null };
    if (kind === "renewals")
      return { items: ["f1", "f1", "f2"].map((id, n) => record("renewals", `r${n}`, { accountId: "a", premiumReview: { offers: [{ document: { id } }, {}] } })), nextCursor: null };
    if (kind === "documents") return { items: url.searchParams.get("ids")!.split(",").map(file), nextCursor: null };
    if (kind === "tasks") {
      const start = Number(url.searchParams.get("cursor") || 0);
      return { items: tasks.slice(start, start + 500), nextCursor: start + 500 < tasks.length ? String(start + 500) : null };
    }
    throw new Error(`The whole agency's ${kind} were requested.`);
  });
  const book = await readBook(session, signal());
  assert.equal(book.tasks?.length, 12_000);
  assert.deepEqual(book.notes, []);
  assert.deepEqual(book.documents?.map((d) => d.id), ["f1", "f2"], "files that renewal offers rely on");
  assert.equal(book[HISTORY], undefined);

  // One account's history: every page, for the kinds this person can read.
  serve((url, kind) => {
    assert.equal(url.searchParams.get("accountId"), "a");
    if (kind !== "notes") return empty;
    return url.searchParams.get("cursor")
      ? { items: [note("n2", "a", "second")], nextCursor: null }
      : { items: [note("n1", "a", "first")], nextCursor: "next" };
  });
  const loaded = await readAccountHistory({ readableKinds: ["accounts", "notes", "reminders", "marketactivities"] }, "a", signal());
  assert.deepEqual(loaded.map(([kind, rows]) => [kind, rows.length]), [["notes", 2], ["reminders", 0]]);

  // A save made while it was loading is not undone by the older copy.
  const key = historyKey(book, "a");
  const edited = note("n1", "a", "edited since", 2);
  const ready = withHistory({ ...book, notes: [edited] }, key, loaded);
  assert.deepEqual(ready.notes?.map((r) => (r as AmsRecord<"notes">).data.body), ["edited since", "second"]);
  assert.ok(ready[HISTORY]?.has(key));
  assert.ok(!Object.values(ready).flat().some((row) => !row?.id), "bookkeeping is not a record");

  // Merging another account in makes the loaded history incomplete again.
  const merged: Book = {
    ...ready,
    accounts: [account("a", { consolidatedAccountIds: ["b"] }), account("b", { consolidation: { targetId: "a" } })],
  };
  assert.ok(!ready[HISTORY]?.has(historyKey(merged, "a")));
  assert.equal(historyKey(merged, "b"), historyKey(merged, "a"));

  // The directory never treats the loaded accounts' notes as everyone's.
  assert.equal(groupAccountBook(ready, kinds).get("a")?.notes, undefined);
  assert.equal(matchingAccountIds(ready, "second", kinds).size, 0);

  // Lists keep going through sparse pages, and say when there is more.
  serve((url) => {
    const at = Number(url.searchParams.get("cursor") || 0);
    return { items: at === 2 ? [note("n9", "a", "found")] : [], nextCursor: at < 5 ? String(at + 1) : null, ...(at === 0 ? { unordered: true } : {}) };
  });
  const some = await readSome("notes", historyFilters("found", "all"), 1, null, signal());
  assert.deepEqual([some.items.length, some.cursor, some.unordered], [1, "3", true]);
  assert.equal(asked[0].searchParams.get("search"), "found");
  assert.equal(asked[0].searchParams.get("order"), "recent");
  const rest = await readSome("notes", historyFilters("found", "all"), 50, some.cursor, signal());
  assert.deepEqual([rest.items.length, rest.cursor], [0, null]);
  assert.deepEqual(historyFilters("", "archived"), { order: "recent", includeArchived: "only" });
  assert.deepEqual(historyFilters("", "ready"), { order: "recent", status: "ready" });

  // An account is also found by what its notes say. The first page can hold only records that
  // looked like a match, so the search goes on to the next.
  serve((url) => url.searchParams.get("cursor") ? { items: [note("old", "a", "Ref SSE-501-7865")], nextCursor: null } : { items: [], nextCursor: "next" });
  const Mentions = () => createElement("p", null, [...(useMentions("SSE5017865", ["notes"])?.ids ?? [])].join());
  const { container, unmount } = await mount(createElement(Mentions));
  await settle(320);
  assert.equal(container.textContent, "a");
  await unmount();
} finally {
  globalThis.fetch = original;
}
console.log("PASS large book: working records load past 10,000, history loads per account or per page, and partial history is never counted.");
