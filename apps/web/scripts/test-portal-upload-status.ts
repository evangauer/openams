import assert from "node:assert/strict";
import { refusedBecause } from "../src/features/portal/upload-status";

const rejected = (reason?: "encrypted" | "limits") => ({
  state: "rejected" as const,
  reason,
});
// Each reader is told what would fix it.
assert.equal(
  refusedBecause(rejected("encrypted"), "client"),
  "It’s password-protected, so it couldn’t be checked. Send a copy without the password.",
);
assert.equal(
  refusedBecause(rejected("encrypted"), "team"),
  "It’s password-protected, so it couldn’t be checked. Ask for a copy without the password.",
);
assert.match(refusedBecause(rejected("limits"), "client"), /Send it as smaller files\.$/);
assert.match(refusedBecause(rejected("limits"), "team"), /Ask for it as smaller files\.$/);
// A file with a virus, one still waiting, and a reason this version doesn't know keep the
// usual words.
assert.equal(refusedBecause(rejected(), "client"), "");
for (const state of ["queued", "failed", "published"] as const)
  assert.equal(refusedBecause({ state, reason: "encrypted" }, "client"), "");
assert.equal(
  refusedBecause({ state: "rejected", reason: "other" as "limits" }, "team"),
  "",
);
console.log("A refused file says what would fix it only when something would.");
