// The carrier and market directory (carrier-directory.ts, contracts/carriers.ts).
// Fictional carriers only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AmsCarrierSchema,
  AmsListSchema,
  carrierIndex,
  carrierKey,
  findCarrier,
  pipelineReport,
} from "@openams/contracts";
import { AmsService } from "../dist/service.js";
import { openRepository } from "./support/backend.mjs";

const tenantId = "directory_" + randomUUID().replaceAll("-", "");
const people = [
  { id: "lead", name: "Fixture Manager", email: "lead@example.test", role: "manager", active: true },
  { id: "staff", name: "Fixture Member", email: "staff@example.test", role: "member", active: true },
  { id: "books", name: "Fixture Accountant", email: "books@example.test", role: "accountant", active: true },
  { id: "guest", name: "Fixture Viewer", email: "guest@example.test", role: "viewer", active: true },
];
const as = (id) => {
  const member = people.find((m) => m.id === id);
  return { userId: id, tenantId, role: member.role, name: member.name };
};
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ams-directory-"));
  const repository = openRepository(join(dir, "records.sqlite"));
  t.after(async () => {
    repository.close();
    await rm(dir, { recursive: true, force: true });
  });
  const service = new AmsService({
    repository,
    members: async () => people,
    now: () => new Date("2026-11-05T15:00:00Z"),
  });
  const execute = (action, data = {}, record, who = "lead", kind = "carriers") =>
    service.execute(as(who), {
      id: randomUUID(),
      kind,
      action,
      data,
      reason: "Fixture reason",
      ...(record ? { recordId: record.id, expectedVersion: record.version } : {}),
    });
  const one = async (...args) => (await execute(...args)).records[0];
  const all = async () =>
    (await repository.list(tenantId, "carriers", AmsListSchema.parse({ limit: 100 }))).items;
  return { repository, execute, one, all };
}
const rejects = (promise, code, message) =>
  assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    if (message) assert.match(error.message, message);
    return true;
  });

test("names compare without regard to capitals, punctuation or spacing", () => {
  assert.equal(carrierKey("  Summit Specialty (E&S) "), "summit specialty e s");
  assert.equal(carrierKey("LAKESHORE  MUTUAL INS. CO."), carrierKey("Lakeshore Mutual Ins Co"));
  const parse = (data) => AmsCarrierSchema.safeParse(data).success;
  assert.equal(parse({ name: "Lakeshore Mutual" }), true);
  assert.equal(parse({ name: "Lakeshore Mutual", aliases: ["lakeshore  mutual."] }), false);
  assert.equal(parse({ name: "Lakeshore Mutual", aliases: ["LMIC", "lmic"] }), false);
  assert.equal(parse({ name: "!!!" }), false);
  assert.equal(parse({ name: "Lakeshore Mutual", lines: ["Cyber", "cyber"] }), false);
  assert.equal(parse({ name: "Lakeshore Mutual", newCommissionBps: 10001 }), false);
  assert.equal(parse({ name: "Lakeshore Mutual", portalUrl: "agents.example.test" }), false);
  assert.equal(parse({ name: "Lakeshore Mutual", ownerId: "lead" }), false);
  const defaults = AmsCarrierSchema.parse({ name: " Lakeshore Mutual " });
  assert.equal(defaults.name, "Lakeshore Mutual");
  assert.equal(defaults.type, "carrier");
  assert.deepEqual([defaults.newCommissionBps, defaults.contacts, defaults.aliases], [null, [], []]);
});

test("a name or other name belongs to one entry, and an archived entry gives its names back", async (t) => {
  const f = await fixture(t);
  const lakeshore = await f.one("create", {
    name: "Lakeshore Mutual",
    aliases: ["Lakeshore Mutual Ins Co"],
    naic: "12345",
    lines: ["General liability", "Commercial auto"],
    submissionEmail: "submissions@lakeshore.example.test",
    newCommissionBps: 1500,
    renewalCommissionBps: 1250,
    contacts: [{ id: "uw", name: "Jordan Example", role: "Underwriter", email: "jordan@lakeshore.example.test" }],
  });
  assert.equal(lakeshore.data.type, "carrier");
  assert.equal(lakeshore.data.contacts[0].phone, "");

  // The same name, or one of its other names, is refused whatever the spelling.
  await rejects(f.one("create", { name: "LAKESHORE MUTUAL" }), "duplicate_carrier", /already in the directory as Lakeshore Mutual/);
  await rejects(f.one("create", { name: "Lakeshore Mutual Ins. Co." }), "duplicate_carrier");
  await rejects(
    f.one("create", { name: "Harbor Wholesale", type: "wholesaler", aliases: ["lakeshore mutual"] }),
    "duplicate_carrier",
    /“lakeshore mutual” is already in the directory/,
  );
  assert.equal((await f.all()).length, 1);

  const harbor = await f.one("create", { name: "Harbor Wholesale", type: "wholesaler" });
  await rejects(f.one("update", { aliases: ["Lakeshore Mutual Ins Co"] }, harbor), "duplicate_carrier");

  // Renaming keeps the old name when it is listed, and frees it when it is not.
  const renamed = await f.one("update", { name: "Lakeshore Mutual Group", aliases: ["Lakeshore Mutual", "Lakeshore Mutual Ins Co"] }, lakeshore);
  await rejects(f.one("create", { name: "Lakeshore Mutual" }), "duplicate_carrier", /as Lakeshore Mutual Group/);
  const trimmed = await f.one("update", { aliases: ["Lakeshore Mutual"] }, renamed);
  // A name taken off one entry can be given to another.
  const moved = await f.one("update", { aliases: ["Lakeshore Mutual Ins Co"] }, harbor);
  assert.deepEqual(moved.data.aliases, ["Lakeshore Mutual Ins Co"]);
  await rejects(f.one("update", { aliases: ["Lakeshore Mutual", "Lakeshore Mutual Ins Co"] }, trimmed), "duplicate_carrier", /as Harbor Wholesale/);

  // Archiving needs a manager and a reason, and frees every name.
  await rejects(f.one("archive", {}, trimmed, "staff"), "manager_required");
  const archived = await f.one("archive", {}, trimmed);
  assert.ok(archived.archivedAt);
  const replacement = await f.one("create", { name: "Lakeshore Mutual" });
  // Restoring is refused while another entry holds one of the names.
  await rejects(f.one("restore", {}, archived), "duplicate_carrier", /as Lakeshore Mutual/);
  await f.one("archive", {}, replacement);
  const restored = await f.one("restore", {}, archived);
  assert.equal(restored.archivedAt, null);
  await rejects(f.one("create", { name: "Lakeshore Mutual Group" }), "duplicate_carrier");

  // Only entries in use answer to a name.
  const index = carrierIndex([...(await f.all()), replacement]);
  assert.equal(findCarrier(index, "lakeshore mutual")?.id, restored.id);
  assert.equal(findCarrier(index, "LAKESHORE MUTUAL INS CO")?.id, harbor.id);
  assert.equal(findCarrier(index, "Unknown Casualty"), undefined);
});

