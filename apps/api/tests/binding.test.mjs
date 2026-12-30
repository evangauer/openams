import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import {
  setup,
  comparison,
  application,
} from "./support/submission-fixture.mjs";
import { bindingDraft, issuedComparison } from "@openams/contracts";

const today = new Date().toISOString().slice(0, 10);
const selection = {
  type: "select",
  marketId: "beta",
  chosenBy: "Fixture applicant",
  decisionOn: today,
  authorization: "Client note C-4",
  effectiveDate: "2027-01-01",
  expirationDate: "2028-01-01",
  proposal: {
    source: "external",
    reference: "Proposal P-1",
    terms: "Building at replacement value",
  },
  confirmed: true,
};
const plan = {
  reviewOn: today,
  type: "plan",
  recipient: "desk@example.test",
  instructions: "Confirm the deductible.",
  conditions: [],
};
const request = {
  type: "request",
  occurredOn: today,
  reference: "Portal R-1",
  followUpOn: today,
  confirmed: true,
};
const confirm = {
  ...request,
  type: "confirm",
  reference: "Confirmation B-2",
  assessment: { status: "matches" },
};
const condition = {
  id: "signed",
  label: "Signed statement",
  dueBefore: "request",
  dueDate: today,
  status: "open",
  evidence: "",
};
const term = {
  number: "F-300",
  line: "Commercial property",
  carrier: "Fixture South",
  premiumCents: 322200,
  effectiveDate: selection.effectiveDate,
  expirationDate: selection.expirationDate,
};
const reconcile = (p) => ({
  type: "reconcile",
  policyId: p.id,
  policyVersion: p.version,
  reviewed: true,
  review: "Reviewed printed limits and exclusions",
  resolution: "",
});
const message = (r, data) => ({
  id: randomUUID(),
  recordId: r.id,
  expectedVersion: r.version,
  kind: "opportunities",
  action: "opportunity.binding",
  data,
});

async function fixture(t) {
  const f = await setup(t);
  const update = async (r, data, status = 200, headers = {}) =>
    (await f.post("commands", message(r, data), status, headers)).records?.[0];
  const start = async () => {
    const deal = await f.command(
      "opportunities",
      {
        preparation: {
          requirements: [
            { id: "other", marketId: "alpha", label: "Other destination only" },
          ],
        },
      },
      f.deal,
    );
    const picked = await update(deal, selection);
    return update(picked, plan);
  };
  const issue = async (extra = {}) => {
    const draft = await f.command("policies", {
      accountId: f.account.id,
      ...term,
      ...extra,
    });
    return (
      await f.post("commands", {
        ...message(draft, { sourceReference: "Declarations D-1" }),
        kind: "policies",
        action: "policy.issue",
      })
    ).records[0];
  };
  return { ...f, update, start, issue };
}

for (const [months, effectiveDate, wrongEnd, expirationDate] of [
  [24, "2027-01-01", "2028-01-01", "2029-01-01"],
  [12, "2028-02-29", "2028-08-29", "2029-02-28"],
]) {
  test(`client choice must match the comparison's ${months}-month quote`, async (t) => {
    const f = await fixture(t);
    const options = [{ ...comparison.options[0], months }];
    const reviewed = await f.confirm({ ...comparison, options });
    const file = (await f.prepare(reviewed)).records[0];
    assert.deepEqual(file.data.submissionOutput.comparison.options, options);
    const choice = {
      ...selection,
      effectiveDate,
      expirationDate,
      proposal: { source: "comparison", documentId: file.id },
    };
    const rejected = await f.post(
      "commands",
      message(f.deal, { ...choice, expirationDate: wrongEnd }),
      422,
    );
    assert.equal(rejected.error, "binding_details");
    assert.ok(rejected.message.includes(`${months} months`));
    const selected = await f.update(f.deal, choice);
    assert.equal(selected.data.binding.expirationDate, expirationDate);
  });
}

