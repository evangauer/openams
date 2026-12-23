// Which policies need a renewal, and which next term renews them. Runs on both storage adapters.
import assert from "node:assert/strict";
import { test } from "node:test";
import { policiesToRenew } from "../dist/renewal-opening.js";
import { between, following, issued, office, people, refused, tenant } from "./support/agency.mjs";
import { backend } from "./support/backend.mjs";

const OPEN = [["review", "Review the expiring policy with the client."]];
const DONE = [["renewed", ""]];
const says = (text) => [["review", text]];
const lostText = (number) => `${number} no longer has a next term. Check with the client.`;
const lost = (number) => says(lostText(number));
const twoOf = (number) => `${number} has 2 next terms. Review them with the client.`;
const unclear = (number) => `${number}: the next term on file could follow more than one policy. Check whether one was entered twice.`;
/** What the renewal of a policy says about it, or the sentence every renewal starts with. */
const about = async (f, policy) =>
  (await f.list("renewals"))
    .filter((r) => r.data.policyIds.includes(policy.id))
    .map(({ data }) => [data.stage, data.findings.find((x) => x.policyId === policy.id)?.text ?? OPEN[0][1]]);
const cancel = ["policy.cancel", { effectiveDate: "2027-07-01", sourceReference: "Not taken" }];

test("a next term that two policies could claim renews neither, whichever came first, until only one is left", async (t) => {
  const f = await office(t, "2027-02-01");
  const client = await f.account({ status: "active" });
  // Entered twice, the second time without the dash and with another first day.
  const twice = async (number) => [
    await f.add(client.id, { number }),
    await f.add(client.id, { number: number.replace("-", ""), effectiveDate: "2026-08-01" }),
  ];
  const both = async (...policies) => {
    for (const policy of policies) assert.deepEqual(await about(f, policy), [["review", unclear(policy.data.number)]]);
  };
  const [first, copy] = await twice("TW-1");
  await f.add(client.id, { ...following, number: "TW-1" });
  f.clock.day = "2027-05-01";
  await f.service.processDueReminders(tenant);
  await both(first, copy);
  // The same when the renewals are open already.
  const [second, other] = await twice("TW-2");
  await f.add(client.id, { ...following, number: "TW-2" });
  await both(second, other);
  // Once a mistake is taken out, the next term is the other one's.
  await f.act(copy, "policy.void");
  await f.act(other, "policy.correct", { number: "TW-3" });
  assert.deepEqual([await about(f, first), await about(f, second)].map(([[, text]]) => text), ["TW-1", "TW-2"].map((number) => `${number} renewed with Evergreen Fixture at $1,800.00, the same premium.`));

  // And when the policy was marked renewed before its copy turned up.
  const neighbor = await f.account({ name: "Fictional Neighbor", status: "active" });
  const kept = await f.add(neighbor.id, { number: "TW-4" });
  await f.add(neighbor.id, { ...following, number: "TW-4" });
  assert.deepEqual(await f.seen(kept), DONE);
  const late = await f.add(neighbor.id, { number: "TW4", effectiveDate: "2026-08-01" });
  await both(kept, late);
  // With one of them cancelled it is the other one's. Both in force again, it is neither's.
  await f.act(kept, "policy.cancel", { effectiveDate: "2027-06-15", sourceReference: "Notice" });
  assert.deepEqual([await f.seen(kept), await f.seen(late)], [[], DONE]);
  await f.act(kept, "policy.reinstate", { effectiveDate: "2027-06-15", sourceReference: "Paid" });
  await both(kept, late);
  await f.act(late, "policy.void");
  assert.deepEqual(await f.seen(kept), DONE);
});

test("two next terms need a person, whichever was recorded first", async (t) => {
  const f = await office(t, "2027-05-01");
  const client = await f.account({ status: "active" });
  const up = (number) => says(`${number}: premium up 38.9% to $2,500.00. Review it with the client.`);
  for (const [n, premiums] of [[180_000, 250_000], [250_000, 180_000]].entries()) {
    const number = `TT-${n}`;
    const policy = await f.add(client.id, { number, expirationDate: `2027-07-0${n + 1}` });
    const dates = { effectiveDate: policy.data.expirationDate };
    const [first, second] = [
      await f.renew(policy, { ...dates, number: `${number}-A`, premiumCents: premiums[0] }),
      await f.renew(policy, { ...dates, number: `${number}-B`, premiumCents: premiums[1] }),
    ];
    const both = says(`${number} has 2 next terms. Review them with the client.`);
    assert.deepEqual(await f.seen(policy), both);
    await f.act(policy, "policy.correct", { notes: "Corrected address" });
    assert.deepEqual(await f.seen(policy), both);
    // With one of them gone, the other says what is left to do.
    await f.act(first, "policy.void");
    assert.deepEqual(await f.seen(policy), premiums[1] > 200_000 ? up(number) : DONE);
    // A term under the same number doesn't replace the one linked to the policy.
    await f.add(client.id, { ...following, ...dates, number, premiumCents: premiums[0] });
    assert.deepEqual(await f.seen(policy), premiums[1] > 200_000 ? up(number) : DONE);
    await f.act(second, "policy.void");
    assert.deepEqual(await f.seen(policy), premiums[0] > 200_000 ? up(number) : DONE);
    // A second one under that number needs a person too, also once the first was accepted.
    await f.add(client.id, { ...following, ...dates, number: number.replace("-", ""), premiumCents: premiums[1] });
    assert.deepEqual(await f.seen(policy), both);
  }
});

test("terms accepted together get the renewals they would get one by one, in any order", async (t) => {
  const f = await office(t, "2027-05-01");
  const next = (number, data = {}) => [number, { ...following, ...data }];
  const copy = (number) => [number, { effectiveDate: "2026-08-01" }];
  const cases = [
    // The same policy twice and one next term.
    [[["IB-1"], copy("IB1"), next("IB-1")], [["review", unclear("IB-1")]], [["review", unclear("IB1")]]],
    // Two next terms.
    [[["IB-2"], next("IB-2"), next("IB2")], [["review", twoOf("IB-2")]]],
    // One linked to it that starts a day late.
    [[["IB-3"], next("IB-31", { after: 0, effectiveDate: "2027-07-02" })], [["review", "IB-3: the new term does not start when this one ends. Check the dates."]]],
    // Nothing to do, and two policies that share one renewal.
    [[["IB-4"], next("IB-4")], []],
    [[["IB-5"], ["IB-6"]], OPEN, OPEN],
  ];
  const orders = ([one, ...rest]) => (one === undefined ? [[]] : orders(rest).flatMap((order) => order.map((_, at) => at).concat(order.length).map((at) => order.toSpliced(at, 0, one))));
  for (const [terms, ...expected] of cases)
    for (const order of orders([...terms.keys()]))
      for (const together of [true, false]) {
        const client = await f.account({ name: `Fictional ${terms[0][0]} ${order.join("")}`, status: "active" });
        const drafts = [];
        for (const [number, { after, ...data } = {}] of terms)
          drafts.push((await f.run("policies", "create", { ...issued, accountId: client.id, number, ...data, ...(after !== undefined && { previousPolicyId: drafts[after].id }) }))[0]);
        const chosen = order.map((at) => drafts[at]);
        if (together) await f.act(chosen[0], "policy.issueMany", { policies: chosen.map(({ id, version }) => ({ id, version })) });
        else for (const draft of chosen) await f.act(draft, "policy.issue", { sourceReference: "Declarations" });
        for (const [at, wanted] of expected.entries()) {
          const found = await about(f, drafts[at]);
          // One by one, a policy can be marked renewed on the way. Together it never was open.
          assert.deepEqual(wanted.length || together ? found : found.filter(([stage]) => stage !== "renewed"), wanted, `${terms[0][0]}, order ${order}, ${together ? "together" : "one by one"}`);
        }
        if (together)
          for (const renewal of (await f.list("renewals")).filter((r) => r.data.accountId === client.id)) assert.equal(renewal.revision, 1);
      }
});

test("next terms of many clients accepted together start over once, not once for each client", async (t) => {
  const f = await office(t, "2027-05-01");
  const [policies, drafts] = [[], []];
  for (let n = 0; n < 8; n++) {
    const client = await f.account({ name: `Fictional Client ${n}`, status: "active" });
    policies.push(await f.add(client.id, { number: `MC-${n}` }));
    drafts.push((await f.run("policies", "create", { ...issued, ...following, accountId: client.id, number: `NEW-${n}`, previousPolicyId: policies[n].id }))[0]);
  }
  let saves = 0;
  const { transact } = f.repository;
  f.repository.transact = (...change) => {
    saves += 1;
    return transact.apply(f.repository, change);
  };
  await f.act(drafts[0], "policy.issueMany", { policies: drafts.map(({ id, version }) => ({ id, version })) });
  assert.ok(saves <= 4, `${saves} transactions`);
  for (const policy of policies) assert.deepEqual(await f.seen(policy), DONE);
});

test("a next term that is not in force the day the policy ends leaves the renewal open", async (t) => {
  const f = await office(t, "2027-02-01");
  const reinstated = (effectiveDate) => [cancel, ["policy.reinstate", { effectiveDate, sourceReference: "Paid" }]];
  const lapsed = (number) => says(`${number}: the new term was not in force when this one ended. Check the dates.`);
  const apart = (number) => says(`${number}: the new term does not start when this one ends. Check the dates.`);
  const cases = [
    [reinstated("2027-07-15"), lapsed],
    [[["policy.correct", { effectiveDate: "2027-07-15" }]], apart],
    [reinstated("2027-07-01"), () => DONE],
  ];
  const all = [];
  for (const early of [true, false])
    for (const [changes, expected] of cases) {
      const number = `GP-${all.length}`;
      const client = await f.account({ name: `Fictional ${number}`, status: "active" });
      all.push({ early, changes, expected: expected(number), policy: await f.add(client.id, { number }) });
    }
  const change = async ({ policy, changes }) => {
    const next = await f.renew(policy);
    for (const [action, data] of changes) await f.act(next, action, data);
  };
  // Before the renewal would have opened.
  for (const one of all.filter((c) => c.early)) await change(one);
  f.clock.day = "2027-05-01";
  await f.service.processDueReminders(tenant);
  // After it opened, which first finished it.
  for (const one of all.filter((c) => !c.early)) await change(one);
  for (const { early, policy, expected } of all)
    assert.deepEqual(await f.seen(policy), early && expected === DONE ? [] : expected, policy.data.number);
});

