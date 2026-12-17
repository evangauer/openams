import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  application,
  comparison,
  setup,
} from "./support/submission-fixture.mjs";

const today = new Date().toISOString().slice(0, 10);
const contact = {
  method: "portal",
  contact: "Fixture underwriting desk",
  occurredOn: today,
  confirmed: true,
};
const submission = {
  ...contact,
  type: "submission",
  marketId: "alpha",
  reference: "EX-202",
  followUpOn: today,
};
const schedule = {
  type: "schedule",
  marketId: "alpha",
  followUpOn: "2099-05-12",
};
const command = (record, data) => ({
  kind: "opportunities",
  id: randomUUID(),
  action: "opportunity.market",
  recordId: record.id,
  expectedVersion: record.version,
  data,
});

test("a submitted packet is pinned to the market and recorded exactly once with its agency audit identity", async (t) => {
  const f = await setup(t);
  const packet = (await f.prepare(await f.confirm(application))).records[0];
  const edited = await f.command(
    "opportunities",
    { notes: "Updated internal note" },
    f.deal,
  );
  const message = command(edited, { ...submission, packetId: packet.id });
  const result = await f.post("commands", message);
  const [deal, activity] = result.records;
  assert.equal(deal.kind, "opportunities");
  assert.equal(deal.data.stage, "quoted");
  assert.deepEqual(deal.data.markets.slice(1), f.deal.data.markets.slice(1));
  const market = deal.data.markets[0];
  assert.equal(market.status, "submitted");
  assert.equal(market.reference, "EX-202");
  assert.equal(market.submittedOn, today);
  assert.deepEqual(market.tracking, {
    activityId: activity.id,
    followUpOn: today,
    lastContactOn: today,
  });
  assert.equal(activity.kind, "marketactivities");
  assert.equal(activity.createdBy, "member-1");
  assert.equal(activity.data.opportunityRevision, deal.revision);
  assert.equal(activity.data.action.packetId, packet.id);
  assert.deepEqual(activity.data.packet, {
    name: packet.data.name,
    sha256: packet.data.sha256,
    sourceRevision: f.deal.revision,
  });
  const replay = await f.post("commands", message);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.records, result.records);
  await f.post("commands", command(edited, submission), 409);
  await f.post("commands", command(deal, submission), 409);
  const path = f.url + "records/marketactivities?accountId=" + f.account.id;
  const list = await (await fetch(path)).json();
  assert.deepEqual(list.items, [activity]);
  assert.equal(
    (
      await fetch(f.url + "records/marketactivities/" + activity.id, {
        headers: { tenant: "other" },
      })
    ).status,
    404,
  );
});

test("scheduling never logs contact, follow-up moves the due date and a quote ends the wait", async (t) => {
  const f = await setup(t);
  const past = "2024-01-21";
  const legacy = await f.command(
    "opportunities",
    {
      stage: "submitted",
      preparation: {},
      markets: [
        { ...f.deal.data.markets[0], status: "submitted", submittedOn: past },
        ...f.deal.data.markets.slice(1),
      ],
    },
    f.deal,
  );
  const post = (record, data, status) =>
    f.post("commands", command(record, data), status);
  const [scheduled, event] = (await post(legacy, schedule)).records;
  assert.equal(scheduled.data.markets[0].tracking.lastContactOn, past);
  assert.deepEqual(event.data.action, { ...schedule, note: "" });
  assert.equal(
    scheduled.data.markets[0].tracking.followUpOn,
    schedule.followUpOn,
  );
  await post(scheduled, { ...schedule, followUpOn: past }, 422);
  await post(scheduled, { ...schedule, ...contact }, 400);
  const follow = {
    ...contact,
    type: "follow_up",
    marketId: "alpha",
    method: "email",
    followUpOn: today,
  };
  await post(scheduled, { ...follow, occurredOn: "2024-01-20" }, 422);
  const [called] = (await post(scheduled, follow)).records;
  assert.equal(called.data.markets[0].tracking.followUpOn, today);
  assert.equal(called.data.markets[0].tracking.lastContactOn, today);
  const quote = {
    ...contact,
    type: "quoted",
    marketId: "alpha",
    terms: "Fixture terms",
    premiumCents: 602031,
  };
  await post(called, { ...quote, occurredOn: past }, 422);
  await post(called, { ...quote, premiumCents: -1 }, 400);
  const [quoted, entry] = (await post(called, quote)).records;
  assert.equal(quoted.data.stage, "quoted");
  assert.equal(quoted.data.markets[0].tracking.followUpOn, null);
  assert.equal(quoted.data.markets[0].premiumCents, 602031);
  assert.equal(entry.data.action.terms, "Fixture terms");
  await post(quoted, schedule, 409);
  const [revised] = (await post(quoted, { ...quote, premiumCents: 580500 }))
    .records;
  const [withdrawn] = (
    await post(revised, {
      ...contact,
      type: "withdrawn",
      marketId: "alpha",
      note: "No longer needed",
    })
  ).records;
  assert.equal(withdrawn.data.markets[0].status, "withdrawn");
  assert.equal(withdrawn.data.markets[0].premiumCents, 580500);
  assert.equal(withdrawn.data.stage, "quoted");
  await post(withdrawn, quote, 409);
  assert.equal(
    (await f.repository.get("fixture", "marketactivities", entry.id)).data
      .action.premiumCents,
    602031,
  );
});

