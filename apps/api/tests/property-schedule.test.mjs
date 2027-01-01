import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { itemDetails, itemLine } from "@openams/contracts";
import { setup } from "./support/submission-fixture.mjs";

test("rent roll updates stay versioned and out of shared policy facts", async (t) => {
  const f = await setup(t);
  const building = await f.command("exposures", {
    accountId: f.account.id,
    kind: "building",
    name: "Warehouse A",
    values: { buildingValue: 100000, construction: "Masonry" },
  });
  const row = { unit: "A", use: "commercial", tenant: "Example Tenant", monthlyRentCents: 123456 };
  const patch = { buildingSchedule: { units: 1, rentRoll: [row] } };
  const saved = await f.command("exposures", patch, building);
  assert.equal(saved.version === building.version, false);
  assert.deepEqual(saved.data.buildingSchedule, patch.buildingSchedule);
  assert.doesNotMatch(
    JSON.stringify([itemDetails(saved), itemLine(saved)]),
    /Example Tenant|123456/,
  );
  await f.command("exposures", patch, building, 409);
  await f.command("exposures", { kind: "vehicle" }, saved, 400);
  await f.command(
    "exposures",
    { buildingSchedule: { rentRoll: [row, { ...row, unit: " a " }] } },
    saved,
    400,
  );
  await f.post(
    "commands",
    {
      id: randomUUID(),
      kind: "exposures",
      action: "update",
      recordId: saved.id,
      expectedVersion: saved.version,
      data: patch,
    },
    403,
    { role: "viewer" },
  );
  const updated = await f.command("exposures", { description: "Revised facts" }, saved);
  assert.deepEqual(updated.data.buildingSchedule, patch.buildingSchedule);
  assert.deepEqual(updated.data.values, building.data.values);
  const removed = await f.command("exposures", { buildingSchedule: null }, updated);
  assert.equal(removed.data.buildingSchedule, null);
});