test("client choice pins the reviewed comparison wording and latest quote without copying internal notes into instructions", async (t) => {
  const f = await fixture(t);
  const file = (await f.prepare(await f.confirm(comparison))).records[0];
  assert.deepEqual(
    file.data.submissionOutput.comparison.options,
    comparison.options,
  );
  const chosen = message(f.deal, {
    ...selection,
    proposal: { source: "comparison", documentId: file.id },
  });
  const result = await f.post("commands", chosen);
  const selected = result.records[0];
  assert.equal((await f.post("commands", chosen)).replayed, true);
  assert.equal(selected.data.stage, "presented");
  assert.equal(selected.data.closedAt, null);
  const b = selected.data.binding;
  assert.equal(b.comparison.sha256, file.data.sha256);
  assert.equal(b.terms, comparison.options[0].terms);
  assert.equal(b.selected.by, "member-1");
  assert.equal(b.premiumCents, 322200);
  assert.equal(b.request, undefined);
  const draft = bindingDraft(b);
  assert.match(draft, /Fixture South/);
  assert.match(draft, /\$3,222.00/);
  assert.match(draft, /\$1,000 deductible/);
  assert.doesNotMatch(
    draft,
    /Private|Confidential|Fixture North|Raw internal|Client note|Fixture West|C-4/,
  );
  await f.update(f.deal, selection, 409);
  await f.update(selected, selection, 409);
  const planned = await f.update(selected, plan);
  await f.update(planned, request, 409);
  const ready = await f.command(
    "opportunities",
    {
      preparation: {
        requirements: [
          { ...f.deal.data.preparation.requirements[0], status: "received" },
        ],
      },
    },
    planned,
  );
  const sent = await f.update(ready, request);
  assert.equal(sent.data.binding.request.reference, "Portal R-1");
  assert.equal(
    sent.data.binding.request.text,
    bindingDraft(planned.data.binding),
  );
  const moved = await f.update(sent, { ...plan, reviewOn: "2099-01-02" });
  assert.equal(moved.data.binding.request.followUpOn, today);
  assert.equal(moved.data.binding.reviewOn, "2099-01-02");
  assert.equal(sent.data.policyId, null);
  assert.equal(sent.data.binding.confirmation, undefined);
});

test("selection rejects an unrelated packet, a changed comparison, invalid dates and missing authorization", async (t) => {
  const f = await fixture(t);
  const file = (await f.prepare(await f.confirm(comparison))).records[0];
  const packet = (await f.prepare(await f.confirm(application))).records[0];
  const choose = (id) => ({
    ...selection,
    proposal: { source: "comparison", documentId: id },
  });
  await f.update(f.deal, choose(packet.id), 422);
  await f.update(f.deal, { ...choose(file.id), decisionOn: "2025-02-01" }, 422);
  const second = await f.command("opportunities", {
    ...f.deal.data,
    title: "Another opportunity",
  });
  await f.update(second, choose(file.id), 422);
  await f.update(f.deal, { ...selection, confirmed: false }, 400);
  await f.update(f.deal, { ...selection, authorization: " " }, 400);
  await f.update(f.deal, { ...selection, decisionOn: "2099-01-01" }, 422);
  await f.update(
    f.deal,
    { ...selection, expirationDate: selection.effectiveDate },
    422,
  );
  await f.update(f.deal, { ...selection, marketId: "alpha" }, 422);
  await f.update(f.deal, selection, 403, { role: "viewer" });
  await f.update(f.deal, selection, 403, { role: "accountant" });
  await f.update(f.deal, selection, 404, { tenant: "elsewhere" });
  const revised = await f.command(
    "opportunities",
    {
      markets: f.deal.data.markets.map((m) =>
        m.id === "beta" ? { ...m, premiumCents: 310000 } : m,
      ),
    },
    f.deal,
  );
  await f.update(revised, choose(file.id), 409);
});