test("the team keeps contacts current, and only a manager sets commission terms", async (t) => {
  const f = await fixture(t);
  // A member can add a market they approach and its contacts.
  const added = await f.one("create", { name: "Summit Specialty", type: "mga", portalUrl: "https://agents.summit.example.test" }, undefined, "staff");
  assert.equal(added.createdBy, "staff");
  await rejects(f.one("create", { name: "Prairie Casualty", newCommissionBps: 1500 }, undefined, "staff"), "manager_required", /commission terms/);
  await rejects(f.one("update", { commissionNotes: "15% on all lines" }, added, "staff"), "manager_required");
  for (const who of ["books", "guest"])
    await rejects(f.one("create", { name: "Prairie Casualty" }, undefined, who), "permission_denied");

  const priced = await f.one("update", { newCommissionBps: 1500, renewalCommissionBps: 1200, commissionNotes: "Contingency paid in March" }, added);
  // A member's later edit leaves the terms as the manager set them.
  const contact = { id: "rep", name: "Riley Example", role: "Marketing rep", phone: "555-0142" };
  const edited = await f.one("update", { contacts: [contact], newCommissionBps: 1500 }, priced, "staff");
  assert.equal(edited.data.contacts[0].name, "Riley Example");
  assert.deepEqual(
    [edited.data.newCommissionBps, edited.data.renewalCommissionBps, edited.data.commissionNotes],
    [1500, 1200, "Contingency paid in March"],
  );
  await rejects(f.one("update", { newCommissionBps: null }, edited, "staff"), "manager_required");
  await rejects(f.one("update", { contacts: [contact, contact] }, edited, "staff"), "invalid_request");
  // History keeps who changed what.
  assert.equal(edited.updatedBy, "staff");
  assert.equal(edited.revision, 3);
});

test("the pipeline report gathers a market's other names into one row", async (t) => {
  const f = await fixture(t);
  const entry = await f.one("create", { name: "Harbor Wholesale", type: "wholesaler", aliases: ["Harbor Wholesale Brokers"] });
  const deal = (id, markets) => ({
    id,
    kind: "opportunities",
    archivedAt: null,
    createdAt: "2026-10-01T15:00:00.000Z",
    data: {
      accountId: "acct",
      title: id,
      line: "General liability",
      producerId: "lead",
      source: "",
      stage: "lost",
      closedAt: "2026-10-20T15:00:00.000Z",
      outcomeReason: "Fixture",
      lossReason: "price",
      followUp: { mode: "do_not_contact" },
      expirationDate: null,
      markets,
    },
  });
  const market = (carrier, status) => ({ id: carrier, carrier, status, premiumCents: status === "quoted" ? 100000 : null });
  const report = pipelineReport({
    opportunities: [
      deal("one", [market("Harbor Wholesale", "quoted"), market("Unlisted Casualty", "declined")]),
      deal("two", [market("HARBOR WHOLESALE BROKERS.", "declined"), market("unlisted casualty", "quoted")]),
    ],
    policies: [],
    carriers: await f.all(),
    timeZone: "America/Chicago",
    today: "2026-11-05",
    from: "2026-10-01",
    to: "2026-10-31",
  });
  assert.deepEqual(report.byCarrier, [
    { key: `carrier:${entry.id}`, label: "Harbor Wholesale", carrierId: entry.id, type: "wholesaler", approached: 2, quoted: 1, declined: 1, bound: 0 },
    { key: "unlisted casualty", label: "Unlisted Casualty", carrierId: null, type: null, approached: 2, quoted: 1, declined: 1, bound: 0 },
  ]);
});
