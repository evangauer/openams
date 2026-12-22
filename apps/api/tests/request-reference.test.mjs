import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setup } from "./support/submission-fixture.mjs";
import { validationField } from "../dist/request-reference.js";

test("a refused save has a safe reference, correction succeeds and retry is idempotent", async (t) => {
  const fixture = await setup(t);
  const log = t.mock.method(console, "warn", () => {});
  const command = {
    id: randomUUID(), kind: "policies", action: "create",
    data: {
      accountId: fixture.account.id, number: "FIXTURE-POLICY", line: "Commercial property",
      carrier: "Sample company", premiumCents: 24000,
      effectiveDate: "2026-11-31", expirationDate: "2027-12-01",
    },
  };
  const send = async () => {
    const response = await fetch(fixture.url + "commands", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Request-Id": "supplied-by-caller" },
      body: JSON.stringify(command),
    });
    const reference = response.headers.get("x-request-id");
    assert.match(reference, /^[0-9a-f-]{36}$/);
    return { status: response.status, reference, result: await response.json() };
  };
  const refused = await send();
  assert.equal(refused.status, 400);
  assert.equal(refused.result.field, "effectiveDate");
  const entry = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.deepEqual(entry, {
    event: "request_failed", operation: "command", status: 400,
    code: "invalid_request", field: "effectiveDate", kind: "policies", action: "create",
    requestId: refused.reference, durationMs: entry.durationMs,
  });
  assert.ok(Number.isInteger(entry.durationMs) && entry.durationMs >= 0);
  assert.notEqual(entry.requestId, command.id);
  command.data.effectiveDate = "2026-12-01";
  const saved = await send();
  assert.equal(saved.status, 200);
  const retry = await send();
  assert.equal(retry.result.replayed, true);
  assert.equal(retry.result.records[0].id, saved.result.records[0].id);
  assert.equal(new Set([refused.reference, saved.reference, retry.reference]).size, 3);
  assert.equal(log.mock.callCount(), 1);
});

test("validation paths and request data cannot introduce arbitrary diagnostic fields", async (t) => {
  assert.equal(validationField(["fixture@example.test", "name"]), undefined);
  assert.equal(validationField([3, "phone"]), undefined);
  const fixture = await setup(t);
  const log = t.mock.method(console, "warn", () => {});
  await fixture.post("commands", { id: "not-a-uuid", kind: "sensitive-content" }, 400);
  await fixture.post("import/apply", { input: { kind: "sensitive-content" } }, 400);
  assert.equal(log.mock.callCount(), 2);
  for (const call of log.mock.calls) {
    assert.doesNotMatch(call.arguments[0], /sensitive-content|not-a-uuid|fixture|email|token|message/);
    assert.equal(JSON.parse(call.arguments[0]).kind, undefined);
  }
});

test("validation with bad rows carries counts even when the HTTP request succeeded", async (t) => {
  const f = await setup(t);
  const log = t.mock.method(console, "warn", () => {});
  const plan = await f.post("import/validate", {
    source: "Sample import", kind: "accounts", rows: [
      { name: "Example One", externalId: "A1" }, { name: "Example Two", externalId: "A1" },
    ],
  }, 200, { role: "admin" });
  assert.equal(plan.errors, 1);
  const [message] = log.mock.calls[0].arguments;
  assert.doesNotMatch(message, /A1|Sample import|Example One|Example Two|duplicate/i);
  assert.deepEqual(JSON.parse(message).rows, { ready: 1, existing: 0, errors: 1 });
  assert.equal(JSON.parse(message).code, "import_invalid");
});