test("open requirements block the relevant step, conditions retain evidence, and only reconciliation records a win", async (t) => {
  const f = await fixture(t);
  const start = await f.start();
  await f.update(start, confirm, 409);
  const post = {
    ...condition,
    id: "post",
    label: "Final schedule",
    dueBefore: "issue",
  };
  const blocked = await f.update(start, {
    ...plan,
    conditions: [condition, post],
  });
  await f.update(blocked, request, 409);
  await f.update(blocked, plan, 409);
  const resolved = { ...condition, status: "satisfied", evidence: "File A" };
  await f.update(
    blocked,
    { ...plan, conditions: [{ ...resolved, evidence: "" }, post] },
    400,
  );
  const ready = await f.update(blocked, {
    ...plan,
    conditions: [resolved, post],
  });
  await f.update(ready, { ...request, occurredOn: "2025-01-11" }, 422);
  await f.update(ready, { ...request, followUpOn: "2025-01-11" }, 422);
  await f.update(ready, { ...request, confirmed: false }, 400);
  const sent = await f.update(ready, request);
  await f.update(sent, request, 409);
  await f.update(
    sent,
    { ...plan, recipient: "new", conditions: [resolved, post] },
    409,
  );
  await f.update(sent, { ...plan, conditions: [condition, post] }, 409);
  const policy = await f.issue();
  await f.update(sent, reconcile(policy), 409);
  const confirmed = await f.update(sent, confirm);
  assert.equal(confirmed.data.closedAt, null);
  await f.update(confirmed, confirm, 409);
  await f.update(confirmed, reconcile(policy), 409);
  const checked = await f.update(confirmed, {
    ...plan,
    conditions: [
      resolved,
      { ...post, status: "waived", evidence: "Waiver W-1" },
    ],
  });
  const win = message(checked, reconcile(policy));
  const result = await f.post("commands", win);
  assert.deepEqual(
    result.records.map((r) => r.kind),
    ["opportunities"],
  );
  assert.equal((await f.post("commands", win)).replayed, true);
  const won = result.records[0];
  assert.equal(won.data.stage, "won");
  assert.equal(won.data.policyId, policy.id);
  assert.equal(won.data.binding.reconciliation.policyVersion, policy.version);
  assert.equal(won.data.binding.reconciliation.policyRevision, policy.revision);
  assert.deepEqual(
    await f.repository.get("fixture", "policies", policy.id),
    policy,
  );
  await f.update(won, plan, 409);
});

test("reconciliation validates the issued term, customer, version and resolution of differences", async (t) => {
  const f = await fixture(t);
  const current = await f.update(
    await f.update(await f.start(), request),
    confirm,
  );
  const other = await f.command("accounts", { name: "Other fixture" });
  const wrong = await f.issue({ accountId: other.id });
  const draft = await f.command("policies", {
    ...term,
    number: "Draft",
    accountId: f.account.id,
  });
  const unrelated = await f.issue({
    carrier: "Other market",
    line: "Boiler",
    number: "Different",
  });
  for (const term of [wrong, draft, unrelated])
    await f.update(
      current,
      { ...reconcile(term), resolution: "Unrelated" },
      422,
    );
  const changed = await f.issue({
    premiumCents: 328000,
    effectiveDate: "2027-01-02",
    feeCents: 5000,
  });
  const input = reconcile(changed);
  await f.update(current, { ...input, policyVersion: "0".repeat(64) }, 409);
  await f.update(current, { ...input, reviewed: false }, 400);
  await f.update(current, input, 422);
  const won = await f.update(current, {
    ...input,
    resolution: "Revised dates and charges approved in file C-7",
  });
  const b = won.data.binding;
  assert.deepEqual(
    issuedComparison(b, b.reconciliation)
      .filter((r) => r.different)
      .map((r) => r.label),
    ["Effective", "Premium", "Fees"],
  );
  assert.equal(b.reconciliation.number, "F-300");
  assert.equal(b.reconciliation.premiumCents, 328000);
  assert.equal(b.premiumCents, 322200);
});

