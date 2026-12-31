import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { FIRST_RENEWAL_STEP, priceNotes } from "@openams/contracts";
import { readPdfText } from "../dist/document-text.js";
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
  async function ready(from = r) {
    const [record, d] = await pair(from, start(p));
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
  async function win(from) {
    let [record, d] = await ready(from);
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

test("marketing moves its own next step along and leaves a person's plan alone", async (t) => {
  const f = await fixture(t);
  const after = (days) => new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10);
  const plan = ({ data }) => [data.nextAction, data.followUpDate];
  const asked = (d) => ({
    ...review(f.p, d),
    losses: { status: "requested", note: "Asked the carrier", dueDate: after(5) },
  });
  let [r, d] = await f.pair(f.r, start(f.p));
  assert.deepEqual(plan(r), ["Review exposures and collect loss runs", day]);
  [r, d] = await f.pair(r, asked(d));
  assert.deepEqual(plan(r), ["Follow up on renewal requirements", after(5)]);
  [r, d] = await f.pair(r, review(f.p, d));
  assert.deepEqual(plan(r), ["Review markets and prepare the renewal submission", day]);

  // A person's step stays on its own date, whatever is asked for before or after it.
  const mine = "Ask the owner about the new roof";
  for (const theirs of [after(9), after(2)]) {
    r = await f.write(r, "update", { nextAction: mine, followUpDate: theirs });
    [r, d] = await f.pair(r, asked(d));
    assert.deepEqual(plan(r), [mine, theirs]);
    [r, d] = await f.pair(r, review(f.p, d));
    assert.deepEqual(plan(r), [mine, theirs]);
    const g = await fixture(t);
    const planned = await g.write(g.r, "update", { nextAction: mine, followUpDate: theirs });
    const [started] = await g.pair(planned, { ...start(g.p), dueDate: after(3) });
    assert.deepEqual(plan(started), [mine, theirs]);
  }

  // The step a renewal review starts with is nobody's plan, so marketing takes over.
  const h = await fixture(t);
  const opened = await h.write(h.r, "update", { nextAction: FIRST_RENEWAL_STEP, followUpDate: after(9) });
  const [begun, deal] = await h.pair(opened, start(h.p));
  assert.deepEqual(plan(begun), ["Review exposures and collect loss runs", day]);
  const [done] = await h.pair(begun, review(h.p, deal));
  assert.deepEqual(plan(done), ["Review markets and prepare the renewal submission", day]);
});

test("a replacement draft makes recording it the next step", async (t) => {
  const f = await fixture(t);
  const planned = await f.write(f.r, "update", { nextAction: "Ask the owner about the new roof" });
  const [r] = await f.win(planned);
  assert.equal(r.data.nextAction, "Review replacement details and record issuance");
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

/** The current carrier's renewal price, read from a document rather than from a quote. */
const offered = (p, over) => ({
  type: "receive",
  ownerId: actor,
  dueDate: day,
  nextAction: "Compare the offer with the other markets",
  offer: {
    ...term(p),
    premiumCents: 210000,
    // As long as the expiring term.
    effectiveDate: next,
    expirationDate: january(4),
    coverage: "matches",
    reference: "Renewal offer 12",
    document: null,
    ...over,
  },
});
const compared = (d, stay, ...marketIds) => ({
  type: "comparison",
  includeCurrentPremium: true,
  ...(stay && { stay }),
  options: marketIds.map((marketId) => ({
    marketId,
    terms: "$1,000 deductible",
    months: 24,
  })),
});

test("the client's comparison starts with what it costs to stay", async (t) => {
  const f = await fixture(t);
  let [r, d] = await f.ready();
  d = await f.write(d, "update", f.quote(d));
  const [own, other] = d.data.markets.map((m) => m.id);
  const compare = (selection, status = 200, deal = d) =>
    f.post(
      `opportunities/${deal.id}/review`,
      { expectedVersion: deal.version, selection },
      status,
    );
  const terms = "Same limits, higher wind deductible";

  // Nothing says what the current carrier would charge.
  await compare(compared(d, { terms, sourceVersion: r.version }, other), 422);
  const plain = (await compare(compared(d, null, other))).preview;
  assert.equal(plain.options.some((o) => o.stay), false);
  assert.deepEqual(priceNotes(plain, plain.options[0]), ["$38.38 below current"]);

  // The current carrier's own quote is the price of staying, wherever it was picked.
  const quoted = (await compare(compared(d, null, other, own))).preview;
  assert.deepEqual(
    quoted.options.map((o) => [o.carrier, o.premiumCents, o.stay]),
    [
      ["Fixture East", 200250, true],
      ["Fixture Alternative", 181212, undefined],
    ],
  );
  assert.deepEqual(
    quoted.options.map((o) => priceNotes(quoted, o)),
    [
      ["$152.00 above current"],
      ["$190.38 less than staying", "$38.38 below current"],
    ],
  );

  r = saved(await f.send(r, "renewal.review", offered(f.p)), "renewals");
  const stay = { terms, sourceVersion: r.version };
  const selection = compared(d, stay, other);
  const { preview, reviewHash } = await compare(selection);
  assert.deepEqual(preview.options[0], {
    carrier: "Fixture East",
    premiumCents: 210000,
    covers: "24 months",
    terms: stay.terms,
    stay: true,
  });
  assert.deepEqual(priceNotes(preview, preview.options[1]), [
    "$287.88 less than staying",
    "$38.38 below current",
  ]);
  assert.doesNotMatch(JSON.stringify(preview), /Renewal offer 12/, "the reference stays internal");
  // A yearly quote says so, and is not measured against prices for twice as long.
  const yearly = compared(d, stay, other);
  yearly.options[0].months = 12;
  const mixed = (await compare(yearly)).preview;
  assert.deepEqual(
    mixed.options.map((o) => priceNotes(mixed, o)),
    [["Covers 24 months", "$249.50 above current"], ["Covers 12 months"]],
  );
  assert.match(mixed.notice, /^Taxes and fees may be extra\./);

  // Leaving it out is a choice, and the client's page then says nothing about it.
  const without = (await compare(compared(d, null, other))).preview;
  assert.equal(without.options.length, 1);

  const filed = await f.post(
    `opportunities/${d.id}/prepare`,
    {
      expectedVersion: d.version,
      selection,
      reviewHash,
      commandId: randomUUID(),
      reviewed: true,
    },
    201,
  );
  const text = (await readPdfText(await f.download(filed.records[0]))).text.replace(/\s+/g, " ");
  for (const words of [
    "Stay with Fixture East",
    "$2,100.00",
    "$249.50 above current",
    stay.terms,
    "$287.88 less than staying",
    "Each price is for 24 months. Taxes and fees may be extra.",
  ])
    assert.ok(text.includes(words), words);
  // Choosing a quote later still finds it in this comparison.
  assert.deepEqual(filed.records[0].data.submissionOutput.comparison.options, [
    { marketId: other, terms: "$1,000 deductible", months: 24 },
  ]);
});

test("a linked quote keeps the recorded offer's dates and coverage through the client's choice", async (t) => {
  const f = await fixture(t);
  let [r, d] = await f.ready();
  d = await f.write(d, "update", f.quote(d));
  const [own, other] = d.data.markets;
  const path = `opportunities/${d.id}/`;
  const input = (selection) => ({ expectedVersion: d.version, selection });
  const approve = async (selection) => ({
    ...input(selection), reviewed: true, commandId: randomUUID(),
    reviewHash: (await f.post(path + "review", input(selection))).reviewHash,
  });
  const old = await approve(compared(d, null, own.id, other.id));
  const expirationDate = next.slice(0, 4) + "-07-01";
  const change = offered(f.p, {
    premiumCents: own.premiumCents, coverage: "changed", expirationDate,
    quote: { marketId: own.id, version: d.version },
  });
  r = saved(await f.send(r, "renewal.review", change), "renewals");
  await f.post(path + "prepare", old, 409);
  await f.post(path + "review", input(old.selection), 409);
  const stay = { terms: "Higher deductible", sourceVersion: r.version };
  await f.post(path + "review", input(compared(d, {
    ...stay, terms: "Same coverage as your current policy.",
  }, other.id)), 409);
  // This is still a selectable quote, even as the only market on the proposal.
  await f.post(path + "review", input(compared(d, stay)));
  const approval = await approve(compared(d, stay, other.id));
  const [file] = (await f.post(path + "prepare", approval, 201)).records;
  const pdf = (await readPdfText(await f.download(file))).text.replace(/\s+/g, " ");
  assert.match(pdf, /Covers 6 months/);
  assert.match(pdf, /Higher deductible/);
  assert.doesNotMatch(pdf, /less than staying|Each price is for|Same coverage/);
  assert.deepEqual(file.data.submissionOutput.marketIds, [own.id, other.id]);
  const choice = {
    ...select(d), marketId: own.id, expirationDate,
    proposal: { source: "comparison", documentId: file.id },
  };
  await f.send(d, "opportunity.binding", { ...choice, expirationDate: january(4) }, 422);
  await f.send(d, "opportunity.binding", { ...choice, effectiveDate: next.slice(0, 4) + "-01-02" }, 422);
  const selected = await f.write(d, "opportunity.binding", choice);
  assert.equal(selected.data.binding.terms, stay.terms);
  assert.equal(selected.data.binding.expirationDate, expirationDate);
});

test("newer issuance invalidates an incumbent quote at filing and at selection", async (t) => {
  const f = await fixture(t);
  let [, d] = await f.ready();
  d = await f.write(d, "update", f.quote(d));
  const path = `opportunities/${d.id}/`;
  const marketId = d.data.markets[0].id;
  const input = { expectedVersion: d.version, selection: compared(d, null, marketId) };
  const { reviewHash } = await f.post(path + "review", input);
  const file = (status) => f.post(path + "prepare", {
    ...input, reviewHash, commandId: randomUUID(), reviewed: true,
  }, status);
  const [proposal] = (await file(201)).records;
  const draft = await f.command("policies", {
    number: randomUUID(), accountId: f.account.id, previousPolicyId: f.p.id,
    line: f.p.data.line, carrier: f.p.data.carrier, effectiveDate: next,
    expirationDate: january(3), premiumCents: 130000,
  });
  await f.write(draft, "policy.issue", issue);
  await file(409);
  await f.post(path + "review", input, 409);
  await f.send(d, "opportunity.binding", {
    ...select(d), marketId, expirationDate: january(4),
    proposal: { source: "comparison", documentId: proposal.id },
  }, 409);
});

async function stayComparison(t, evidence = false) {
  const f = await fixture(t);
  let [r, d] = await f.ready();
  d = await f.write(d, "update", f.quote(d));
  const path = `opportunities/${d.id}/`;
  const receive = async (over) => {
    r = saved(await f.send(r, "renewal.review", offered(f.p, over)), "renewals");
    return r.version;
  };
  const sourceVersion = await receive(
    evidence ? { document: { id: f.doc.id, version: f.doc.version } } : {},
  );
  const input = (stay) => ({
    expectedVersion: d.version,
    selection: compared(d, stay, d.data.markets[1].id),
  });
  const review = (stay, status) => f.post(path + "review", input(stay), status);
  const approve = async (stay) => ({
    ...input(stay),
    reviewHash: (await review(stay)).reviewHash,
    commandId: randomUUID(),
    reviewed: true,
  });
  const file = (body, status) => f.post(path + "prepare", body, status);
  return { ...f, receive, review, approve, file, sourceVersion };
}

test("an offer revision invalidates suggested wording before review and after approval", async (t) => {
  const f = await stayComparison(t);
  const terms = "Same coverage as your current policy.";
  const stay = { terms, sourceVersion: f.sourceVersion };
  const approval = await f.approve(stay);
  // A comparison can omit the offer, but including it requires its version.
  await f.review({ terms: "See the equipment schedule." }, 400);
  const sourceVersion = await f.receive({ coverage: "changed", reference: "Revised" });
  await f.review(stay, 409);
  await f.review({ terms, sourceVersion }, 409);
  await f.review({ ...stay, terms: "Review limits" }, 409);
  assert.equal((await f.file(approval, 409)).error, "review_changed");
  const approved = await f.approve({ terms: "Higher deductible", sourceVersion });
  const filed = await f.file(approved, 201);
  const pdf = (await readPdfText(await f.download(filed.records[0]))).text;
  assert.match(pdf, /Higher deductible/);
  assert.doesNotMatch(pdf, /Same coverage/);
  await f.receive({ reference: "Another offer" });
  assert.equal((await f.file(approved, 200)).replayed, true);
});

test("an unavailable supporting file invalidates the offer even if the renewal is unchanged", async (t) => {
  const f = await stayComparison(t, true);
  const stay = { terms: "See the attached schedule", sourceVersion: f.sourceVersion };
  const approved = await f.approve(stay);
  // Uploaded documents are immutable. Simulate an unavailable record at the repository boundary.
  const get = f.repository.get.bind(f.repository);
  t.mock.method(f.repository, "get", async (tenant, kind, id) =>
    kind === "documents" && id === f.doc.id ? null : get(tenant, kind, id),
  );
  assert.equal((await f.file(approved, 409)).error, "review_changed");
  await f.review(stay, 409);
});

test("replacing the offer evidence requires a review even when the client wording is identical", async (t) => {
  const f = await stayComparison(t, true);
  const terms = "See the equipment schedule.";
  const approved = await f.approve({ terms, sourceVersion: f.sourceVersion });
  const { id, version } = await f.upload("Revised schedule.pdf");
  const sourceVersion = await f.receive({ document: { id, version } });
  assert.equal((await f.file(approved, 409)).error, "review_changed");
  const current = await f.approve({ terms, sourceVersion });
  // Updating just the version cannot carry forward the earlier approval.
  const oldApproval = { ...current, reviewHash: approved.reviewHash };
  assert.equal((await f.file(oldApproval, 409)).error, "review_changed");
  // A separate account upload between review and preparation does not change this comparison.
  await f.upload("Unrelated account document.pdf");
  await f.file(current, 201);
});

test("filing rejects both a revised offer and a new issued term during rendering", async (t) => {
  for (const issueTerm of [false, true]) {
    const f = await stayComparison(t);
    const approved = await f.approve({ terms: "Check the schedule", sourceVersion: f.sourceVersion });
    const put = f.files.put.bind(f.files);
    let issued;
    t.mock.method(f.files, "put", async (...args) => {
      await put(...args);
      if (!issueTerm) {
        await f.receive({ reference: "Replacement evidence" });
        return;
      }
      const draft = await f.command("policies", {
        number: randomUUID(),
        accountId: f.account.id,
        previousPolicyId: f.p.id,
        line: f.p.data.line,
        carrier: f.p.data.carrier,
        effectiveDate: next,
        expirationDate: january(4),
        premiumCents: 210000,
      });
      issued = await f.write(draft, "policy.issue", issue);
    }, { times: 1 });
    assert.equal((await f.file(approved, 409)).error, "review_changed");
    const receipt = await f.repository.transact("fixture", (tx) => tx.receipt(approved.commandId));
    assert.equal(receipt, null);
    const documents = await f.repository.list("fixture", "documents", { limit: 10 });
    assert.deepEqual(documents.items.map((doc) => doc.id), [f.doc.id]);
    if (issueTerm) {
      assert.ok(issued);
      const terms = "Check the schedule";
      await f.review({ terms, sourceVersion: f.sourceVersion }, 409);
      await f.review({ terms, sourceVersion: issued.version });
    }
  }
});

test("a price to stay needs its wording when coverage changed, and a fresh offer when the policy did", async (t) => {
  const f = await fixture(t);
  let [r, d] = await f.ready();
  d = await f.write(d, "update", f.quote(d));
  const other = d.data.markets[1].id;
  const compare = (stay, status = 200) =>
    f.post(
      `opportunities/${d.id}/review`,
      {
        expectedVersion: d.version,
        selection: compared(d, { ...stay, sourceVersion: r.version }, other),
      },
      status,
    );
  const receive = async (over) => {
    r = saved(await f.send(r, "renewal.review", offered(f.p, over)), "renewals");
  };
  await receive({ coverage: "changed" });
  await compare({ terms: " " }, 422);
  await compare({ terms: "Wind deductible goes to 2%" });
  await receive({ coverage: "unknown", reference: "Renewal offer 13" });
  assert.equal((await compare({ terms: "" })).preview.options[0].terms, "");
  // A price that nobody has named yet can't be shown.
  await receive({ premiumCents: null, reference: "Renewal offer 14" });
  await compare({ terms: "" }, 422);
  // An offer taken from another market's quote is not what the current carrier asks.
  await receive({
    premiumCents: d.data.markets[1].premiumCents,
    reference: "Quote",
    quote: { marketId: other, version: d.version },
  });
  await compare({ terms: "" }, 422);

  await receive({ reference: "Renewal offer 15" });
  await compare({ terms: "" });
  const changed = await f.write(f.p, "policy.endorse", {
    effectiveDate: day,
    premiumDeltaCents: 500,
    sourceReference: "Revised schedule",
  });
  [r, d] = await f.pair(r, review(changed, d));
  await compare({ terms: "" }, 422);
});

test("a renewal the current carrier has already issued is the price of staying", async (t) => {
  for (const [carrier, offer, premiumCents] of [
    ["fixture  EAST", null, 230000],
    // What it issued counts over what it offered before.
    ["fixture  EAST", offered, 230000],
    ["Fixture West", offered, 210000],
    ["Fixture West", null, null],
  ]) {
    const f = await fixture(t);
    let [r, d] = await f.ready();
    d = await f.write(d, "update", f.quote(d));
    if (offer) r = saved(await f.send(r, "renewal.review", offer(f.p)), "renewals");
    const draft = await f.command("policies", {
      number: randomUUID(),
      accountId: f.account.id,
      previousPolicyId: f.p.id,
      line: "Equipment",
      carrier,
      effectiveDate: next,
      expirationDate: january(3),
      premiumCents: 230000,
    });
    const issued = await f.write(draft, "policy.issue", issue);
    const sourceVersion = premiumCents === issued.data.premiumCents ? issued.version : r.version;
    const result = await f.post(
      `opportunities/${d.id}/review`,
      {
        expectedVersion: d.version,
        selection: compared(d, { terms: "", sourceVersion }, d.data.markets[1].id),
      },
      premiumCents ? 200 : 422,
    );
    if (premiumCents)
      assert.deepEqual(result.preview.options[0], {
        carrier: "Fixture East",
        premiumCents,
        covers: premiumCents === 230000 ? "12 months" : "24 months",
        terms: "",
        stay: true,
      });
  }
});

test("a quote under another of the current carrier's names is the price of staying", async (t) => {
  const f = await fixture(t);
  let [, d] = await f.ready();
  const { markets, ...rest } = f.quote(d);
  markets[0].carrier = "East Mutual";
  d = await f.write(d, "update", { ...rest, markets });
  const stays = async () => {
    const { preview } = await f.post(`opportunities/${d.id}/review`, {
      expectedVersion: d.version,
      selection: compared(d, null, markets[1].id, markets[0].id),
    });
    return preview.options.map((o) => [o.carrier, !!o.stay]);
  };
  assert.deepEqual(await stays(), [
    ["Fixture Alternative", false],
    ["East Mutual", false],
  ]);
  await f.command("carriers", { name: "Fixture East", aliases: ["East Mutual"] });
  assert.deepEqual(await stays(), [
    ["East Mutual", true],
    ["Fixture Alternative", false],
  ]);
});