test("a renewal goes with its policy when the policy's dates or account are corrected", async (t) => {
  const f = await office(t, "2027-05-01");
  const [client, neighbor] = [await f.account({ status: "active" }), await f.account({ name: "Fictional Neighbor", status: "active" })];
  const where = async (policy) =>
    (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policy.id)).map(({ data }) => [data.stage, data.accountId, data.expirationDate]);
  // Typed a day short. Its next term starts when it really ends.
  const short = await f.add(client.id, { number: "MV-1", expirationDate: "2027-06-30" });
  const next = await f.renew(short);
  assert.deepEqual(await f.seen(short), says("MV-1: the new term does not start when this one ends. Check the dates."));
  await f.act(short, "policy.correct", { expirationDate: "2027-07-01" });
  assert.deepEqual(await where(short), [["renewed", client.id, "2027-07-01"]]);
  // It was finished under the old date. Under the new one the terms leave a gap.
  await f.act(short, "policy.correct", { expirationDate: "2027-06-01" });
  assert.deepEqual(await where(short), [["review", client.id, "2027-06-01"]]);
  await f.act(next, ...cancel);
  assert.deepEqual((await f.seen(short))[0], lost("MV-1")[0]);
  assert.deepEqual(await where(short), [["review", client.id, "2027-06-01"]]);
  // On another client the next term under its number is no longer its own.
  const moved = await f.add(client.id, { number: "MV-2" });
  await f.add(client.id, { ...following, number: "MV-2" });
  await f.act(moved, "policy.correct", { accountId: neighbor.id });
  assert.deepEqual(await where(moved), [["review", neighbor.id, "2027-07-01"]]);
  // A renewal put away on the client it came from has no say in what follows on this one.
  const last = await f.add(client.id, { number: "MV-3", expirationDate: "2027-07-03" });
  const [old] = (await f.list("renewals")).filter((r) => r.data.policyIds.includes(last.id));
  await f.act(old, "archive");
  await f.act(last, "policy.correct", { accountId: neighbor.id });
  const after = await f.add(neighbor.id, { ...following, number: "MV-3", effectiveDate: "2027-07-03" });
  assert.deepEqual(await where(last), [["renewed", neighbor.id, "2027-07-03"]]);
  await f.act(after, "policy.correct", { accountId: client.id });
  assert.deepEqual((await f.seen(last))[0], lost("MV-3")[0]);
});

test("a next term corrected from one policy to another on the same renewal goes with the correction", async (t) => {
  const f = await office(t, "2027-05-01");
  for (const [field, value] of Object.entries({ number: "SW-9", carrier: "Second Fixture", line: "Flood" }))
    for (const cancelled of [false, true]) {
      const client = await f.account({ name: `Fictional ${field} ${cancelled}`, status: "active" });
      const [first, second] = [
        await f.add(client.id, { number: "SW-1" }),
        await f.add(client.id, { number: "SW-1", effectiveDate: "2026-08-01", [field]: value }),
      ];
      const next = await f.add(client.id, { ...following, number: "SW-1" });
      const plain = (policy, number) => `${policy.data.number} renewed with ${field === "carrier" && policy === second ? value : "Evergreen Fixture"}${number === policy.data.number ? "" : ` as ${number}`} at $1,800.00, the same premium.`;
      assert.deepEqual([await about(f, first), await about(f, second)], [[["review", plain(first, "SW-1")]], OPEN]);
      if (cancelled) await f.act(first, ...cancel);
      await f.act(next, "policy.correct", { [field]: value });
      const own = plain(second, field === "number" ? value : "SW-1");
      assert.deepEqual(
        [await about(f, first), await about(f, second)],
        cancelled ? [[], [["renewed", own]]] : [lost("SW-1"), [["review", own]]],
      );
    }
});

test("what a person said about a renewal never turns up on one for other policies", async (t) => {
  const f = await office(t, "2027-05-01");
  const client = await f.account({ status: "active" });
  const answers = { sideMessage: "yes", spreadsheet: "no", previousSystem: "yes", reason: "Fictional reason for the first policy" };
  const on = async (policy) => (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policy.id)).map(({ id, data }) => [id, data.stage, data.checkIn?.reason]);
  const first = await f.add(client.id, { number: "CI-1" });
  await f.renew(first);
  const [[own]] = await on(first);
  await f.act(await f.repository.get(tenant, "renewals", own), "renewal.checkIn", answers);
  await f.act(first, "policy.correct", { expirationDate: "2027-06-30" });
  // Another policy ending the day the first one no longer does, renewed or planned by a person.
  const second = await f.add(client.id, { number: "CI-2" });
  await f.renew(second);
  const [[other, ...said]] = await on(second);
  assert.deepEqual([other === own, ...said], [false, "renewed", undefined]);
  const third = await f.add(client.id, { number: "CI-3" });
  await f.act(third, "policy.service", { type: "renewal", ownerId: "member-1", dueDate: "2027-05-20", nextAction: "Ask about the roof", notes: "" });
  assert.deepEqual((await on(third)).map(([, ...rest]) => rest), [["review", undefined]]);
  // Back on its own day the first one finds it again.
  await f.act(first, "policy.correct", { expirationDate: "2027-07-01" });
  assert.deepEqual(await on(first), [[own, "renewed", answers.reason]]);
});

test("a next term lost after the policy ended gives it a renewal for as long as one would be open", async (t) => {
  const f = await office(t, "2027-02-01");
  const lose = async (number, day) => {
    const client = await f.account({ name: `Fictional ${number}`, status: "active" });
    const policy = await f.add(client.id, { number });
    const next = await f.renew(policy);
    return { policy, number, day, take: () => f.act(next, "policy.void") };
  };
  const all = [await lose("LA-1", "2027-04-02"), await lose("LA-2", "2027-07-01"), await lose("LA-3", "2027-09-28"), await lose("LA-4", "2027-09-29")];
  const ended = await f.add((await f.account({ status: "active" })).id, { number: "LA-5", expirationDate: "2027-02-01" });
  for (const { policy, number, day, take } of all) {
    f.clock.day = day;
    await f.service.processDueReminders(tenant);
    assert.deepEqual(await f.seen(policy), []);
    await take();
    assert.deepEqual(await f.seen(policy), number === "LA-4" ? [] : lost(number), day);
    if (number !== "LA-4") assert.equal((await f.list("renewals")).find((r) => r.data.policyIds.includes(policy.id)).data.followUpDate, day);
  }
  // One that never had a next term and was over before it was recorded is history.
  assert.deepEqual(await f.seen(ended), []);
});

test("copies accepted together after a policy ended take its next term, and history accepted together opens nothing", async (t) => {
  const f = await office(t, "2027-02-01");
  const accept = async (accountId, terms) => {
    const drafts = [];
    for (const data of terms) drafts.push((await f.run("policies", "create", { ...issued, accountId, ...data }))[0]);
    await f.act(drafts[0], "policy.issueMany", { policies: drafts.map(({ id, version }) => ({ id, version })) });
    return drafts;
  };
  const all = [];
  for (const copies of [1, 2, 3]) {
    const client = await f.account({ name: `Fictional Copies ${copies}`, status: "active" });
    const number = `CP-${copies}`;
    all.push({ client, copies, number, policy: await f.add(client.id, { number }) });
    await f.add(client.id, { ...following, number });
  }
  f.clock.day = "2027-07-03";
  await f.service.processDueReminders(tenant);
  for (const { client, copies, number, policy } of all) {
    assert.deepEqual(await about(f, policy), []);
    const drafts = await accept(client.id, Array.from({ length: copies }, (_, at) => ({ number, effectiveDate: `2026-08-0${at + 1}` })));
    assert.deepEqual(await about(f, policy), [["review", unclear(number)]], number);
    for (const draft of drafts) assert.deepEqual(await about(f, draft), [], number);
  }
  const before = (await f.list("renewals", "true")).length;
  const client = await f.account({ name: "Fictional History", status: "active" });
  const history = await accept(client.id, [1, 2, 3].flatMap((n) => [
    { number: `HI-${n}` }, { number: `HI-${n}`, effectiveDate: "2026-08-01" }, { ...following, number: `HI-${n}` },
  ]));
  await f.act(history[0], "policy.correct", { notes: "Corrected address" });
  assert.equal((await f.list("renewals", "true")).length, before);
});

