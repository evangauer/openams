import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { setup, source } from "./support/submission-fixture.mjs";

const day = new Date().toISOString().slice(0, 10);
/** January 1, counted in years from this one: the terms run from this one to the one after next. */
const january = (years) => `${Number(day.slice(0, 4)) + years}-01-01`;
const next = january(2);
const actor = "member-1";
const command = (record, action, data, reason = "Fixture review") => ({
  id: randomUUID(),
  kind: record.kind,
  recordId: record.id,
  expectedVersion: record.version,
  action,
  data,
  reason,
});
const saved = (result, kind) => result.records.find((r) => r.kind === kind);
const term = (p) => ({ policyId: p.id, policyVersion: p.version });
const start = (p) => ({
  type: "start",
  ...term(p),
  producerId: actor,
  markets: [p.data.carrier, "Fixture Alternative"],
  dueDate: day,
});
const review = (p, d) => ({
  type: "review",
  ...term(p),
  opportunityVersion: d.version,
  reviewed: true,
  exposures: { status: "received", note: "Internal equipment list E-16" },
  losses: { status: "waived", note: "Internal waiver W-11" },
});
const draft = (p, d) => ({
  type: "draft",
  ...term(p),
  opportunityVersion: d.version,
  number: "NEW-31",
  billing: "direct",
  reviewed: true,
});
const finish = (...deals) => ({
  type: "finish",
  reviewed: true,
  terms: deals.map(([d, p]) => ({
    policyId: d.data.renewal.policyId,
    opportunityVersion: d.version,
    replacementVersion: p?.version ?? null,
  })),
});
const lost = { stage: "lost", followUp: { mode: "do_not_contact" } };
const issue = { sourceReference: "Declarations P-11" };
const event = {
  occurredOn: day,
  confirmed: true,
  followUpOn: day,
  reference: "External receipt",
};
const request = { ...event, type: "request" };
const confirm = {
  ...event,
  type: "confirm",
  assessment: { status: "matches" },
};
const select = (d) => ({
  type: "select",
  marketId: d.data.markets[1].id,
  decisionOn: day,
  chosenBy: "Fixture owner",
  authorization: "Client reference",
  effectiveDate: next,
  expirationDate: january(3),
  proposal: {
    source: "external",
    reference: "Proposal 25",
    terms: "Equipment excluding transit",
  },
  confirmed: true,
});
const reconcile = (p) => ({
  type: "reconcile",
  ...term(p),
  reviewed: true,
  review: "Checked the endorsement schedule and exclusions",
  resolution: "Reviewed the difference.",
});
async function fixture(t, count = 1) {
  const f = await setup(t);
  const send = (r, action, data, status, reason) =>
    f.post("commands", command(r, action, data, reason), status);
  const write = async (...args) => (await send(...args)).records[0];
  const market = (r, data, status, reason) =>
    send(r, "renewal.market", data, status, reason);
  const policy = async (accountId = f.account.id) => {
    const p = await f.command("policies", {
      number: randomUUID(),
      accountId,
      line: "Equipment",
      carrier: "Fixture East",
      effectiveDate: january(0),
      expirationDate: next,
      premiumCents: 185050,
      commissionBps: 900,
      notes: "Confidential policy note",
      coverages: [{ name: "Machinery", limit: "$15,000" }],
    });
    return write(p, "policy.issue", issue);
  };
  const policies = [];
  for (let i = 0; i < count; i++) policies.push(await policy());
  const [p, q] = policies;
  const r = await f.command("renewals", {
    accountId: f.account.id,
    title: "Workshop review",
    policyIds: policies.map((p) => p.id),
    expirationDate: next,
  });
  async function pair(r, data) {
    const result = await market(r, data);
    return [saved(result, "renewals"), saved(result, "opportunities")];
  }
  async function ready() {
    const [record, d] = await pair(r, start(p));
    return pair(record, review(p, d));
  }
  const quote = (d) => ({
    stage: "quoted",
    requestedCoverage: "Cover equipment in storage",
    markets: d.data.markets.map((m, i) => ({
      ...m,
      status: "quoted",
      submittedOn: day,
      premiumCents: i ? 181212 : 200250,
      terms: "Internal text",
    })),
  });
  const bind = (d, data) => write(d, "opportunity.binding", data);
  async function win() {
    let [record, d] = await ready();
    d = await write(d, "update", quote(d));
    await send(
      d,
      "opportunity.binding",
      { ...select(d), effectiveDate: january(1) },
      422,
    );
    d = await bind(d, select(d));
    d = await bind(d, {
      type: "plan",
      reviewOn: day,
      recipient: "Example desk",
      instructions: "Use schedule",
      conditions: [],
    });
    d = await bind(d, request);
    await market(record, draft(p, d), 409);
    d = await bind(d, confirm);
    const result = await market(record, draft(p, d));
    const replacement = saved(result, "policies");
    record = saved(result, "renewals");
    assert.equal(replacement.data.status, "draft");
    assert.equal(replacement.data.previousPolicyId, p.id);
    assert.equal(replacement.data.carrier, "Fixture Alternative");
    assert.equal(replacement.data.premiumCents, 181212);
    assert.deepEqual(replacement.data.coverages, []);
    assert.equal(replacement.data.commissionBps, 0);
    assert.equal(replacement.data.notes, "");
    assert.equal(
      result.records.some((r) => r.kind === "commissions"),
      false,
    );
    await market(record, draft(p, d), 409);
    await send(d, "opportunity.binding", reconcile(replacement), 422);
    await send(d, "opportunity.binding", reconcile(await policy()), 422);
    const issued = await write(replacement, "policy.issue", issue);
    const won = await bind(d, reconcile(issued));
    return [record, won, issued];
  }
  return {
    ...f,
    r,
    p,
    q,
    win,
    policy,
    pair,
    send,
    write,
    ready,
    market,
    quote,
  };
}

