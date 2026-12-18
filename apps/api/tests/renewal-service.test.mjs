import test from "node:test";
import assert from "node:assert/strict";
import { renewalService } from "../dist/renewal-service.js";

test("delegated access is limited to one active manager and renewal operations", async () => {
  const manager = {
    id: "member",
    active: true,
    name: "Example",
    email: "example@example.test",
    role: "manager",
  };
  let users = [manager],
    allowed = true;
  const middleware = renewalService({
    members: async () => users,
    permitted: async () => allowed,
    repository: () => ({ get: async () => null }),
  });
  async function run(name = "whoami", args = {}) {
    let ok = false;
    const req = {
      get: (key) =>
        key === "x-renewal-agency" ? "tenant" : "example@example.test",
      body: { method: "tools/call", params: { name, arguments: args } },
    };
    const res = { locals: {}, status: () => ({ json: () => {} }) };
    await middleware(req, res, () => {
      ok = true;
    });
    if (ok) assert.equal(res.locals.amsActor.tenantId, "tenant");
    return ok;
  }
  assert.equal(await run(), true);
  assert.equal(await run("create_record", { kind: "tasks" }), false);
  assert.equal(
    await run("record_action", {
      kind: "tasks",
      action: "task.complete",
      id: "unknown",
    }),
    false,
  );
  assert.equal(
    await run("get_record", { kind: "documents", id: "unselected" }),
    false,
  );
  assert.equal(await run("list_records", { kind: "accounts" }), true);
  users = [manager, manager];
  assert.equal(await run(), false);
  users = [{ ...manager, active: false }];
  assert.equal(await run(), false);
  users = [{ ...manager, role: "member" }];
  assert.equal(await run(), false);
  users = [manager];
  allowed = false;
  assert.equal(await run(), false);
});