test("a policy that has ended keeps its renewal when it is corrected, moved or in force again", async (t) => {
  const f = await office(t, "2027-02-01");
  const neighbor = await f.account({ name: "Fictional Neighbor", status: "active" });
  const correct = (data) => (policy) => f.act(policy, "policy.correct", data);
  const apart = (number) => `${number}: the new term does not start when this one ends. Check the dates.`;
  const gone = (number) => lost(number)[0][1];
  // What is on file for it, what happens to it after it ended, and what its renewal says then.
  const cases = [
    ["nothing", correct({ expirationDate: "2027-06-30" }), () => OPEN[0][1]],
    ["nothing", correct({ accountId: neighbor.id }), () => OPEN[0][1]],
    ["linked", correct({ expirationDate: "2027-06-30" }), apart],
    ["under its number", correct({ number: "EN-900" }), () => gone("EN-900")],
    ["under its number", correct({ accountId: neighbor.id }), gone],
    ["cancelled", (policy) => f.act(policy, "policy.reinstate", { effectiveDate: "2027-06-20", sourceReference: "Paid" }), () => OPEN[0][1]],
    // Not a day that is on file by mistake: over long ago.
    ["nothing", correct({ expirationDate: "2026-12-01" }), null],
    // One that never had a renewal or a next term here is history.
    ["history", correct({ expirationDate: "2027-06-30" }), null],
    ["history", correct({ accountId: neighbor.id }), null],
  ];
  const all = [];
  // Before its renewal would have opened, and after.
  for (const early of [true, false])
    for (const [has, change, says] of cases) all.push({ early, has, change, says, number: `EN-${all.length + 1}` });
  const prepare = async (one) => {
    const client = await f.account({ name: `Fictional ${one.number}`, status: "active" });
    one.policy = await f.add(client.id, { number: one.number });
    if (one.has === "linked") await f.renew(one.policy, { number: `${one.number}-B` });
    if (one.has === "under its number") await f.add(client.id, { ...following, number: one.number });
  };
  for (const one of all.filter(({ early, has }) => early && has !== "history")) await prepare(one);
  f.clock.day = "2027-05-01";
  await f.service.processDueReminders(tenant);
  for (const one of all.filter(({ early, has }) => !early && has !== "history")) await prepare(one);
  f.clock.day = "2027-06-20";
  for (const { has, policy } of all) if (has === "cancelled") await f.act(policy, "policy.cancel", { effectiveDate: "2027-06-20", sourceReference: "Notice" });
  f.clock.day = "2027-07-05";
  for (const one of all.filter(({ has }) => has === "history")) await prepare(one);
  for (const { early, has, policy, number, change, says } of all) {
    const what = `${number}, ${has}, ${early ? "early" : "late"}`;
    await change(policy);
    assert.deepEqual(await about(f, policy), says ? [["review", says(number)]] : [], what);
    if (says) assert.equal((await f.list("renewals")).find((r) => r.data.policyIds.includes(policy.id)).data.followUpDate, "2027-07-05", what);
  }
});

test("a renewal on the client a policy came from never holds back the one on its new client", async (t) => {
  const f = await office(t, "2027-05-01");
  for (const [n, end] of [["archive"], ["renewal.close", { stage: "lost" }]].entries()) {
    const [from, to] = [await f.account({ name: `Fictional From ${n}`, status: "active" }), await f.account({ name: `Fictional To ${n}`, status: "active" })];
    const policy = await f.add(from.id, { number: `CF-${n}` });
    await f.act((await f.list("renewals")).find((r) => r.data.policyIds.includes(policy.id)), ...end);
    await f.act(policy, "policy.correct", { accountId: to.id, expirationDate: "2027-10-01" });
    // The daily look reads the renewals of the first client for this one.
    await f.add(from.id, { number: `CF-${n}9`, expirationDate: "2027-10-01" });
    f.clock.day = n ? "2027-09-30" : "2027-07-03";
    await f.service.processDueReminders(tenant);
    const [on] = (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policy.id) && r.data.accountId === to.id);
    assert.deepEqual([on?.data.stage, on?.data.expirationDate], ["review", "2027-10-01"], end[0]);
    f.clock.day = "2027-05-01";
  }
});

test("the daily look leaves alone what is on the renewal of the client another one was merged into", async (t) => {
  const f = await office(t, "2027-05-01");
  const [kept, merged] = [await f.account({ name: "Fictional Kept", status: "active" }), await f.account({ name: "Fictional Merged", status: "active" })];
  const before = await f.add(merged.id, { number: "MC-1" });
  await f.act(merged, "account.consolidate", { targetId: kept.id, targetVersion: (await f.get(kept)).version });
  const due = () => policiesToRenew(f.repository, tenant, f.clock.day, 90);
  // Opened before they were merged, so it is still under the other name.
  assert.deepEqual([await about(f, before), await due()], [OPEN, []]);
  // Opened since, on the client that was kept, who has no other policy ending then.
  const later = await f.account({ name: "Fictional Later", status: "active" });
  const early = await f.add(later.id, { number: "MC-2", expirationDate: "2027-09-01" });
  await f.act(later, "account.consolidate", { targetId: kept.id, targetVersion: (await f.get(kept)).version });
  f.clock.day = "2027-06-10";
  assert.deepEqual((await due()).flat().map(({ id }) => id), [early.id]);
  await f.service.processDueReminders(tenant);
  const [renewal] = (await f.list("renewals")).filter((r) => r.data.policyIds.includes(early.id));
  assert.deepEqual([renewal.data.accountId, await due()], [kept.id, []]);
});

test("a person's outcome stays, also in the words OpenAMS uses", async (t) => {
  const f = await office(t, "2027-05-01");
  const client = await f.account({ status: "active" });
  const reasons = [
    "Agreed by phone.",
    "Agreed by phone. Coverages were not compared.",
    "PO-2: premium up 50% to $2,700.00. Review it with the client. Coverages were not compared.",
  ];
  for (const [n, reason] of reasons.entries()) {
    const policy = await f.add(client.id, { number: `PO-${n}`, expirationDate: `2027-07-0${n + 1}` });
    const [renewal] = (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policy.id));
    if (n < 2) await f.act(renewal, "update", { nextAction: "Send documents" });
    const next = await f.renew(policy, { effectiveDate: policy.data.expirationDate, premiumCents: 270_000 });
    await f.act(renewal, "update", { notes: "Prefers mornings" });
    await f.act(renewal, "renewal.close", { stage: "renewed", replacementPolicyIds: [next.id] }, reason);
    await f.act(next, "policy.void");
    const { data } = await f.get(renewal);
    assert.deepEqual([data.stage, data.outcomeReason, data.notes], ["renewed", reason, "Prefers mornings"]);
  }
});

test("a person closes a renewal with the next terms that belong to its policies, linked or not", async (t) => {
  const f = await office(t, "2027-05-01");
  const client = await f.account({ status: "active" });
  const next = (number, data) => f.add(client.id, { ...following, number, premiumCents: 270_000, ...data });
  const copy = (number, data) => f.add(client.id, { number, effectiveDate: "2026-08-01", ...data });
  const of = async (policy) => (await f.list("renewals")).find((r) => r.data.policyIds.includes(policy.id));
  const close = async (policy, stage, ...terms) =>
    f.act(await of(policy), "renewal.close", { stage, replacementPolicyIds: terms.map(({ id }) => id) }, "Agreed by phone.");
  const enough = async (policy, stage, ...terms) => {
    const [{ data }] = await close(policy, stage, ...terms);
    assert.deepEqual([data.stage, data.replacementPolicyIds], [stage, [...new Set(terms.map(({ id }) => id))]]);
  };
  const no = (promise, message) =>
    assert.rejects(promise, (error) => (assert.deepEqual([error.code, error.message.includes(message)], ["replacement_required", true], error.message), true));

  const policy = await f.add(client.id, { number: "UL-1" });
  const [own, late, foreign] = [await next("UL 1"), await next("UL1", { effectiveDate: "2027-07-02" }), await next("ZZ-1")];
  const [draft] = await f.run("policies", "create", { ...issued, ...following, accountId: client.id, number: "ZZ-2", previousPolicyId: policy.id });
  // Alone or next to the right one.
  for (const other of [late, foreign, draft])
    for (const terms of [[other], [own, other], [other, own]])
      for (const stage of ["renewed", "partial"]) await no(close(policy, stage, ...terms), `${other.data.number} is not the next term of a policy on this renewal.`);
  await no(close(policy, "partial", own), "so choose renewed");
  await enough(policy, "renewed", own, own);

  // It stands for one policy. While two could have it, it closes neither, in any order.
  const day = (at) => ({ expirationDate: `2027-07-0${at}` });
  const [first, second] = [await f.add(client.id, { ...day(5), number: "UL-2" }), await copy("UL2", day(5))];
  const one = await next("UL-2", { effectiveDate: "2027-07-05" });
  const linked = await f.renew(second, { effectiveDate: "2027-07-05", number: "UL-4" });
  for (const terms of [[one], [one, linked], [linked, one]])
    for (const stage of ["renewed", "partial"]) await no(close(first, stage, ...terms), "UL-2: the next term on file could follow more than one policy.");
  await enough(first, "partial", linked);
  // Not on renewals of their own either, one after the other or at the same moment.
  const kept = await f.add(client.id, { ...day(6), number: "UL-6" });
  await f.act(await of(kept), "update", { notes: "Prefers mornings" });
  const twin = await copy("UL6", day(6));
  const six = await next("UL-6", { effectiveDate: "2027-07-06" });
  assert.notEqual((await of(kept)).id, (await of(twin)).id);
  for (const policies of [[kept], [twin], [kept, twin]])
    for (const result of await Promise.allSettled(policies.map((p) => close(p, "renewed", six)))) assert.equal(result.reason?.code, "replacement_required");
  await f.act(twin, "policy.void");
  await enough(kept, "renewed", six);

  // Two that were cancelled can't share one either, on one renewal or on two. One that was not has it.
  const stop = (p) => f.act(p, "policy.cancel", { effectiveDate: "2027-06-29", sourceReference: "Notice" });
  for (const [at, apart] of [[11, false], [12, true]]) {
    const [number, last] = [`UL-${at}`, { expirationDate: `2027-07-${at}` }];
    const a = await f.add(client.id, { ...last, number });
    if (apart) await f.act(await of(a), "update", { notes: "Prefers mornings" });
    const b = await copy(`UL${at}`, last);
    await f.act(await of(b), "update", { notes: "Prefers mornings" });
    assert.equal((await of(a)).id === (await of(b)).id, !apart);
    const term = await next(number, { effectiveDate: last.expirationDate });
    await stop(a);
    if (apart) await no(close(a, "renewed", term), `${number}: the next term on file could follow more than one policy.`);
    await stop(b);
    for (const p of [a, b]) await no(close(p, "renewed", term), "the next term on file could follow more than one policy.");
    // Without its copy, a person can count the one that was cancelled as renewed.
    if (!apart) continue;
    await f.act(await of(b), "renewal.close", { stage: "lost" }, "Entered twice.");
    await f.act(b, "policy.void");
    await enough(a, "renewed", term);
  }

  // A person decides whether a next term that began late, or lapsed, still is a renewal.
  for (const [at, change] of [
    ["policy.correct", { effectiveDate: "2027-07-20" }],
    ["policy.reinstate", { effectiveDate: "2027-07-20", sourceReference: "Paid" }],
  ].entries()) {
    const gap = await f.add(client.id, { ...day(7 + at), number: `UL-${7 + at}` });
    const term = await f.renew(gap, { effectiveDate: gap.data.expirationDate });
    if (at) await f.act(term, "policy.cancel", { effectiveDate: gap.data.expirationDate, sourceReference: "Not paid" });
    await f.act(term, ...change);
    assert.equal((await of(gap)).data.stage, "review");
    await enough(gap, "renewed", term);
  }
});

