import assert from "node:assert/strict";
import { test } from "node:test";
import { office } from "./support/agency.mjs";

test("planning is independent of binding and unique per account and expiration", async (t) => {
  const f = await office(t);
  const account = await f.account();
  const data = {
    accountId: account.id,
    expirationDate: "2027-07-01",
    nextAction: "Request terms",
    ownerId: "member-1",
    dueDate: "2027-05-02",
    markets: [
      {
        carrier: "Fixture Market",
        access: "Direct",
        status: "quoted",
        premiumCents: 100000,
        followUp: "Confirm deductible",
        followUpDate: null,
        declineReason: "",
      },
    ],
    items: [{ title: "Schedule", from: "client", received: false }],
  };
  const [sheet] = await f.run("renewalsheets", "create", data);
  assert.deepEqual(sheet.data.markets, data.markets);
  assert.deepEqual(await f.list("renewals"), []);
  assert.deepEqual(await f.list("policies"), []);
  await assert.rejects(f.run("renewalsheets", "create", data));
  await assert.rejects(
    f.run("renewalsheets", "update", { ownerId: "missing" }, sheet),
    { code: "invalid_owner" },
  );
  await assert.rejects(
    f.run("renewalsheets", "update", { expirationDate: "2027-10-01" }, sheet),
  );
  await assert.rejects(
    f.run("renewalsheets", "update", { nextAction: "Other" }, sheet, "books-1"),
  );
  await f.run("renewalsheets", "update", { nextAction: "Check quotes" }, sheet);
  await assert.rejects(
    f.run("renewalsheets", "update", { nextAction: "Stale edit" }, sheet),
    { code: "stale_record" },
  );
  assert.equal((await f.get(sheet)).data.nextAction, "Check quotes");
  const note = {
    accountId: account.id,
    body: "Called about terms",
    renewalDate: data.expirationDate,
    occurredAt: "2027-05-01T12:00:00Z",
    category: "call",
  };
  await assert.rejects(
    f.run("notes", "create", { ...note, documentIds: ["missing"] }),
  );
  const [saved] = await f.run("notes", "create", note);
  assert.equal(saved.data.renewalDate, data.expirationDate);
});
