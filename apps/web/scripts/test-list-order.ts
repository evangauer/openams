import assert from "node:assert/strict";
import { inListOrder, listDate } from "../src/features/agency/list-order";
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