test("a policy that a person takes off a renewal gets its own right away if it still needs one", async (t) => {
  const f = await office(t, "2027-05-01");
  const of = async (policy) => (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policy.id));
  const edit = (renewal, policies, more = {}) => f.act(renewal, "update", { policyIds: policies.map(({ id }) => id), ...more });
  const later = async (day) => {
    f.clock.day = day;
    await f.open().processDueReminders(tenant);
  };
  let clients = 0;
  const household = async (...more) => {
    const client = await f.account({ name: `Fictional Household ${++clients}`, status: "active", serviceOwnerId: "producer-1" });
    const policies = [];
    for (const [at, data] of [{}, {}, ...more].entries()) policies.push(await f.add(client.id, { number: `TO-${clients}${at}`, ...data }));
    return [client, ...policies];
  };

  // The day before it ends, when the daily look has been and tomorrow it is history.
  const [, last, stays] = await household();
  await f.act((await of(last))[0], "update", { ownerId: "member-1", notes: "Prefers mornings" });
  await later("2027-06-30");
  const [theirs] = await edit((await of(last))[0], [stays]);
  const [own, ...more] = await of(last);
  assert.deepEqual([own.data.stage, own.data.policyIds, own.data.ownerId, own.data.followUpDate, more], ["review", [last.id], "member-1", "2027-06-30", []]);
  // Nothing else happens to either of them, and it can go back.
  for (const day of ["2027-06-30", "2027-07-01", "2027-07-02"]) {
    await later(day);
    assert.deepEqual([(await f.get(theirs)).version, (await of(last)).map(({ version }) => version)], [theirs.version, [own.version]]);
  }
  await edit(theirs, [stays, last]);
  assert.deepEqual([(await of(last)).map(({ id }) => id), Boolean((await f.get(own)).archivedAt)], [[theirs.id], true]);
  // Off again after it ended, it still has no outcome.
  await edit(theirs, [stays]);
  assert.deepEqual((await of(last)).map(({ id, data }) => [id, data.stage]), [[own.id, "review"]]);

  // Off one that opened by itself, it doesn't go back there. Both say what they are about.
  f.clock.day = "2027-05-01";
  const [client, home, cabin] = await household();
  const boat = await f.add(client.id, { number: "TO-BOAT", line: "Boat" });
  await f.renew(boat, { premiumCents: 270_000 });
  const about = "TO-BOAT: premium up 50% to $2,700.00. Review it with the client.";
  const [shared] = await of(home);
  assert.deepEqual([shared.data.policyIds, shared.data.nextAction], [[home.id, cabin.id, boat.id], about]);
  const without = (await edit(shared, [home])).find(({ id }) => id === shared.id);
  assert.deepEqual([without.data.title, without.data.nextAction], [`Renewal review · ${home.data.number} · Homeowners`, OPEN[0][1]]);
  assert.deepEqual(await f.seen(cabin), OPEN);
  // Its next term is on file, so what is left to do about it was up to the person.
  assert.deepEqual(await of(boat), []);
  // A question comes along with a policy that is added to one like that.
  const other = await f.add(client.id, { number: "TO-RV", line: "Recreational vehicle", expirationDate: "2027-07-09" });
  await f.renew(other, { effectiveDate: "2027-07-09", premiumCents: 270_000 });
  await edit((await of(home))[0], [home, other]);
  const [both] = await of(other);
  assert.deepEqual([(await of(home)).map(({ id }) => id), both.data.nextAction], [[both.id], about.replace("TO-BOAT", "TO-RV")]);
  // So does one about a policy that is taken off and gets its own.
  const [, open, asked] = await household();
  await f.act(await f.renew(asked), "policy.void");
  await edit((await of(asked))[0], [open]);
  assert.deepEqual([await f.seen(open), await f.seen(asked)], [OPEN, lost(asked.data.number)]);

  // A cancelled one and one that ended long ago need none. Nor does one with a person's renewal.
  const [, first, second, third, ended] = await household({ number: "TO-C" }, { number: "TO-E", expirationDate: "2027-05-02" });
  const [mine] = await of(first);
  await edit(mine, [first, second, third, ended], { notes: "Prefers mornings" });
  await f.act(third, "policy.cancel", { effectiveDate: "2027-05-01", sourceReference: "Notice" });
  await f.run("renewals", "create", { accountId: first.data.accountId, title: "Second look", policyIds: [second.id], expirationDate: "2027-07-01", nextAction: "Call" });
  f.clock.day = "2027-08-15";
  await edit(mine, [first]);
  assert.deepEqual([(await of(second)).map(({ data }) => data.title), await of(third), await of(ended)], [["Second look"], [], []]);

  // They go on from the renewal they were answered with, also when the rest of it was renewed.
  f.clock.day = "2027-05-01";
  for (const renewed of [false, true]) {
    const [, rest] = await household();
    if (renewed) await f.renew(rest);
    const [both] = await of(rest);
    const now = (await edit(both, [rest])).find(({ id }) => id === both.id);
    assert.deepEqual([now.data.title, now.data.stage], [`Renewal review · ${rest.data.number} · Homeowners`, renewed ? "renewed" : "review"]);
    await f.run("renewals", ...(renewed ? ["archive", {}] : ["update", { notes: "Prefers mornings" }]), now, "manager-1");
  }
});

test("a renewal closed or put away for a wrong end date doesn't stand in for the one of the right date", async (t) => {
  const f = await office(t, "2027-05-01");
  const day = async (value) => {
    f.clock.day = value;
    await f.open().processDueReminders(tenant);
  };
  const on = async (policy) => (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policy.id));
  const start = (policy) => f.act(policy, "policy.service", { type: "renewal", ownerId: "member-1", dueDate: f.clock.day, nextAction: "Call", notes: "" });
  const all = [];
  for (const end of [["renewal.close", { stage: "lost" }], ["archive"]])
    for (const [change, opens] of [[{ expirationDate: "2027-07-20" }, "2027-05-02"], [{ expirationDate: "2028-06-20" }, "2028-03-22"], [{ notes: "Checked" }]])
      // Corrected after someone was done with the renewal, or while they worked on it.
      for (const early of [false, true]) {
        const number = `WD-${all.length}`;
        const client = await f.account({ name: `Fictional ${number}`, status: "active" });
        const policy = await f.add(client.id, { number, expirationDate: "2027-06-20" });
        const [renewal] = await on(policy);
        if (early) await f.act(renewal, "update", { notes: "Check the end date" });
        const steps = [() => f.act(renewal, ...end), () => f.act(policy, "policy.correct", change)];
        // Whoever closes a renewal knows of a date that is weeks off by then. Years off, it was about another term.
        const needed = early && change.expirationDate < "2028" ? undefined : opens;
        all.push({ number, end: end[0], early, policy, change, opens: needed, steps: early ? steps.reverse() : steps });
      }
  const check = async () => {
    for (const { number, end, early, policy, change, opens } of all)
      assert.deepEqual(
        (await on(policy)).filter(({ data }) => data.stage === "review").map(({ data }) => data.expirationDate),
        opens <= f.clock.day ? [change.expirationDate] : [],
        `${number}, ${end}, ${Object.values(change)}, ${early ? "corrected first" : "corrected later"}, ${f.clock.day}`,
      );
  };
  for (const { steps } of all) await steps[0]();
  for (const { early, policy } of all) if (!early) await refused(start(policy), "servicing_state");
  await day("2027-05-02");
  for (const { steps } of all) await steps[1]();
  await check();
  // Too early for one to open by itself, but a person can start it.
  for (const one of all.filter(({ end, opens }) => end === "archive" && opens > f.clock.day)) {
    await start(one.policy);
    one.opens = f.clock.day;
  }
  for (const next of ["2028-03-21", "2028-03-22"]) {
    await day(next);
    await check();
  }
});