test("an applicant change invalidates the request and confirmation differences need resolution even with matching figures", async (t) => {
  const f = await fixture(t);
  const plan = await f.start();
  const renamed = await f.command(
    "accounts",
    { name: "Revised applicant" },
    f.account,
  );
  await f.update(plan, request, 409);
  await f.command("accounts", { name: f.account.data.name }, renamed);
  const sent = await f.update(plan, request);
  await f.update(sent, { ...confirm, assessment: undefined }, 400);
  await f.update(
    sent,
    { ...confirm, assessment: { status: "review", details: " " } },
    400,
  );
  const assessment = {
    status: "review",
    details: "Amended exclusion on the binder.",
  };
  const flagged = await f.update(sent, { ...confirm, assessment });
  assert.deepEqual(flagged.data.binding.confirmation.assessment, assessment);
  const policy = await f.issue();
  assert.ok(
    issuedComparison(flagged.data.binding, policy.data).every(
      (row) => !row.different,
    ),
  );
  await f.update(flagged, reconcile(policy), 422);
  const resolution =
    "Checked the corrected exclusion with the producer and client.";
  const won = await f.update(flagged, { ...reconcile(policy), resolution });
  assert.equal(won.data.binding.reconciliation.resolution, resolution);
  assert.deepEqual(won.data.binding.confirmation.assessment, assessment);
});

test("ordinary edits, market replies and direct outcomes cannot bypass a client choice, and a stop preserves its history", async (t) => {
  const f = await fixture(t);
  const start = await f.start();
  const policy = await f.issue();
  await f.command("opportunities", start.data, null, 409);
  await f.command(
    "opportunities",
    { binding: { ...start.data.binding, authorization: "Edited" } },
    start,
    409,
  );
  await f.command("opportunities", { line: "Auto" }, start, 409);
  await f.command(
    "opportunities",
    {
      markets: start.data.markets.map((m) =>
        m.id === "beta" ? { ...m, terms: "Changed" } : m,
      ),
    },
    start,
    409,
  );
  await f.post(
    "commands",
    {
      ...message(start, {
        ...request,
        type: "quoted",
        reference: undefined,
        followUpOn: undefined,
        marketId: "beta",
        method: "phone",
        contact: "Fixture desk",
        premiumCents: 900,
      }),
      action: "opportunity.market",
    },
    409,
  );
  const raw = (r, data, status) =>
    f.post(
      "commands",
      {
        ...message(r, data),
        action: "opportunity.close",
        reason: "Test outcome",
      },
      status,
    );
  const won = { stage: "won", policyId: policy.id };
  const lost = { stage: "lost", followUp: { mode: "do_not_contact" } };
  await raw(start, won, 409);
  await raw(start, lost, 409);
  const sent = await f.update(start, request);
  const stop = {
    type: "stop",
    reason: "Client withdrew the request",
    confirmed: true,
  };
  await f.update(sent, stop, 422);
  const stopped = await f.update(sent, {
    ...stop,
    reference: "Desk acknowledgment A-5",
  });
  assert.equal(stopped.data.binding.request.reference, request.reference);
  await f.update(stopped, confirm, 409);
  await raw(stopped, won, 409);
  const replaced = await f.update(stopped, {
    ...selection,
    authorization: "New consent",
  });
  const previous = await f.repository.revision(
    "fixture",
    "opportunities",
    stopped.id,
    stopped.revision,
  );
  assert.equal(
    previous.data.binding.stopped.reference,
    "Desk acknowledgment A-5",
  );
  assert.equal(replaced.data.binding.request, undefined);
  const ended = await f.update(replaced, stop);
  assert.equal((await raw(ended, lost, 200)).records[0].data.stage, "lost");
});