test("submission requires a real destination, recorded date and explicit confirmation, even without an OpenAMS packet", async (t) => {
  const f = await setup(t);
  const post = (change, status, headers) =>
    f.post(
      "commands",
      command(f.deal, { ...submission, ...change }),
      status,
      headers,
    );
  await post({ marketId: "missing" }, 409);
  await post({ confirmed: false }, 400);
  await post({ contact: " " }, 400);
  await post({ occurredOn: "2099-01-01" }, 422);
  await post({ followUpOn: "2020-01-01" }, 422);
  await post({ packetId: "missing" }, 404);
  await post({}, 403, { role: "viewer" });
  await post({}, 403, { role: "accountant" });
  await post({}, 404, { tenant: "other" });
  await f.post("commands", command(f.deal, schedule), 409);
  const [updated, activity] = (await post({})).records;
  assert.equal(activity.data.packet, undefined);
  const decline = {
    ...contact,
    type: "declined",
    marketId: "alpha",
    note: "Outside appetite",
  };
  await f.post("commands", command(updated, { ...decline, note: "" }), 400);
  const [declined] = (await f.post("commands", command(updated, decline)))
    .records;
  assert.equal(declined.data.markets[0].terms, decline.note);
  assert.equal(declined.data.markets[0].tracking.followUpOn, null);
  await f.post("commands", command(declined, schedule), 409);
});

test("rejects unrelated files, other opportunities, changed addressees and packets prepared after the reported submission", async (t) => {
  const f = await setup(t);
  const file = (await f.prepare(await f.confirm(application))).records[0];
  const other = (await f.prepare(await f.confirm(comparison))).records[0];
  const refuse = (deal, packetId, extra = {}) =>
    f.post(
      "commands",
      command(deal, { ...submission, packetId, ...extra }),
      422,
    );
  await refuse(f.deal, f.doc.id);
  await refuse(f.deal, other.id);
  await refuse(f.deal, file.id, { occurredOn: "2020-01-01" });
  const duplicate = await f.command("opportunities", {
    ...f.deal.data,
    title: "Another placement",
  });
  await refuse(duplicate, file.id);
  const updated = await f.command(
    "opportunities",
    {
      markets: [
        { ...f.deal.data.markets[0], carrier: "Other Fixture" },
        ...f.deal.data.markets.slice(1),
        { id: "delta", carrier: "Fixture Delta", status: "planned" },
      ],
    },
    f.deal,
  );
  await refuse(updated, file.id);
  await refuse(updated, file.id, { marketId: "delta" });
  assert.deepEqual(
    (await (await fetch(f.url + "records/marketactivities")).json()).items,
    [],
  );
});

test("generic edits cannot create, erase, or rewrite tracking and closed opportunities retain history", async (t) => {
  const f = await setup(t);
  const [deal, event] = (await f.post("commands", command(f.deal, submission)))
    .records;
  const [first, ...rest] = deal.data.markets;
  await f.command("marketactivities", event.data, null, 400);
  await f.command("marketactivities", { carrier: "Edited" }, event, 409);
  await f.post(
    "commands",
    {
      ...command(event, {}),
      kind: "marketactivities",
      action: "archive",
      reason: "test",
    },
    409,
    { role: "admin" },
  );
  await f.command("opportunities", deal.data, null, 409);
  for (const patch of [
    { tracking: undefined },
    { tracking: { ...first.tracking, followUpOn: null } },
    { status: "declined" },
    { carrier: "Replacement" },
  ])
    await f.command(
      "opportunities",
      { markets: [{ ...first, ...patch }, ...rest] },
      deal,
      409,
    );
  await f.command("opportunities", { markets: rest }, deal, 422);
  const edited = await f.command("opportunities", { notes: "Reviewed" }, deal);
  const closed = (
    await f.post("commands", {
      ...command(edited, {
        stage: "lost",
        followUp: { mode: "do_not_contact" },
      }),
      action: "opportunity.close",
      reason: "Project cancelled",
    })
  ).records[0];
  await f.post("commands", command(closed, schedule), 409);
  assert.equal(closed.data.markets[0].tracking.activityId, event.id);
  assert.deepEqual(
    await f.repository.get("fixture", "marketactivities", event.id),
    event,
  );
});

test("open submissions advance early stages and withdrawing the last quote keeps other markets due", async (t) => {
  const f = await setup(t);
  const ready = await f.command("opportunities", {
    title: "Fictional equipment placement",
    accountId: f.account.id,
    line: "Equipment",
    targetYear: 2027,
    producerId: "member-1",
    stage: "ready",
    markets: [
      { id: "alpha", carrier: "Fixture First", status: "planned" },
      { id: "beta", carrier: "Fixture Second", status: "planned" },
    ],
  });
  const apply = async (deal, action) =>
    (await f.post("commands", command(deal, action))).records[0];
  const first = await apply(ready, submission);
  assert.equal(first.data.stage, "submitted");
  const both = await apply(first, {
    ...submission,
    marketId: "beta",
    reference: "EX-203",
  });
  const quote = {
    ...contact,
    type: "quoted",
    marketId: "alpha",
    premiumCents: 91200,
  };
  const quoted = await apply(both, quote);
  assert.equal(quoted.data.stage, "quoted");
  const presented = await f.command(
    "opportunities",
    { stage: "presented" },
    quoted,
  );
  const withdrawn = await apply(presented, {
    ...contact,
    type: "withdrawn",
    marketId: "alpha",
    note: "Replaced by a separate placement",
  });
  assert.equal(withdrawn.data.stage, "submitted");
  assert.equal(withdrawn.data.markets[0].tracking.followUpOn, null);
  assert.deepEqual(withdrawn.data.markets[1], both.data.markets[1]);
  assert.equal(withdrawn.data.markets[1].tracking.followUpOn, today);
});