test("a renewal a person was done with stays as it is, and what happens to the policy afterwards gets another", async (t) => {
  const f = await office(t, "2027-05-01");
  const neighbor = await f.account({ name: "Fictional Neighbor", status: "active" });
  const on = async (policy) => (await f.list("renewals", "true")).filter((r) => r.data.policyIds.includes(policy.id));
  const change = (action, data) => (policy) => f.act(policy, action, data);
  const correct = (data) => change("policy.correct", data);
  const merge = async ({ data }) =>
    f.act({ kind: "accounts", id: data.accountId }, "account.consolidate", { targetId: neighbor.id, targetVersion: (await f.get(neighbor)).version });
  const [stop, back] = [change("policy.cancel", { effectiveDate: "2027-06-15", sourceReference: "Notice" }), change("policy.reinstate", { effectiveDate: "2027-06-15", sourceReference: "Paid" })];
  const [notice, withdrawn] = [change("policy.nonrenew", { noticeDate: "2027-05-01", sourceReference: "Notice" }), change("policy.withdrawNonrenewal", { sourceReference: "Letter" })];
  const renew = (data) => (policy) => f.renew(policy, data);
  const [onTime, late] = [renew({}), renew({ effectiveDate: "2027-07-20" })];
  const lose = (action, data) => (_, next) => f.act(next, action, typeof data === "function" ? data(next) : data);
  const close = (stage) => (renewal, next) => f.act(renewal, "renewal.close", { stage, replacementPolicyIds: next ? [next.id] : [] });
  const archive = (renewal) => f.act(renewal, "archive");
  const [away, home] = [correct({ accountId: neighbor.id }), (policy) => f.act(policy, "policy.correct", { accountId: policy.data.accountId })];
  const doneThere = async (policy) => archive((await on(policy)).find((r) => r.data.accountId === neighbor.id));
  const sentence = () => OPEN[0][1];
  const gapText = (number) => `${number}: the new term does not start when this one ends. Check the dates.`;
  // What came first, how a person was done with it, what happened since, and what the new one says if there is one.
  const cases = [
    ...[close("lost"), archive].flatMap((done) => [
      [null, done, [stop, back], sentence],
      ...[[away, home], [away, doneThere, home]].map((events) => [null, done, events, sentence]),
      // Near enough for one to open meanwhile, and too far away.
      ...["2027-07-20", "2028-07-01"].map((expirationDate) => [null, done, [correct({ expirationDate }), correct({ expirationDate: "2027-07-01" })], sentence]),
      [null, done, [notice], (number) => `The carrier is not renewing ${number}. Find a replacement.`],
      [notice, done, [withdrawn], sentence],
      [null, done, [late], gapText],
      [null, done, [onTime]],
      [null, done, [stop]],
      // Still the same client, now also by name.
      [null, done, [merge, away]],
      [null, done, [correct({ notes: "Corrected address" }), change("policy.endorse", { effectiveDate: "2027-05-01", premiumDeltaCents: 5_000, sourceReference: "Endorsement 1" })]],
    ]),
    // A next term that needed a review, one that left nothing to review, and one that began later, as the client agreed.
    ...[[renew({ premiumCents: 270_000 }), close("renewed")], [onTime, archive], [late, close("renewed")]].flatMap(([first, done]) => [
      [first, done, [lose("policy.void")], lostText],
      [first, done, [lose("policy.cancel", (next) => ({ effectiveDate: next.data.effectiveDate, sourceReference: "Not taken" }))], lostText],
      [first, done, [lose("policy.cancel", { effectiveDate: "2027-09-01", sourceReference: "Notice" })]],
      [first, done, [lose("policy.correct", { premiumCents: 300_000 })]],
    ]),
    [onTime, archive, [stop, back]],
    [late, close("renewed"), [stop, back], gapText],
    [onTime, archive, [lose("policy.correct", { effectiveDate: "2027-07-20" })], gapText],
  ];
  const all = [];
  for (const [at, [before, done, events, says]] of cases.entries()) {
    const number = `PD-${at}`;
    const client = await f.account({ name: `Fictional ${number}`, status: "active" });
    const policy = await f.add(client.id, { number });
    const given = await before?.(policy);
    const next = given?.id ? given : undefined;
    const [old] = await done((await on(policy))[0], next);
    all.push({ number, old, policy, next, events, says });
  }
  for (const { policy, next, events } of all) for (const event of events) await event(policy, next);
  for (const day of ["2027-05-01", "2027-05-02"]) {
    f.clock.day = day;
    await f.open().processDueReminders(tenant);
    for (const { number, old, policy, says } of all) {
      assert.equal((await f.get(old)).version, old.version, number);
      const more = (await on(policy)).filter((r) => r.id !== old.id && !r.archivedAt);
      assert.deepEqual(more.map(({ data }) => [data.accountId, data.expirationDate, data.stage, data.nextAction]), says ? [[policy.data.accountId, "2027-07-01", "review", says(number)]] : [], number);
    }
  }
  // OpenAMS keeps the new one in step, and a person can take it over.
  const [first, second] = all.filter(({ says }) => says === lostText);
  await f.renew(first.policy, { number: "PD-NEW" });
  assert.deepEqual((await on(first.policy)).map(({ data }) => data.stage).sort(), ["renewed", "renewed"]);
  const [open] = (await on(second.policy)).filter(({ data }) => data.stage === "review");
  const [taken] = await f.act(second.policy, "policy.service", { type: "renewal", ownerId: "member-1", dueDate: "2027-05-20", nextAction: "Find out why", notes: "" });
  assert.deepEqual([taken.id, (await on(second.policy)).length], [open.id, 2]);

  // The next term it was closed with is back, once a second one is voided. That was reviewed already.
  const twice = await f.add((await f.account({ name: "Fictional Twice", status: "active" })).id, { number: "PD-TWICE" });
  const kept = await f.renew(twice, { premiumCents: 270_000 });
  await close("renewed")((await on(twice))[0], kept);
  const copy = await f.renew(twice, { number: "PD-COPY", premiumCents: 270_000 });
  assert.deepEqual((await f.seen(twice)).sort(), [["renewed", ""], ["review", twoOf("PD-TWICE")]]);
  await f.act(copy, "policy.void");
  assert.deepEqual((await f.seen(twice)).map(([stage]) => stage), ["renewed", "archived"]);

  // One that was started long before the usual day.
  const early = await f.add((await f.account({ name: "Fictional Early", status: "active" })).id, { number: "PD-EARLY", expirationDate: "2027-12-01" });
  const next = await f.renew(early, { effectiveDate: "2027-12-01" });
  await f.act(early, "policy.service", { type: "renewal", ownerId: "member-1", dueDate: "2027-05-20", nextAction: "Send the offer", notes: "" });
  await close("renewed")((await on(early))[0], next);
  await f.act(next, "policy.void");
  assert.deepEqual((await on(early)).map(({ data }) => [data.stage, data.nextAction]).sort(), [["renewed", ""], ["review", lostText("PD-EARLY")]]);
});

