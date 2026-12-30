// The sample client in the local evaluation. Its records are topped up at every start, on
// whatever day that is and whatever someone has done with them since.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LocalAmsFiles } from "../dist/files.js";
import { LocalAmsDemo } from "../dist/local-demo.js";
import { seedPortalDemo } from "../dist/portal-demo.js";
import { PortalStore } from "../dist/portal-store.js";
import { AmsService } from "../dist/service.js";
import { SqliteAmsRepository } from "../dist/sqlite-repository.js";

const DAY = 86_400_000;
const members = ["admin", "manager", "member", "accountant", "viewer"].map((role) => ({
  id: `local_${role}`,
  role,
  name: `Sample ${role}`,
  email: `${role}@example.test`,
  active: true,
}));

test("sample records are added once, and never where they no longer fit", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ams-portal-demo-"));
  const repository = new SqliteAmsRepository(join(dir, "agency.sqlite"));
  t.after(async () => {
    repository.close();
    await rm(dir, { recursive: true, force: true });
  });
  const files = new LocalAmsFiles(join(dir, "files"));
  const demo = new LocalAmsDemo(dir, repository, files, members);
  await demo.load();
  await demo.start({ commandId: randomUUID(), restart: false, expectedTenantId: null });
  const info = demo.info();
  const seed = (from = repository) =>
    seedPortalDemo(new PortalStore(repository), from, files, info, members);
  const samples = async (kind) =>
    (
      await repository.list(info.tenantId, kind, {
        accountId: info.accountId,
        limit: 200,
        includeArchived: "true",
      })
    ).items;
  await seed();
  const certificates = await samples("certificates");
  assert.deepEqual(
    certificates.map(({ data }) => [data.holderName, data.status]).sort(),
    [
      ["Cedar Point Property Group LLC", "issued"],
      ["Riverbend Commons LLC", "issued"],
    ],
  );
  const policies = await samples("policies");
  await seed();
  assert.equal((await samples("certificates")).length, certificates.length);
  assert.equal((await samples("policies")).length, policies.length);

  /** As an older evaluation looks, from before some of these samples were part of it. */
  const older = (missing) =>
    new Proxy(repository, {
      get: (target, key) =>
        key === "list"
          ? async (tenant, kind, options) => ({
              ...(await target.list(tenant, kind, options)),
              ...(kind === missing ? { items: [] } : {}),
            })
          : typeof target[key] === "function"
            ? target[key].bind(target)
            : target[key],
    });
  const unchanged = async () => {
    assert.equal((await samples("certificates")).length, certificates.length);
    assert.equal((await samples("policies")).length, policies.length);
  };
  // Opened again after more than a year, when every sample policy has ended.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 500 * DAY });
  await seed(older("certificates"));
  await unchanged();
  t.mock.timers.reset();

  const account = await repository.get(info.tenantId, "accounts", info.accountId);
  await new AmsService({ repository, members: async () => members }).execute(
    { tenantId: info.tenantId, userId: members[0].id, name: members[0].name, role: "admin" },
    {
      id: randomUUID(),
      kind: "accounts",
      action: "archive",
      recordId: account.id,
      expectedVersion: account.version,
      reason: "Finished trying it out",
      data: {},
    },
  );
  await seed(older("certificates"));
  await seed(older("policies"));
  await unchanged();
});