test("renewal starts one planned submission per term with account, role, version, identity and replay checks", async (t) => {
  const f = await fixture(t);
  const { r, p } = f;
  const input = command(r, "renewal.market", start(p));
  for (const role of ["viewer", "accountant"])
    await f.post("commands", input, 403, { role });
  await f.post("commands", input, 404, { tenant: "elsewhere" });
  await f.market(r, { ...start(p), producerId: "missing" }, 422);
  await f.market(r, { ...start(p), policyVersion: "a".repeat(64) }, 409);
  await f.market(r, { ...start(p), markets: ["West", " west "] }, 422);
  await f.market(r, start(await f.policy()), 422);
  const result = await f.post("commands", input);
  assert.equal((await f.post("commands", input)).replayed, true);
  const current = saved(result, "renewals"),
    d = saved(result, "opportunities");
  assert.equal(d.data.currentPremiumCents, p.data.premiumCents);
  assert.equal(d.data.expirationDate, next);
  assert.equal(d.data.preparation.effectiveDate, next);
  assert.equal(d.data.renewal.policyVersion, p.version);
  assert.equal(
    d.data.markets.every((m) => !m.submittedOn && m.status === "planned"),
    true,
  );
  assert.equal(d.data.preparation.requirements.length, 2);
  assert.deepEqual(d.data.documentIds, []);
  assert.doesNotMatch(JSON.stringify(d), /Confidential/);
  assert.equal(current.data.marketing[0].opportunityId, d.id);
  await f.market(r, start(p), 409);
  await f.market(current, start(p), 409);
  await f.market(current, finish([d]), 409);
  await f.send(current, "renewal.close", { stage: "lost" }, 409);
  await f.post("commands", command(current, "archive", {}), 409, {
    role: "admin",
  });
  await f.send(current, "update", { policyIds: [(await f.policy()).id] }, 422);
  await f.send(
    current,
    "update",
    { marketing: [{ ...current.data.marketing[0], opportunityId: "bogus" }] },
    409,
  );
  await f.command("opportunities", d.data, undefined, 409);
  await f.command(
    "renewals",
    { ...current.data, stage: "review" },
    undefined,
    409,
  );
  for (const edit of [
    { currentPremiumCents: 30 },
    { preparation: { requirements: [] } },
    { renewal: { ...d.data.renewal, caseId: "wrong" } },
  ])
    await f.send(d, "update", edit, 409);
  await f.send(d, "opportunity.close", { stage: "won", policyId: p.id }, 409);
});