test("a renewal says a policy was renewed for as long as it was, also when it is on another one by then", async (t) => {
  const f = await office(t, "2027-05-01");
  for (const [n, [added, ...more]] of [[false], [false, "Boat"], [true], [true, "Boat"]].entries()) {
    const client = await f.account({ name: `Fictional Second Look ${n}`, status: "active" });
    const policies = [];
    for (const line of ["Homeowners", ...more]) policies.push(await f.add(client.id, { number: `SL-${n}${line}`, line }));
    const [home, ...others] = policies;
    const next = await f.renew(home);
    for (const other of others) await f.renew(other);
    const on = async () => (await f.list("renewals", "true")).filter((r) => r.data.accountId === client.id);
    const [marked] = await on();
    // A person starts one of their own, or adds it to one that opened by itself for another policy.
    const flood = added && (await f.add(client.id, { number: `SL-${n}Flood`, line: "Flood" }));
    const [other] = flood
      ? await f.act((await on()).find(({ id }) => id !== marked.id), "update", { policyIds: [flood.id, home.id] })
      : await f.run("renewals", "create", { accountId: client.id, title: "Compare the coverages", policyIds: [home.id], expirationDate: "2027-07-01", nextAction: "Call" });
    const state = async () => {
      const [{ archivedAt, data }, { data: now }] = [await f.get(marked), await f.get(other)];
      assert.deepEqual([now.stage, now.policyIds, (await on()).length], ["review", other.data.policyIds, 2]);
      return [archivedAt ? "archived" : [data.stage, data.policyIds], now.nextAction];
    };
    const all = ["renewed", policies.map(({ id }) => id)];
    // Theirs stays as it is. The other one says what is left to do.
    const left = (text) => (added ? text : "Call");
    assert.deepEqual(await state(), [all, left(OPEN[0][1])]);
    await f.act(next, "policy.correct", { premiumCents: 300_000 });
    assert.deepEqual(await state(), [all, left(`${home.data.number}: premium up 66.7% to $3,000.00. Review it with the client.`)]);
    await f.act(next, "policy.void");
    assert.deepEqual(await state(), [others.length ? ["renewed", others.map(({ id }) => id)] : "archived", left(lostText(home.data.number))]);
  }

  const of = async (policy) => (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policy.id));
  // When both were marked renewed by then, only one of them is open for it again.
  const again = await f.account({ name: "Fictional Twice", status: "active" });
  const cabin = await f.add(again.id, { number: "SL-CABIN" });
  const term = await f.renew(cabin);
  const canoe = await f.add(again.id, { number: "SL-CANOE", line: "Boat" });
  await f.act((await of(canoe))[0], "update", { policyIds: [canoe.id, cabin.id] });
  await f.renew(canoe);
  assert.deepEqual((await of(cabin)).map(({ data }) => data.stage), ["renewed", "renewed"]);
  await f.act(term, "policy.void");
  assert.deepEqual((await of(cabin)).map(({ data }) => [data.stage, data.nextAction]), lost("SL-CABIN"));
  assert.equal((await of(canoe)).length, 1);

  // Open again for one of its policies, a renewal leaves out another that is on an open one by now.
  for (const [n, plan] of [{}, { notes: "Prefers mornings" }].entries()) {
    const { id } = await f.account({ name: `Fictional Left Out ${n}`, status: "active" });
    const [home, boat] = [await f.add(id, { number: `LO-${n}HOME` }), await f.add(id, { number: `LO-${n}BOAT`, line: "Boat" })];
    const homeNext = await f.renew(home);
    // The boat's next term is found by its number, until one is linked to it.
    const boatNext = [await f.add(id, { ...following, number: boat.data.number, line: "Boat" })];
    const flood = await f.add(id, { number: `LO-${n}FLOOD`, line: "Flood" });
    const both = [(await of(home))[0], (await of(flood))[0]];
    await f.act(both[1], "update", { policyIds: [flood.id, home.id], ...plan });
    const now = async () => (await Promise.all(both.map(f.get))).map(({ data }) => [data.stage, data.policyIds, data.nextAction]);
    const forBoat = ["review", [boat.id], lostText(boat.data.number)];
    boatNext.unshift(await f.renew(boat, { number: `LO-${n}LINKED` }));
    assert.deepEqual((await now())[0], ["renewed", [home.id, boat.id], ""]);
    for (const term of boatNext) await f.act(term, "policy.void");
    assert.deepEqual(await now(), [forBoat, ["review", [flood.id, home.id], OPEN[0][1]]]);
    await f.act(homeNext, "policy.void");
    assert.deepEqual(await now(), [forBoat, ["review", [flood.id, home.id], plan.notes ? OPEN[0][1] : lostText(home.data.number)]]);
  }
  // So it does when two of them open again at once.
  const shared = await f.account({ name: "Fictional Shared", status: "active" });
  const house = await f.add(shared.id, { number: "LO-HOUSE" });
  await f.renew(house);
  const drafts = [];
  for (const line of ["Boat", "Flood"]) {
    const other = await f.add(shared.id, { number: `LO-${line}`, line });
    await f.act((await of(other))[0], "update", { policyIds: [other.id, house.id] });
    await f.renew(other);
    drafts.push((await f.run("policies", "create", { ...issued, ...following, accountId: shared.id, number: `LO-${line}2`, line, previousPolicyId: other.id }))[0]);
  }
  assert.deepEqual((await of(house)).map(({ data }) => data.stage), ["renewed", "renewed", "renewed"]);
  await f.act(drafts[0], "policy.issueMany", { policies: drafts.map(({ id, version }) => ({ id, version })) });
  for (const id of [house.id, ...drafts.map(({ data }) => data.previousPolicyId)])
    assert.equal((await of({ id })).filter(({ data }) => data.stage === "review").length, 1);

  // One that is still open keeps a policy a person adds to it, also one they have on their own, and follows it.
  const client = await f.account({ name: "Fictional Both", status: "active" });
  const home = await f.add(client.id, { number: "SL-HOME" });
  const [theirs] = await f.act((await of(home))[0], "update", { notes: "Prefers mornings" });
  const boat = await f.add(client.id, { number: "SL-BOAT", line: "Boat" });
  const [open] = await of(boat);
  await f.act(open, "update", { policyIds: [boat.id, home.id] });
  assert.deepEqual((await of(home)).map(({ id }) => id).sort(), [open.id, theirs.id].sort());
  await f.act(home, "policy.cancel", { effectiveDate: "2027-06-15", sourceReference: "Notice" });
  assert.deepEqual([(await f.get(open)).data.policyIds, (await f.get(theirs)).version], [[boat.id], theirs.version]);
  // So does one with a cancelled policy, or with one whose next term they have reviewed.
  const flood = await f.add(client.id, { number: "SL-FLOOD", line: "Flood" });
  const next = await f.renew(flood, { premiumCents: 270_000 });
  await f.act(open, "update", { policyIds: [boat.id] });
  await f.run("renewals", "create", { accountId: client.id, title: "Flood", policyIds: [flood.id], expirationDate: "2027-07-01", nextAction: "Call" });
  await f.act((await of(flood))[0], "renewal.close", { stage: "renewed", replacementPolicyIds: [next.id] });
  await f.act(open, "update", { policyIds: [boat.id, home.id, flood.id] });
  assert.deepEqual((await f.get(open)).data.policyIds, [boat.id, home.id, flood.id]);
});

test("a renewal is not closed for what its policies said before someone changed them", async (t) => {
  const f = await office(t, "2027-05-01");
  const client = await f.account({ status: "active" });
  const day = { effectiveDate: "2027-06-15", sourceReference: "Notice" };
  const asSeen = async (policies) => (await Promise.all(policies.map(f.get))).map(({ id, version }) => ({ id, version }));
  let numbers = 0;
  for (const [change, first] of [
    [["policy.correct", { expirationDate: "2027-07-31" }]],
    [["policy.nonrenew", { noticeDate: "2027-05-01", sourceReference: "Notice" }]],
    [["policy.reinstate", day], ["policy.cancel", day]],
  ]) {
    const policies = [await f.add(client.id, { number: `AS-${++numbers}` }), await f.add(client.id, { number: `AS-${++numbers}` })];
    const [mine] = (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policies[0].id));
    // It is theirs, so OpenAMS doesn't change it when a policy on it changes.
    await f.act(mine, "update", { notes: "Prefers mornings" });
    if (first) await f.act(policies[1], ...first);
    const before = await asSeen(policies);
    await f.act(policies[1], ...change);
    const close = (seen) => f.act(mine, "renewal.close", { stage: "lost", policies: seen });
    await assert.rejects(close(before), { code: "stale_record", message: new RegExp(`^${policies[1].data.number} was changed`) });
    const [done] = await close(await asSeen(policies));
    assert.deepEqual([done.data.stage, "policies" in done.data], ["lost", false]);
  }
  // Nor for what the next term said that they chose.
  const policy = await f.add(client.id, { number: "AS-LATE" });
  const next = await f.renew(policy, { premiumCents: 270_000 });
  const [mine] = (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policy.id));
  const close = (policies) => f.act(mine, "renewal.close", { stage: "renewed", replacementPolicyIds: [next.id], policies });
  const before = await asSeen([policy, next]);
  await f.act(next, "policy.correct", { effectiveDate: "2027-07-15" });
  await refused(close(before), "stale_record");
  assert.equal((await close(await asSeen([policy, next])))[0].data.stage, "renewed");
});

test("the last policy leaves a renewal whose owner has left the agency", async (t) => {
  const left = people.find((p) => p.id === "producer-1");
  t.after(() => { left.active = true; });
  const f = await office(t, "2027-05-01");
  const neighbor = await f.account({ name: "Fictional Neighbor", status: "active" });
  const all = [];
  for (const [action, data] of [
    ["policy.cancel", { effectiveDate: "2027-06-15", sourceReference: "Sold" }],
    ["policy.void", {}],
    ["policy.correct", { accountId: neighbor.id }],
  ])
    for (const renewed of [false, true]) {
      const number = `OL-${all.length}`;
      const client = await f.account({ name: `Fictional ${number}`, status: "active", serviceOwnerId: "producer-1" });
      const policy = await f.add(client.id, { number });
      if (renewed) await f.add(client.id, { ...following, number });
      assert.deepEqual(await f.seen(policy), renewed ? DONE : OPEN);
      all.push({ action, data, renewed, policy });
    }
  left.active = false;
  for (const { action, data, renewed, policy } of all) {
    await f.act(policy, action, data);
    const [stage] = (await f.seen(policy))[0];
    // One that was renewed before it was cancelled was still renewed.
    assert.equal(stage, action === "policy.correct" ? "review" : renewed && action === "policy.cancel" ? "renewed" : "archived", action);
  }
});

test("clients put away get no renewal, never hold up the others, and get theirs when they are back", async (t) => {
  const f = await office(t, "2027-02-01");
  const former = [];
  for (const n of [1, 2, 3]) {
    const client = await f.account({ name: `Fictional Former ${n}`, status: "active" });
    former.push({ client, policy: await f.add(client.id, { number: `FC-${n}` }) });
  }
  const current = await f.account({ name: "Fictional Current", status: "active" });
  const policy = await f.add(current.id, { number: "FC-9", expirationDate: "2027-07-02" });
  await f.act(former[0].client, "archive");
  await f.act(former[1].client, "archive");
  f.clock.day = "2027-05-01";
  // The third is put away once the run has its list. It opens fewer at a time than are put away.
  await between(f.repository, 2, () => f.service.processDueReminders(tenant, 2), () => f.act(former[2].client, "archive"));
  assert.deepEqual(await f.seen(policy), OPEN);
  for (const one of former) assert.deepEqual(await f.seen(one.policy), []);

  await f.act(former[0].client, "restore");
  f.clock.day = "2027-05-02";
  await f.service.processDueReminders(tenant);
  assert.deepEqual(await Promise.all(former.map((one) => f.seen(one.policy))), [OPEN, [], []]);
});

test("a policy saved while the daily look is under way gets its renewal with the next run", async (t) => {
  const f = await office(t, "2027-02-01");
  const policy = await f.add((await f.account({ status: "active" })).id);
  f.clock.day = "2027-05-01";
  let first;
  await between(
    f.repository, 2, async () => { first = await f.service.processDueReminders(tenant); },
    () => f.act(policy, "policy.endorse", { effectiveDate: "2027-04-01", premiumDeltaCents: 5_000, sourceReference: "Endorsement 1" }),
  );
  assert.deepEqual([first.records.length, first.more, await f.seen(policy)], [0, true, []]);
  const second = await f.service.processDueReminders(tenant);
  assert.deepEqual([second.records.length, second.more, await f.seen(policy)], [1, false, OPEN]);
});

