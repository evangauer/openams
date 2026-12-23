// Which policies need a renewal, and which next term renews them. Runs on both storage adapters.
import assert from "node:assert/strict";
import { test } from "node:test";
import { policiesToRenew } from "../dist/renewal-opening.js";
import { between, following, issued, office, people, refused, tenant } from "./support/agency.mjs";
import { backend } from "./support/backend.mjs";

const OPEN = [["review", "Review the expiring policy with the client."]];
const DONE = [["renewed", ""]];
const says = (text) => [["review", text]];
const lost = (number) => says(`${number} no longer has a next term. Check with the client.`);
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
      }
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

test("a person can close a renewal with a next term that has no link to the policy", async (t) => {
  const f = await office(t, "2027-05-01");
  const client = await f.account({ status: "active" });
  const next = (number, data) => f.add(client.id, { ...following, number, premiumCents: 270_000, ...data });
  const about = async (policy) => (await f.list("renewals")).find((r) => r.data.policyIds.includes(policy.id));
  const close = async (policy, stage, ...terms) =>
    f.act(await about(policy), "renewal.close", { stage, replacementPolicyIds: terms.map(({ id }) => id) }, "Agreed by phone.");
  const enough = async (policy, stage, ...terms) => {
    const [{ data }] = await close(policy, stage, ...terms);
    assert.deepEqual([data.stage, data.replacementPolicyIds], [stage, [...new Set(terms.map(({ id }) => id))]]);
  };

  const policy = await f.add(client.id, { number: "UL-1" });
  const [own, late, foreign] = [await next("UL 1"), await next("UL1", { effectiveDate: "2027-07-02" }), await next("ZZ-1")];
  for (const other of [late, foreign]) await refused(close(policy, "renewed", other), "replacement_required");
  await enough(policy, "renewed", own);

  // One next term stands for one policy, also when it could follow either.
  const same = { expirationDate: "2027-07-05" };
  const [first, second] = [await f.add(client.id, { ...same, number: "UL-2" }), await f.add(client.id, { ...same, number: "UL2", effectiveDate: "2026-08-01" })];
  const [one, two] = [await next("UL-2", { effectiveDate: "2027-07-05" }), await next("UL-3", { effectiveDate: "2027-07-05" })];
  for (const terms of [[one], [one, one], [one, two]]) await refused(close(first, "renewed", ...terms), "replacement_required");
  await refused(close(first, "partial", one, two), "replacement_required");
  const linked = await f.renew(second, { effectiveDate: "2027-07-05", number: "UL-4" });
  await refused(close(first, "partial", one, linked), "replacement_required");
  await enough(first, "renewed", one, linked);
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
  const inForce = ({ data }, day) =>
    data.effectiveDate <= day && day < data.expirationDate && !(data.cancellationDate && data.cancellationDate <= day) &&
    !data.reinstatements.some((r) => r.cancellationDate <= day && day < r.effectiveDate);

  // Any other refusal would be one of a change that is fine.
  const refusals = {
    any: ["not_found", "duplicate_record"],
    correct: ["policy_in_use", "overlapping_terms", "date_outside_term", "no_changes", "invalid_request"],
    void: ["policy_in_use"], cancel: ["invalid_request"], reinstate: ["date_outside_term"],
  };
  const trials = Number(process.env.RENEWAL_TRIALS ?? (backend === "sqlite" ? 12 : 2));
  const happened = new Set();
  let kinds;
  for (let trial = 0; trial < trials; trial++) {
    const f = await office(t, "2027-05-01");
    const clients = [await f.account({ status: "active" }), await f.account({ name: "Fictional Annex", status: "active" })];
    const log = [];
    /** Renewals a person worked on, with the version they left. */
    const theirs = new Map();
    /** Policies that had an open renewal or a next term when they were last looked at. */
    let covered = new Set();
    let numbers = 0;
    const check = async () => {
      const what = `trial ${trial}: ${JSON.stringify(log)}`;
      const policies = await f.list("policies", "true");
      const renewals = await f.list("renewals", "true");
      const away = new Set((await f.list("accounts", "only")).map((a) => a.id));
      const nextOf = (term) => {
        const next = policies.filter((p) => could(p, term));
        const linked = next.filter((p) => p.data.previousPolicyId);
        return linked.length
          ? linked
          : next.filter((p) => !policies.some((o) => o.id !== term.id && issuedNow(o) && o.data.status !== "cancelled" && could(p, o)));
      };
      // One on a client the policy was on before has no say.
      const decided = ({ id, data }) =>
        renewals.some((r) => theirs.has(r.id) && r.data.accountId === data.accountId && r.data.policyIds.includes(id));
      const renewed = (policy) => {
        const next = nextOf(policy);
        return next.length === 1 && inForce(next[0], policy.data.expirationDate);
      };
      for (const [id, version] of theirs) assert.equal(renewals.find((r) => r.id === id).version, version, `changed by itself, ${what}`);
      const automatic = renewals.filter((r) => !r.archivedAt && !theirs.has(r.id));
      for (const { data } of automatic) {
        assert.ok(data.policyIds.length && new Set(data.policyIds).size === data.policyIds.length, `empty or repeated, ${what}`);
        const listed = data.policyIds.map((id) => policies.find((p) => p.id === id));
        for (const policy of listed)
          assert.deepEqual([policy.data.accountId, policy.data.expirationDate], [data.accountId, data.expirationDate], `another client or day, ${what}`);
        if (data.stage !== "renewed") continue;
        assert.ok(listed.every(renewed), `finished without a next term, ${what}`);
        assert.deepEqual(data.replacementPolicyIds, listed.map((p) => nextOf(p)[0].id), `finished by another term, ${what}`);
      }
      const had = covered;
      covered = new Set();
      for (const policy of policies) {
        const { id, data } = policy;
        if (policy.archivedAt || data.status === "draft") continue;
        const own = automatic.filter((r) => r.data.policyIds.includes(id));
        assert.ok(own.length < 2, `two renewals, ${what}`);
        const days = (Date.parse(data.expirationDate) - Date.parse(f.clock.day)) / 86_400_000;
        // One that has ended keeps what it had. One recorded after its end is history.
        const due = days > 0 ? days <= 90 : days > -90 && had.has(id);
        if (data.status === "active" && !away.has(data.accountId) && !decided(policy) && due && !renewed(policy))
          assert.deepEqual(own.map((r) => r.data.stage), ["review"], `no open renewal for ${data.number}, ${what}`);
        if (own.length || renewed(policy) || (data.status === "cancelled" && had.has(id))) covered.add(id);
      }
    };
    /** Drafts of a policy, its copy and its next term, in any order, then all issued at once. */
    const batch = async (accountId, data) => {
      const drafts = [];
      for (const terms of [{}, { effectiveDate: `2026-08-${10 + (++numbers % 20)}` }, { ...following, effectiveDate: data.expirationDate }])
        if (random() < 0.8) drafts.splice(Math.floor(random() * (drafts.length + 1)), 0, (await f.run("policies", "create", { ...issued, ...data, accountId, ...terms }))[0]);
      if (drafts.length) await f.act(drafts[0], "policy.issueMany", { policies: drafts.map(({ id, version }) => ({ id, version })) });
    };
    const steps = {
      add: () => f.add(one(clients).id, { number: `RS-${++numbers}`, expirationDate: one(["2027-05-12", "2027-05-20", "2027-07-01", "2027-07-02", "2027-08-10", "2027-08-25"]) }),
      batch: () => batch(one(clients).id, { number: `RS-${++numbers}`, expirationDate: one(["2027-05-20", "2027-07-01", "2027-07-02", "2027-08-25"]) }),
      copy: ({ data }) => f.add(data.accountId, { number: data.number, line: data.line, effectiveDate: `2026-08-${10 + (++numbers % 20)}`, expirationDate: data.expirationDate }),
      renew: (p) => f.renew(p, { number: one([p.data.number, `RS-${++numbers}`]), effectiveDate: p.data.expirationDate, premiumCents: one([180_000, 180_000, 230_000]) }),
      type: ({ data }) => f.add(data.accountId, { ...following, number: data.number, line: data.line, effectiveDate: data.expirationDate }),
      draft: ({ data }) => f.run("policies", "create", { accountId: data.accountId, number: data.number, line: data.line, carrier: data.carrier, premiumCents: 180_000, effectiveDate: data.expirationDate, expirationDate: "2028-07-01" }),
      issue: (p) => f.act(p, "policy.issue", { sourceReference: "Declarations" }),
      cancel: (p) => f.act(p, "policy.cancel", { effectiveDate: p.data.effectiveDate, sourceReference: "Notice" }),
      reinstate: (p) => f.act(p, "policy.reinstate", { effectiveDate: one([p.data.cancellationDate, p.data.cancellationDate.replace(/..$/, "20")]), sourceReference: "Paid" }),
      void: (p) => f.act(p, "policy.void"),
      notice: (p) => f.act(p, p.data.nonrenewal ? "policy.withdrawNonrenewal" : "policy.nonrenew", { sourceReference: "Notice", ...(!p.data.nonrenewal && { noticeDate: f.clock.day }) }),
      correct: (p) => f.act(p, "policy.correct", one([
        { number: `RS-${++numbers}` }, { line: p.data.line === "Homeowners" ? "Flood" : "Homeowners" }, { premiumCents: one([175_000, 240_000]) },
        { accountId: clients.find((c) => c.id !== p.data.accountId).id }, { expirationDate: p.data.expirationDate.replace(/..$/, one(["01", "02", "15"])) },
        { effectiveDate: p.data.effectiveDate.replace(/..$/, one(["01", "02", "15"])) }, { notes: `Note ${++numbers}` },
      ])),
      person: async (p) => {
        const mine = (await f.list("renewals")).find((r) => r.data.policyIds.includes(p.id) && r.data.stage === "review" && !theirs.has(r.id));
        if (!mine) return;
        const [saved] = await one([
          () => f.act(mine, "update", { nextAction: "Call before noon" }),
          () => f.act(mine, "archive"),
          () => f.act(mine, "renewal.close", { stage: "lost" }, "Placed elsewhere. Coverages were not compared."),
        ])();
        theirs.set(saved.id, saved.version);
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
        : (await f.get(clients.find((c) => c.id === policy.data.accountId))).archivedAt ? one(["back", "back", "void", "add"])
          : status === "draft" ? one(["issue", "void", "issue"])
            : status === "cancelled" ? one(["reinstate", "reinstate", "void"])
              : one(["add", "batch", "correct", "correct", "correct", "cancel", "void", "notice", "person", "away", ...(ends ? ["copy", "renew", "renew", "type", "type", "draft"] : [])]);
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
      if (kind !== "back") await check();
      f.clock.day = new Date(Date.parse(f.clock.day) + 86_400_000).toISOString().slice(0, 10);
      await f.service.processDueReminders(tenant);
      await check();
      assert.deepEqual((await f.open().processDueReminders(tenant)).records, [], "nothing is left for a second run");
    }
  }
  if (trials >= 12) assert.deepEqual(kinds.filter((kind) => !happened.has(kind)), [], "never happened");
});