test("loss run and exposure evidence gates market activity and packets without selecting attachments or leaking private notes", async (t) => {
  const f = await fixture(t);
  const { p } = f;
  let [r, d] = await f.pair(f.r, start(p));
  const marketId = d.data.markets[0].id;
  const submission = {
    type: "submission",
    marketId,
    ...event,
    method: "email",
    contact: "External desk",
  };
  await f.send(
    d,
    "update",
    { preparation: { ...d.data.preparation, effectiveDate: january(1) } },
    422,
  );
  await f.send(d, "opportunity.market", submission, 409);
  await f.send(d, "update", f.quote(d), 409);
  const packet = (d) => ({
    selection: { type: "application", marketId, documentIds: [] },
    expectedVersion: d.version,
  });
  const path = `opportunities/${d.id}/review`;
  await f.post(path, packet(d), 409);
  await f.market(
    r,
    { ...review(p, d), exposures: { status: "received", note: " " } },
    400,
  );
  await f.market(
    r,
    { ...review(p, d), losses: { status: "requested", note: "Message" } },
    400,
  );
  const received = { status: "received", note: "Internal receipt F4" };
  await f.market(
    r,
    { ...review(p, d), losses: received, lossDocumentId: f.doc.id },
    422,
  );
  const upload = async (policy) => {
    const res = await fetch(
      `${f.url}accounts/${f.account.id}/documents?category=claims&policyId=${policy.id}&commandId=${randomUUID()}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-file-name": "Fictional-loss-runs.pdf",
        },
        body: source,
      },
    );
    assert.equal(res.status, 201);
    return (await res.json()).records[0];
  };
  const file = await upload(p);
  await f.market(
    r,
    {
      ...review(p, d),
      losses: received,
      lossDocumentId: (await upload(await f.policy())).id,
    },
    422,
  );
  [r, d] = await f.pair(r, {
    ...review(p, d),
    losses: { status: "requested", note: "Requested from desk", dueDate: day },
  });
  assert.equal(r.data.stage, "collecting");
  [r, d] = await f.pair(r, {
    ...review(p, d),
    losses: received,
    lossDocumentId: file.id,
  });
  assert.equal(d.data.renewal.lossDocumentId, file.id);
  assert.deepEqual(d.data.documentIds, []);
  d = await f.write(d, "update", {
    requestedCoverage: "Equipment replacement",
  });
  const preview = await f.post(path, packet(d));
  assert.doesNotMatch(
    JSON.stringify(preview),
    /Internal|Confidential|Fictional-loss-runs/,
  );
  d = await f.write(d, "opportunity.market", submission);
  assert.equal(d.data.markets[0].status, "submitted");
  const changed = await f.write(p, "policy.endorse", {
    effectiveDate: day,
    premiumDeltaCents: 500,
    sourceReference: "Revised schedule",
  });
  await f.post(path, packet(d), 409);
  await f.market(r, review(p, d), 409);
  [r, d] = await f.pair(r, review(changed, d));
  assert.equal(d.data.currentPremiumCents, 185550);
  assert.equal(d.data.markets[0].status, "submitted");
  await f.post(path, packet(d));
});

test("only reviewed issuance closes a retained term and retries cannot produce a second draft or case result", async (t) => {
  const f = await fixture(t);
  const [r, d, p] = await f.win();
  assert.equal(d.data.stage, "won");
  assert.equal(r.data.stage, "waiting");
  await f.market(r, finish([d, f.p]), 409);
  await f.market(r, { ...finish([d, p]), reviewed: false }, 400);
  await f.market(r, finish([d, p]), 422, "");
  const input = command(r, "renewal.market", finish([d, p]));
  const [closed] = (await f.post("commands", input)).records;
  assert.equal((await f.post("commands", input)).replayed, true);
  assert.equal(closed.data.stage, "renewed");
  assert.deepEqual(closed.data.replacementPolicyIds, [p.id]);
  assert.equal(closed.data.followUpDate, null);
  await f.market(closed, start(f.p), 409);
  assert.deepEqual(await f.repository.get("fixture", "policies", f.p.id), f.p);
});

test("a review respects outstanding evidence and the next due date on the other line", async (t) => {
  const f = await fixture(t, 2);
  const later = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
  const [first, a] = await f.pair(f.r, start(f.p));
  const [both, b] = await f.pair(first, { ...start(f.q), dueDate: later });
  const [pending] = await f.pair(both, review(f.p, a));
  assert.equal(pending.data.stage, "collecting");
  assert.equal(pending.data.followUpDate, later);
  const [ready] = await f.pair(pending, review(f.q, b));
  assert.equal(ready.data.stage, "marketing");
  assert.equal(ready.data.followUpDate, day);
});

test("multi-term renewal separates partial retention from a full win or full loss", async (t) => {
  const f = await fixture(t, 2);
  const [r, d, p] = await f.win();
  await f.market(r, finish([d, p]), 422);
  const [current, other] = await f.pair(r, start(f.q));
  await f.market(current, finish([d, p], [other]), 409);
  const loss = await f.write(other, "opportunity.close", lost);
  const closed = await f.write(
    current,
    "renewal.market",
    finish([d, p], [loss]),
  );
  assert.equal(closed.data.stage, "partial");
  assert.deepEqual(closed.data.replacementPolicyIds, [p.id]);
  await f.send(closed, "update", { stage: "review" }, 409);
});
test("a documented loss needs no replacement and never counts as retained", async (t) => {
  const f = await fixture(t);
  const [r, d] = await f.pair(f.r, start(f.p));
  const loss = await f.write(d, "opportunity.close", lost);
  // A notice arrived while they had the expiring policy on screen as it was before.
  const outcome = finish([loss]);
  const asSeen = ({ version }) => ({ ...outcome, terms: [{ ...outcome.terms[0], policyVersion: version }] });
  const changed = await f.write(f.p, "policy.nonrenew", { noticeDate: day, sourceReference: "Notice" });
  await f.market(r, asSeen(f.p), 409);
  const closed = await f.write(r, "renewal.market", asSeen(changed));
  assert.equal(closed.data.stage, "lost");
  assert.deepEqual(closed.data.replacementPolicyIds, []);
});

test("premium handoff checks the linked market and cannot resolve a superseded quote", async (t) => {
  const f = await fixture(t);
  const [r, deal] = await f.ready();
  const quoted = await f.write(deal, "update", f.quote(deal));
  const m = quoted.data.markets[0];
  const data = {
    type: "receive",
    ownerId: actor,
    dueDate: day,
    nextAction: "Review the quoted limits",
    offer: {
      ...term(f.p),
      premiumCents: m.premiumCents,
      effectiveDate: next,
      expirationDate: january(4),
      coverage: "matches",
      reference: "Fixture schedule",
      document: null,
      quote: { marketId: m.id, version: quoted.version },
    },
  };
  await f.send(r, "renewal.review", {
    ...data,
    offer: { ...data.offer, premiumCents: 100 },
  }, 409);
  const result = await f.send(r, "renewal.review", data);
  const assigned = saved(result, "renewals");
  await f.write(quoted, "update", {
    markets: quoted.data.markets.map((q) => ({ ...q, premiumCents: 220000 })),
  });
  const decision = { type: "resolve", nextAction: "Prepare proposal", dueDate: day };
  await f.send(assigned, "renewal.review", decision, 409);
  const task = saved(result, "tasks");
  assert.equal((await f.repository.get("fixture", "tasks", task.id)).version, task.version);
});

test("finishing a marketed renewal closes the review task and keeps its history", async (t) => {
  const f = await fixture(t);
  const [r, d] = await f.ready();
  const result = await f.send(r, "renewal.review", {
    type: "receive",
    ownerId: actor,
    dueDate: day,
    nextAction: "Review missing price",
    offer: {
      ...term(f.p),
      premiumCents: null,
      effectiveDate: null,
      expirationDate: null,
      coverage: "unknown",
      reference: "Incomplete schedule",
      document: null,
    },
  });
  const loss = await f.write(d, "opportunity.close", lost);
  const closed = await f.market(saved(result, "renewals"), finish([loss]));
  assert.equal(saved(closed, "tasks").id, saved(result, "tasks").id);
  assert.equal(saved(closed, "tasks").data.status, "done");
  assert.equal(saved(closed, "renewals").data.premiumReview.history.length, 1);
});
