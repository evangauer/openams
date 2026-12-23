// Which policies need a renewal, and which next term renews them. Runs on both storage adapters.
import assert from "node:assert/strict";
import { test } from "node:test";
import { between, following, office, people, tenant } from "./support/agency.mjs";
import { backend } from "./support/backend.mjs";

const OPEN = [["review", "Review the expiring policy with the client."]];
const DONE = [["renewed", ""]];
const says = (text) => [["review", text]];
const lost = (number) => says(`${number} no longer has a next term. Check with the client.`);
const cancel = ["policy.cancel", { effectiveDate: "2027-07-01", sourceReference: "Not taken" }];

test("a next term that two policies could claim renews neither, until only one is left", async (t) => {
  const f = await office(t, "2027-02-01");
  const client = await f.account({ status: "active" });
  // Entered twice, the second time without the dash and with another first day.
  const twice = async (number) => [
    await f.add(client.id, { number }),
    await f.add(client.id, { number: number.replace("-", ""), effectiveDate: "2026-08-01" }),
  ];
  const [first, copy] = await twice("TW-1");
  await f.add(client.id, { ...following, number: "TW-1" });
  f.clock.day = "2027-05-01";
  await f.service.processDueReminders(tenant);
  for (const policy of [first, copy]) assert.deepEqual(await f.seen(policy), OPEN);
  // The same when the renewals are open already.
  const [second, other] = await twice("TW-2");
  await f.add(client.id, { ...following, number: "TW-2" });
  for (const policy of [second, other]) assert.deepEqual(await f.seen(policy), OPEN);
  // Once a mistake is taken out, the next term is the other one's.
  await f.act(copy, "policy.void");
  await f.act(other, "policy.correct", { number: "TW-3" });
  assert.deepEqual((await f.list("renewals")).flatMap((r) => r.data.findings.map((x) => x.policyId)).sort(), [first.id, second.id].sort());

  // One that is renewed stays renewed when a copy of it turns up. The copy needs a look.
  const neighbor = await f.account({ name: "Fictional Neighbor", status: "active" });
  const kept = await f.add(neighbor.id, { number: "TW-4" });
  await f.add(neighbor.id, { ...following, number: "TW-4" });
  assert.deepEqual(await f.seen(kept), DONE);
  const late = await f.add(neighbor.id, { number: "TW4", effectiveDate: "2026-08-01" });
  assert.deepEqual([await f.seen(kept), await f.seen(late)], [DONE, OPEN]);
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

test("a person's outcome stays, also in the words OpenAMS uses", async (t) => {
  const f = await office(t, "2027-05-01");
  const client = await f.account({ status: "active" });
  for (const [n, reason] of ["Agreed by phone.", "Agreed by phone. Coverages were not compared."].entries()) {
    const policy = await f.add(client.id, { number: `PO-${n}`, expirationDate: `2027-07-0${n + 1}` });
    const [renewal] = (await f.list("renewals")).filter((r) => r.data.policyIds.includes(policy.id));
    await f.act(renewal, "update", { nextAction: "Send documents", notes: "Prefers mornings" });
    const next = await f.renew(policy, { effectiveDate: policy.data.expirationDate });
    await f.act(renewal, "renewal.close", { stage: "renewed", replacementPolicyIds: [next.id] }, reason);
    await f.act(next, "policy.void");
    const { data } = await f.get(renewal);
    assert.deepEqual([data.stage, data.outcomeReason, data.notes], ["renewed", reason, "Prefers mornings"]);
  }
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

  const trials = Number(process.env.RENEWAL_TRIALS ?? (backend === "sqlite" ? 12 : 2));
  const happened = new Set();
  let kinds;
  for (let trial = 0; trial < trials; trial++) {
    const f = await office(t, "2027-05-01");
    const clients = [await f.account({ status: "active" }), await f.account({ name: "Fictional Annex", status: "active" })];
    const log = [];
    /** Renewals a person worked on, with the version they left. */
    const theirs = new Map();
    let numbers = 0;
    const check = async () => {
      const what = `trial ${trial}: ${JSON.stringify(log)}`;
      const policies = await f.list("policies", "true");
      const renewals = await f.list("renewals", "true");
      const away = new Set((await f.list("accounts", "only")).map((a) => a.id));
      const nextOf = (term, known) => {
        const next = policies.filter((p) => could(p, term));
        const linked = next.filter((p) => p.data.previousPolicyId);
        if (linked.length) return linked;
        if (next.some((p) => p.id === known)) return next.filter((p) => p.id === known);
        return next.filter((p) => !policies.some((o) => o.id !== term.id && issuedNow(o) && o.data.status !== "cancelled" && could(p, o)));
      };
      const listing = (policy) => renewals.filter((r) => r.data.policyIds.includes(policy.id));
      const known = (policy) =>
        listing(policy).filter((r) => !r.archivedAt).flatMap((r) => r.data.findings).find((x) => x.policyId === policy.id)?.nextPolicyId;
      const renewed = (policy) => {
        const next = nextOf(policy, known(policy));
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
        assert.deepEqual(data.replacementPolicyIds, listed.map((p) => nextOf(p, known(p))[0].id), `finished by another term, ${what}`);
      }
      for (const policy of policies) {
        const { data } = policy;
        if (policy.archivedAt || data.status !== "active" || away.has(data.accountId) || data.expirationDate <= f.clock.day) continue;
        const own = automatic.filter((r) => r.data.policyIds.includes(policy.id));
        assert.ok(own.length < 2, `two renewals, ${what}`);
        const open = Date.parse(data.expirationDate) - Date.parse(f.clock.day) <= 90 * 86_400_000;
        if (listing(policy).some((r) => theirs.has(r.id)) || !open) continue;
        if (!renewed(policy)) assert.deepEqual(own.map((r) => r.data.stage), ["review"], `no open renewal for ${data.number}, ${what}`);
      }
    };
    const steps = {
      add: () => f.add(one(clients).id, { number: `RS-${++numbers}`, expirationDate: one(["2027-07-01", "2027-07-02", "2027-08-10", "2027-08-25"]) }),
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
              : one(["add", "correct", "correct", "correct", "cancel", "void", "notice", "person", "away", ...(ends ? ["copy", "renew", "renew", "type", "type", "draft"] : [])]);
      log.push(policy ? [kind, policy.data.number, policy.data.effectiveDate] : [kind]);
      try {
        await steps[kind](policy);
        happened.add(kind);
      } catch (error) {
        // The product may refuse a step, never fail at it.
        if (!error.code || error.status >= 500) throw error;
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