// Any order of changes, checked after each of them and each day against the rule as the guide describes it.
test("every policy about to end has its renewal, its next term or a person's decision, whatever happens first", async (t) => {
  let state = 20_270_501;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
  const one = (list) => list[Math.floor(random() * list.length)];
  const issuedNow = ({ archivedAt, data }) => !archivedAt && data.status !== "draft";
  const could = (next, { id, data: term }) => {
    const { data } = next;
    if (next.id === id || !issuedNow(next) || (data.cancellationDate && data.cancellationDate <= data.effectiveDate)) return false;
    return data.previousPolicyId
      ? data.previousPolicyId === id
      : ["accountId", "number", "line", "carrier"].every((field) => data[field] === term[field]) && data.effectiveDate === term.expirationDate;
  };
  /** The one policy a next term without a link belongs to. A cancelled one only has it when no other could. */
  const ownerOf = (policies, next) => {
    const all = policies.filter((p) => issuedNow(p) && could(next, p));
    const [only, ...more] = all.some((p) => p.data.status !== "cancelled") ? all.filter((p) => p.data.status !== "cancelled") : all;
    return more.length ? undefined : only?.id;
  };
  /** The next terms of a policy as the guide describes them. */
  const nextOf = (policies, term) => {
    const next = policies.filter((p) => could(p, term));
    const linked = next.filter((p) => p.data.previousPolicyId);
    return linked.length ? linked : next.filter((p) => ownerOf(policies, p) === term.id);
  };
  const inForce = ({ data }, day) =>
    data.effectiveDate <= day && day < data.expirationDate && !(data.cancellationDate && data.cancellationDate <= day) &&
    !data.reinstatements.some((r) => r.cancellationDate <= day && day < r.effectiveDate);

  // Any other refusal would be one of a change that is fine.
  const refusals = {
    any: ["not_found", "duplicate_record"],
    correct: ["policy_in_use", "overlapping_terms", "date_outside_term", "no_changes", "invalid_request"],
    void: ["policy_in_use"], cancel: ["invalid_request"], reinstate: ["date_outside_term"],
  };
  const trials = Number(process.env.RENEWAL_TRIALS ?? (backend === "sqlite" ? 18 : 2));
  const happened = new Set();
  let kinds;
  const missing = () => kinds.filter((kind) => !happened.has(kind));
  // A few more when a rare step hasn't come up yet.
  for (let trial = 0; trial < trials || (trials >= 18 && trial < 2 * trials && missing().length); trial++) {
    const f = await office(t, "2027-05-01");
    const clients = [await f.account({ status: "active" }), await f.account({ name: "Fictional Annex", status: "active" })];
    /** Everything is on one client and ends the same day, so a policy often is on several renewals. */
    const crowded = trial % 3 === 1;
    /** Two renewals with two policies each that are marked renewed. */
    const first = crowded ? ["add", "add", "finish", "add", "add", "finish"] : [];
    const log = [];
    /** Renewals a person worked on, with the version they left. */
    const theirs = new Map();
    /** Those a person closed or put away: the day, and when the policies ended that it was about. */
    const settled = new Map();
    const settle = async ({ id, version, data }) => {
      const near = (end) => Math.abs(Date.parse(end) - Date.parse(data.expirationDate)) <= 31 * 86_400_000;
      const ends = (await f.list("policies", "true")).filter((p) => data.policyIds.includes(p.id)).map((p) => [p.id, p.data.expirationDate]);
      theirs.set(id, version);
      settled.set(id, { day: f.clock.day, ends: new Map(ends.filter(([, end]) => near(end))) });
    };
    /** What a person would go by for each policy when it was last looked at. */
    const last = new Map();
    /** Policies that had an open renewal or a next term when they were last looked at. */
    let covered = new Set();
    /** Policies on a renewal that opened by itself when they were last looked at. */
    let listedBefore = new Set();
    /** The policies of renewals that were put away when they were last looked at. */
    let archived = new Map();
    let numbers = 0;
    const check = async (kind, changed) => {
      const what = `trial ${trial}: ${JSON.stringify(log)}`;
      const policies = await f.list("policies", "true");
      const renewals = await f.list("renewals", "true");
      const away = new Set((await f.list("accounts", "only")).map((a) => a.id));
      const renewed = (policy) => {
        const next = nextOf(policies, policy);
        return next.length === 1 && inForce(next[0], policy.data.expirationDate);
      };
      // A person was done with a renewal for as long as what they went by stays the same.
      const lost = new Set();
      for (const policy of policies) {
        const { id, data: { accountId, status, expirationDate, nonrenewal } } = policy;
        const next = nextOf(policies, policy).map((p) => p.id).sort();
        const unsure = !next.length && policies.some((p) => could(p, policy));
        const [was, is] = [last.get(id), { accountId, status, expirationDate, notice: !!nonrenewal, next, unsure, renewed: renewed(policy) }];
        last.set(id, is);
        if (was?.next.some((one) => !next.includes(one))) lost.add(id);
        if (was && JSON.stringify(was) !== JSON.stringify(is) && !away.has(accountId)) for (const { ends } of settled.values()) ends.delete(id);
      }
      /** The renewals a person has or had for this policy as it is now. */
      const byPerson = ({ id, data }) =>
        renewals.filter((r) => theirs.has(r.id) && r.data.accountId === data.accountId && r.data.policyIds.includes(id) && (settled.get(r.id)?.ends.get(id) ?? data.expirationDate) === data.expirationDate);
      // One that ended on another day by then gets the right one with the next daily look.
      const decided = (policy) =>
        byPerson(policy).some((r) => !settled.has(r.id) || settled.get(r.id).ends.has(policy.id) || settled.get(r.id).day === f.clock.day);
      for (const { id, version, archivedAt, data } of renewals) {
        const before = archivedAt ? null : archived.get(id);
        if (before) assert.ok(data.policyIds.some((policy) => before.includes(policy)), `came back for other policies, ${what}`);
        if (!data.checkIn) continue;
        assert.ok(data.policyIds.some((policy) => data.checkIn.reason.includes(policy)), `a check-in about other policies, ${what}`);
        // Open again, it is for the person who answered.
        if (!archivedAt && data.stage === "review" && !theirs.has(id)) theirs.set(id, version);
      }
      for (const [id, version] of theirs) assert.equal(renewals.find((r) => r.id === id).version, version, `changed by itself, ${what}`);
      const automatic = renewals.filter((r) => !r.archivedAt && !theirs.has(r.id));
      for (const { data } of automatic) {
        assert.ok(data.policyIds.length && new Set(data.policyIds).size === data.policyIds.length, `empty or repeated, ${what}`);
        const listed = data.policyIds.map((id) => policies.find((p) => p.id === id));
        for (const policy of listed)
          assert.deepEqual([policy.data.accountId, policy.data.expirationDate], [data.accountId, data.expirationDate], `another client or day, ${what}`);
        if (data.stage !== "renewed") continue;
        assert.ok(listed.every(renewed), `finished without a next term, ${what}`);
        assert.deepEqual(data.replacementPolicyIds, listed.map((p) => nextOf(policies, p)[0].id), `finished by another term, ${what}`);
      }
      archived = new Map(renewals.filter((r) => r.archivedAt).map(({ id, data }) => [id, data.policyIds]));
      const had = new Set([...covered, ...lost]);
      covered = new Set();
      const before = listedBefore;
      listedBefore = new Set(automatic.flatMap((r) => r.data.policyIds));
      for (const policy of policies) {
        const { id, data } = policy;
        if (policy.archivedAt || data.status === "draft") continue;
        const own = automatic.filter((r) => r.data.policyIds.includes(id));
        // A person can add it to an open one after another was marked renewed.
        assert.ok(own.filter((r) => r.data.stage === "review").length < 2, `two open renewals, ${what}`);
        const days = (Date.parse(data.expirationDate) - Date.parse(f.clock.day)) / 86_400_000;
        // One that has ended keeps what it had. One recorded after its end is history.
        const due = days > 0 ? days <= 90 : days > -90 && had.has(id);
        if (data.status === "active" && !away.has(data.accountId) && !decided(policy) && due && !renewed(policy))
          assert.deepEqual(own.map((r) => r.data.stage), ["review"], `no open renewal for ${data.number}, ${what}`);
        // Only a person puts one of those on a renewal again.
        if (kind !== "regroup" && !before.has(id) && byPerson(policy).some((r) => settled.get(r.id)?.ends.has(id) && r.data.expirationDate === data.expirationDate))
          assert.equal(own.length, 0, `another renewal for ${data.number}, which a person was done with, ${what}`);
        if (days <= 0 && !had.has(id) && !(kind === "reinstate" && changed === id)) assert.equal(own.length, 0, `a renewal for history, ${what}`);
        const open = renewals.some((r) => theirs.has(r.id) && !r.archivedAt && r.data.stage === "review" && r.data.accountId === data.accountId && r.data.policyIds.includes(id));
        if (own.length || open || renewed(policy) || (data.status === "cancelled" && had.has(id))) covered.add(id);
      }
    };
    const again = () => ({ effectiveDate: `2026-08-${10 + (++numbers % 20)}` });
    /** Drafts of some of these terms, in any order, then all issued at once. */
    const batch = async (data, ...all) => {
      const drafts = [];
      for (const terms of [...all, { ...following, effectiveDate: data.expirationDate }])
        if (random() < 0.8) drafts.splice(Math.floor(random() * (drafts.length + 1)), 0, (await f.run("policies", "create", { ...issued, ...data, ...terms }))[0]);
      if (drafts.length) await f.act(drafts[0], "policy.issueMany", { policies: drafts.map(({ id, version }) => ({ id, version })) });
    };
    const steps = {
      add: () => f.add(crowded ? clients[0].id : one(clients).id, { number: `RS-${++numbers}`, expirationDate: crowded ? "2027-07-01" : one(["2027-05-12", "2027-05-20", "2027-07-01", "2027-07-02", "2027-08-10", "2027-08-25"]) }),
      batch: () => batch({ accountId: one(clients).id, number: `RS-${++numbers}`, expirationDate: one(["2027-04-20", "2027-05-20", "2027-07-01", "2027-07-02", "2027-08-25"]) }, {}, again()),
      copies: ({ data: { accountId, number, line, carrier, expirationDate } }) => batch({ accountId, number, line, carrier, expirationDate }, again(), again(), again()),
      copy: ({ data }) => f.add(data.accountId, { number: data.number, line: data.line, ...again(), expirationDate: data.expirationDate }),
      renew: (p) => f.renew(p, { number: one([p.data.number, `RS-${++numbers}`]), effectiveDate: p.data.expirationDate, premiumCents: one([180_000, 180_000, 230_000]) }),
      type: ({ data }) => f.add(data.accountId, { ...following, number: data.number, line: data.line, effectiveDate: data.expirationDate }),
      draft: ({ data }) => f.run("policies", "create", { accountId: data.accountId, number: data.number, line: data.line, carrier: data.carrier, premiumCents: 180_000, effectiveDate: data.expirationDate, expirationDate: "2028-07-01" }),
      issue: (p) => f.act(p, "policy.issue", { sourceReference: "Declarations" }),
      cancel: (p) => f.act(p, "policy.cancel", { effectiveDate: p.data.effectiveDate, sourceReference: "Notice" }),
      reinstate: (p) => f.act(p, "policy.reinstate", { effectiveDate: one([p.data.cancellationDate, p.data.cancellationDate.replace(/..$/, "20")]), sourceReference: "Paid" }),
      void: (p) => f.act(p, "policy.void"),
      notice: (p) => f.act(p, p.data.nonrenewal ? "policy.withdrawNonrenewal" : "policy.nonrenew", { sourceReference: "Notice", ...(!p.data.nonrenewal && { noticeDate: f.clock.day }) }),
      correct: async (p) => f.act(p, "policy.correct", one([
        { number: `RS-${++numbers}` }, { number: one(await f.list("policies")).data.number }, { line: p.data.line === "Homeowners" ? "Flood" : "Homeowners" }, { premiumCents: one([175_000, 240_000]) },
        { accountId: clients.find((c) => c.id !== p.data.accountId).id }, { expirationDate: p.data.expirationDate.replace(/..$/, one(["01", "02", "15"])) },
        { expirationDate: p.data.expirationDate.replace(/-..-/, one(["-06-", "-07-", "-08-"])) },
        { effectiveDate: p.data.effectiveDate.replace(/..$/, one(["01", "02", "15"])) }, { notes: `Note ${++numbers}` },
      ])),
      // A person starts working on a renewal, or is done with it. One that is marked renewed can still be put away.
      person: async (p) => {
        const mine = (await f.list("renewals")).find((r) => r.data.policyIds.includes(p.id) && !theirs.has(r.id));
        if (!mine) return;
        const [saved] = await one([
          () => f.act(mine, "archive"),
          ...(mine.data.stage === "review" ? [
            () => f.act(mine, "update", { nextAction: "Call before noon" }),
            () => f.act(mine, "renewal.close", { stage: "lost" }, "Placed elsewhere. Coverages were not compared."),
          ] : []),
        ])();
        if (saved.archivedAt || saved.data.stage === "lost") await settle(saved);
        else theirs.set(saved.id, saved.version);
      },
      // A person takes a policy off a renewal, or adds it and others that end the same day. It stays whose it was.
      regroup: async (p) => {
        const renewals = await f.list("renewals");
        const on = (policy, stage) => (r) => r.data.policyIds.includes(policy.id) && r.data.stage === stage && !settled.has(r.id);
        let mine = renewals.find(on(p, "review"));
        // One that was marked renewed goes on the renewal of another policy.
        if (!mine && renewals.some(on(p, "renewed"))) {
          const other = await f.add(p.data.accountId, { number: `RS-${++numbers}`, expirationDate: p.data.expirationDate });
          mine = (await f.list("renewals")).find(on(other, "review"));
        }
        if (!mine) return;
        const { accountId, expirationDate, policyIds, checkIn } = mine.data;
        const rest = checkIn ? [] : policyIds.filter((id) => id !== p.id);
        const same = (await f.list("policies")).filter(
          ({ id, data }) => data.status !== "draft" && data.accountId === accountId && data.expirationDate === expirationDate && !renewals.some((r) => settled.has(r.id) && r.data.policyIds.includes(id)),
        );
        const chosen = policyIds.includes(p.id) && rest.length && random() < 0.6 ? rest : [...new Set([...policyIds, ...same.map(({ id }) => id).filter((id) => id === p.id || random() < 0.5)])];
        await f.act(mine, "update", { policyIds: chosen });
        const { data } = await f.get(mine);
        assert.deepEqual([...policyIds, ...chosen].filter((id) => chosen.includes(id) !== data.policyIds.includes(id)), [], `undid what a person chose, ${JSON.stringify(log)}`);
        for (const id of chosen) covered.add(id);
        if (theirs.has(mine.id)) theirs.set(mine.id, (await f.get(mine)).version);
      },
      // Every policy that is left on a renewal is renewed as before.
      finish: async (p) => {
        const mine = (await f.list("renewals")).find((r) => r.data.policyIds.includes(p.id) && r.data.stage === "review");
        const left = (await f.list("policies")).filter(({ id, data }) => mine?.data.policyIds.includes(id) && data.status === "active" && !mine.data.findings.some((x) => x.policyId === id));
        for (const one of left) await f.renew(one, { number: `RS-${++numbers}`, effectiveDate: one.data.expirationDate });
      },
      // The next term of one of them falls away after that.
      lose: async () => {
        const marked = one((await f.list("renewals")).filter((r) => r.data.stage === "renewed" && !settled.has(r.id)));
        if (marked) await f.act({ kind: "policies", id: one(marked.data.replacementPolicyIds) }, "policy.void");
      },
      // Closed with all that belongs to its policies. What another policy could have as well is refused.
      close: async (p) => {
        const mine = (await f.list("renewals")).find((r) => r.data.policyIds.includes(p.id) && r.data.stage === "review");
        if (!mine) return;
        const policies = await f.list("policies", "true");
        const active = (terms) => terms.filter(({ data }) => data.status === "active").map(({ id }) => id);
        const listed = mine.data.policyIds.map((id) => policies.find((policy) => policy.id === id));
        const own = listed.map((policy) => active(nextOf(policies, policy)));
        const wide = [...new Set(listed.flatMap((policy) => active(policies.filter((next) => could(next, policy)))))];
        const close = (stage, replacementPolicyIds) => f.act(mine, "renewal.close", { stage, replacementPolicyIds }, "Agreed by phone.");
        if (wide.length && own.some((terms) => !terms.length)) await refused(close("renewed", wide), "replacement_required");
        if (!own.flat().length) return;
        const [saved] = await close(own.every((terms) => terms.length) ? "renewed" : "partial", own.flat());
        await settle(saved);
      },
      answer: async (p) => {
        const done = (await f.list("renewals")).find((r) => r.data.policyIds.includes(p.id) && r.data.stage === "renewed" && !r.data.checkIn);
        if (!done) return;
        const [saved] = await f.act(done, "renewal.checkIn", { sideMessage: "no", spreadsheet: "no", previousSystem: "yes", reason: done.data.policyIds.join(" ").slice(0, 500) });
        if (theirs.has(saved.id)) theirs.set(saved.id, saved.version);
      },
      away: (p) => f.act(clients.find((c) => c.id === p.data.accountId), "archive"),
      back: (p) => f.act(clients.find((c) => c.id === p.data.accountId), "restore"),
    };
    kinds = Object.keys(steps);
    for (let step = 0; step < 36; step++) {
      const policies = (await f.list("policies")).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.data.number.localeCompare(b.data.number));
      const policy = one(policies);
      const status = policy?.data.status;
      const ends = policy?.data.expirationDate < "2028";
      const kind = !policy ? "add"
        : first[step] ? first[step]
        : (await f.get(clients.find((c) => c.id === policy.data.accountId))).archivedAt ? one(["back", "back", "void", "add"])
          : status === "draft" ? one(["issue", "void", "issue"])
            : status === "cancelled" ? one(["reinstate", "reinstate", "void", "close"])
              : crowded ? one(ends ? ["add", "renew", "finish", "finish", "regroup", "regroup", "regroup", "person", "close", "notice"] : ["lose", "lose", "lose", "cancel", "correct"])
                : one(["add", "batch", "correct", "correct", "correct", "cancel", "void", "notice", "person", "regroup", "away", ...(ends ? ["copy", "copies", "renew", "renew", "type", "type", "draft", "draft", "close", "answer", "answer"] : [])]);
      log.push(policy ? [kind, policy.data.number, policy.data.effectiveDate] : [kind]);
      try {
        await steps[kind](policy);
        happened.add(kind);
      } catch (error) {
        // The product may refuse a step, never fail at it.
        if (![...refusals.any, ...(refusals[kind] ?? [])].includes(error.code)) throw Object.assign(error, { log });
        log.at(-1).push(error.code);
      }
      // A client who is back gets what opened meanwhile with the next daily look.
      if (kind !== "back") await check(kind, policy?.id);
      f.clock.day = new Date(Date.parse(f.clock.day) + 86_400_000).toISOString().slice(0, 10);
      await f.service.processDueReminders(tenant);
      await check();
      assert.deepEqual((await f.open().processDueReminders(tenant)).records, [], "nothing is left for a second run");
    }
  }
  if (trials >= 18) assert.deepEqual(missing(), [], "never happened");
});
