import assert from "node:assert/strict";
import { inListOrder, listDate, workDue } from "../src/features/agency/list-order";
import type { AmsKind, AmsRecord } from "../src/features/agency/model";

const record = (kind: AmsKind, id: string, data: Record<string, unknown>, updatedAt = "2026-11-12T00:00:00Z") =>
  ({ id, kind, revision: 1, archivedAt: null, version: "a".repeat(64), createdAt: updatedAt, updatedAt, createdBy: "a", updatedBy: "a", data }) as unknown as AmsRecord;
const order = (rows: AmsRecord[]) =>
  inListOrder(rows, ({ data }) => String((data as { status?: string }).status ?? (data as { stage?: string }).stage ?? "")).map((r) => r.id);

// Work: soonest first, then what is finished, latest first.
const renewal = (id: string, expirationDate: string, stage = "review") => record("renewals", id, { title: "Renewal review", expirationDate, stage });
assert.deepEqual(
  order([renewal("mar", "2027-03-09"), renewal("done-jan", "2027-01-02", "renewed"), renewal("jan", "2027-01-19"), renewal("done-feb", "2027-02-02", "lost"), renewal("feb", "2027-02-08", "marketing")]),
  ["jan", "feb", "mar", "done-feb", "done-jan"],
);
const task = (id: string, dueDate: string, status = "open", title = id) => record("tasks", id, { title, dueDate, status });
assert.deepEqual(order([task("b", "2027-01-07"), task("late", "2026-12-01"), task("old", "2026-01-01", "done"), task("a", "2027-01-07", "waiting")]), ["late", "a", "b", "old"]);
const policy = (id: string, expirationDate: string, status = "active") => record("policies", id, { number: id, expirationDate, status });
assert.deepEqual(order([policy("ended", "2026-01-01", "expired"), policy("next-year", "2028-01-01"), policy("soon", "2027-01-11")]), ["soon", "next-year", "ended"]);

// A claim is due when its next follow-up is. With no date set it sorts by the loss.
const claim = (id: string, followUpDate: string | null, status = "open", dateOfLoss = "2026-11-20") =>
  record("claims", id, { description: id, followUpDate, status, dateOfLoss });
assert.deepEqual(
  order([claim("closed", "2026-10-01", "closed"), claim("next", "2027-01-05"), claim("undated", null), claim("late", "2026-11-02")]),
  ["late", "undated", "next", "closed"],
);
assert.equal(listDate(claim("next", "2027-01-05")), "2027-01-05");
assert.equal(listDate(claim("closed", "2026-10-01", "closed")), "2026-11-20");

// Only open work is due. The lists mark it late by this day.
assert.equal(workDue(task("open", "2026-12-01")), "2026-12-01");
assert.equal(workDue(record("services", "s", { title: "s", dueDate: "2026-12-02", status: "waiting" })), "2026-12-02");
assert.equal(workDue(claim("next", "2027-01-05", "reopened")), "2027-01-05");
for (const finished of [
  task("done", "2026-12-01", "done"),
  record("services", "s", { title: "s", dueDate: "2026-12-02", status: "completed" }),
  claim("closed", "2027-01-05", "closed"),
  claim("undated", null),
  { ...task("removed", "2026-12-01"), archivedAt: "2026-12-02T00:00:00Z" },
  policy("ended", "2026-01-01"),
])
  assert.equal(workDue(finished as AmsRecord), null, finished.id);

// Names read the way a person counts.
const account = (id: string, name: string) => record("accounts", id, { name, status: "active" });
assert.deepEqual(order([account("3", "Cedar Print 10"), account("1", "birch Dental"), account("2", "Cedar Print 9")]), ["1", "2", "3"]);

// Anything else: newest first, by the date the list shows.
const statement = (id: string, statementDate: string) => record("statements", id, { reference: id, statementDate, status: "posted" });
assert.deepEqual(order([statement("nov", "2026-11-30"), statement("dec", "2026-12-15"), statement("oct", "2026-10-31")]), ["dec", "nov", "oct"]);
assert.equal(listDate(record("contacts", "c", { name: "Robin" }, "2026-12-01T00:00:00Z")), "2026-12-01T00:00:00Z");
assert.equal(listDate(record("notes", "n", { body: "x", occurredAt: "2025-05-05T00:00:00Z" })), "2025-05-05T00:00:00Z");

const rows = [task("b", "2027-01-07"), task("a", "2027-01-01")];
order(rows);
assert.deepEqual(rows.map((r) => r.id), ["b", "a"], "the book itself stays as it was read");
const many = Array.from({ length: 10_000 }, (_, n) => account(String(n), `Fictional Client ${(n * 7919) % 10_000}`));
const started = performance.now();
assert.equal(order(many).length, 10_000);
assert.ok(performance.now() - started < 1_000, "ten thousand accounts sort without a pause");
assert.deepEqual(order([]), []);
console.log("Lists open in a useful order.");
