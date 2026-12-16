import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { readTransactions } from "../dist/al3-preview.js";
import { randomUUID } from "node:crypto";
import { setup } from "./support/submission-fixture.mjs";
import { fileHash } from "../dist/files.js";

const manager = { role: "manager" };
const today = new Date().toISOString().slice(0, 10);
const dates = { effectiveDate: "2028-01-01", expirationDate: "2029-01-01" };
const facts = {
  carrier: "Fixture South",
  line: "Commercial property",
  ...dates,
  premiumCents: 322200,
  taxCents: 0,
  feeCents: 0,
  coverage: "matches",
};
const term = {
  number: "FC-04",
  line: facts.line,
  carrier: facts.carrier,
  ...dates,
  premiumCents: facts.premiumCents,
};
const event = {
  occurredOn: today,
  confirmed: true,
  followUpOn: today,
  reference: "Receipt",
};
const issue = { sourceReference: "Reviewed declarations" };
const record = (r, action, data) => ({
  kind: r.kind,
  id: randomUUID(),
  recordId: r.id,
  expectedVersion: r.version,
  action,
  data,
});
const key = (p) => ({ policyId: p.id, policyVersion: p.version });
const reconcile = (p) => ({
  type: "reconcile",
  ...key(p),
  reviewed: true,
  review: "Verified the issued wording",
  resolution: "Checked the variance",
});
const group = (number) =>
  ("5BPI285   F100015BISB10001    " + number.padEnd(25)).padEnd(285, "?");
const tx = "2TRG212   ".padEnd(212);
const synthetic = () =>
  Buffer.from(
    ("1MHG176   " + randomUUID()).padEnd(176) +
      tx +
      group("OTHER") +
      tx +
      group(term.number) +
      tx +
      group(term.number) +
      group(term.number) +
      "3MTG060   ".padEnd(60),
    "ascii",
  );
async function fixture(t, renewal = false) {
  const f = await setup(t, { carrierInbox: true });
  const bytes = synthetic();
  const upload = async (body = bytes, name = "sample.001") => {
    const r = await fetch(f.url + "carrier-files", {
      method: "POST",
      headers: {
        ...manager,
        "x-file-name": name,
        "Content-Type": "application/octet-stream",
      },
      body,
    });
    assert.equal(r.status, 200);
    return (await r.json()).sha256;
  };
  const sha256 = await upload();
  const write = async (r, action, data, status = 200) =>
    (await f.post("commands", record(r, action, data), status)).records?.[0];
  const bind = (d, data, status) =>
    write(d, "opportunity.binding", data, status);
  async function confirm(deal, marketId = "beta") {
    let d = await bind(deal, {
      type: "select",
      marketId,
      decisionOn: today,
      chosenBy: "Applicant",
      authorization: "Note",
      ...dates,
      proposal: {
        source: "external",
        reference: "Proposal",
        terms: "Replacement cost",
      },
      confirmed: true,
    });
    d = await bind(d, {
      type: "plan",
      reviewOn: today,
      recipient: "Desk",
      instructions: "",
      conditions: [],
    });
    d = await bind(d, { type: "request", ...event });
    return bind(d, {
      type: "confirm",
      ...event,
      assessment: { status: "matches" },
    });
  }
  const makePolicy = (extra = {}) =>
    f.command("policies", { ...term, accountId: f.account.id, ...extra });
  let d, p, prior;
  if (!renewal) {
    d = await confirm(
      await f.command(
        "opportunities",
        { preparation: { requirements: [] } },
        f.deal,
      ),
    );
    p = await makePolicy();
  } else {
    prior = await write(
      await makePolicy({
        number: "PRIOR",
        effectiveDate: "2026-01-01",
        expirationDate: dates.effectiveDate,
      }),
      "policy.issue",
      issue,
    );
    let r = await f.command("renewals", {
      title: "Seasonal renewal",
      policyIds: [prior.id],
      accountId: f.account.id,
      expirationDate: dates.effectiveDate,
    });
    const run = async (data) => {
      const { records } = await f.post(
        "commands",
        record(r, "renewal.market", { ...key(prior), ...data }),
      );
      r = records.find((v) => v.kind === "renewals");
      return records[0];
    };
    d = await run({
      type: "start",
      dueDate: today,
      producerId: "member-1",
      markets: [facts.carrier],
    });
    const received = { status: "received", note: "Reviewed original" };
    d = await run({
      type: "review",
      opportunityVersion: d.version,
      reviewed: true,
      exposures: received,
      losses: received,
    });
    d = await f.command(
      "opportunities",
      {
        stage: "quoted",
        markets: [
          {
            ...d.data.markets[0],
            status: "quoted",
            submittedOn: today,
            premiumCents: facts.premiumCents,
          },
        ],
      },
      d,
    );
    d = await confirm(d, d.data.markets[0].id);
    p = await run({
      type: "draft",
      opportunityVersion: d.version,
      reviewed: true,
      billing: "direct",
      number: term.number,
    });
  }
  const input = {
    ...key(p),
    sha256,
    message: 1,
    transaction: 2,
    kind: renewal ? "renewal" : "new_business",
    status: "cleared",
    followUpOn: null,
    review: "Internal coverage checked",
    resolution: "",
    reviewed: true,
    facts,
  };
  const send = (d, change = {}, status = 200, headers = manager) =>
    f.post(
      "commands",
      record(d, "opportunity.download", { ...input, ...change }),
      status,
      headers,
    );
  const next = async (...params) =>
    (await send(...params)).records?.find((r) => r.kind === "opportunities");
  return {
    ...f,
    bytes,
    upload,
    input,
    d,
    p,
    prior,
    write,
    bind,
    send,
    next,
    confirm,
    makePolicy,
  };
}

test("the fictional walkthrough has an unmatched row, a renewal number and an unsupported row", async () => {
  const bytes = await readFile(
    new URL("../../../docs/examples/Renewals-Workshop.001", import.meta.url),
  );
  assert.deepEqual(
    readTransactions(bytes).map(({ message, transaction, number, issue }) => [
      message,
      transaction,
      number,
      issue,
    ]),
    [
      [1, 1, "UNKNOWN-1", null],
      [1, 2, "CP-4924", null],
      [1, 3, null, "Multiple policy groups"],
    ],
  );
});

test("verified downloads are manager-only, scoped and checked against exact bytes and position", async (t) => {
  const f = await fixture(t),
    { d, input, p } = f;
  for (const role of ["viewer", "member", "accountant"])
    await f.send(d, {}, 403, { role });
  await f.send(d, {}, 404, { ...manager, tenant: "elsewhere" });
  for (const variant of [
    { message: 2 },
    { transaction: 1 },
    { transaction: 3 },
    { kind: "renewal" },
  ])
    await f.send(d, variant, 422);
  await f.send(d, { number: p.data.number }, 400);
  await f.send(d, { reviewed: false }, 400);
  await f.send(d, { policyVersion: "f".repeat(64) }, 409);
  await f.send(d, { sha256: await f.upload(Buffer.from("not AL3")) }, 422);
  const other = await f.command("accounts", { name: "Other fixture" });
  await f.send(d, key(await f.makePolicy({ accountId: other.id })), 422);
  assert.equal(fileHash(f.bytes), input.sha256);
  // Simulate damaged storage without replacing the immutable original.
  t.mock.method(f.files, "get", async () => Buffer.alloc(f.bytes.length, 65));
  await f.send(d, {}, 409);
  assert.deepEqual(await f.repository.get("fixture", "opportunities", d.id), d);
});

test("a held difference requires a dated follow-up, blocks issue and needs documented resolution", async (t) => {
  const f = await fixture(t),
    { d, p } = f;
  const variant = { ...facts, premiumCents: 328912 };
  await f.send(d, { facts: variant, resolution: "Unable to explain" }, 422);
  await f.send(d, { facts: { ...facts, coverage: "unchecked" } }, 422);
  await f.send(d, { facts: { ...facts, taxCents: null } }, 422);
  await f.send(d, { facts: { ...facts, coverage: "different" } }, 422);
  await f.send(d, { status: "held" }, 422);
  const held = await f.next(d, {
    status: "held",
    facts: variant,
    followUpOn: today,
  });
  const [assignment] = (
    await f.repository.list("fixture", "carrierwork", { limit: 10 })
  ).items;
  assert.equal(assignment.data.category, "new_business");
  assert.equal(assignment.data.ownerId, d.data.producerId);
  assert.equal(assignment.data.dueDate, today);
  assert.equal(assignment.data.sourceId, held.data.binding.download.reviewId);
  const progress = await f.post(
    "commands",
    record(assignment, "carrier.respond", {
      type: "ready",
      note: "Compare the issued declarations",
    }),
  );
  assert.deepEqual(progress.records, []);
  await f.write(p, "policy.issue", issue, 409);
  await f.bind(
    held,
    { type: "stop", reference: "R", confirmed: true, reason: "Cancel" },
    409,
  );
  await f.send(held, {}, 422);
  const changed = await f.command(
    "policies",
    { premiumCents: variant.premiumCents },
    p,
  );
  await f.send(held, { resolution: "Corrected" }, 409);
  await f.send(held, { ...key(changed), facts: variant }, 422);
  const cleared = await f.next(held, {
    ...key(changed),
    facts: variant,
    resolution: "Corrected draft after authorization",
  });
  const closed = await f.repository.get(
    "fixture",
    "carrierwork",
    assignment.id,
  );
  assert.equal(closed.data.status, "closed");
  assert.equal(closed.data.outcome, "cleared");
  const issued = await f.write(changed, "policy.issue", issue);
  assert.equal(issued.data.premiumCents, variant.premiumCents);
  assert.equal((await f.bind(cleared, reconcile(issued))).data.stage, "won");
});

test("renewal clearance pins the replacement and original without issuing, exposing evidence or double posting", async (t) => {
  const f = await fixture(t, true),
    { d, p, input, prior } = f;
  const wrong = await f.makePolicy({ carrier: "Another market" });
  await f.send(d, key(wrong), 422);
  const command = record(d, "opportunity.download", input);
  const result = await f.post("commands", command, 200, manager);
  const [review, next] = result.records;
  assert.equal(review.kind, "downloadreviews");
  assert.equal(review.data.number, p.data.number);
  assert.deepEqual(review.data.differences, []);
  assert.equal(review.data.policyStatus, "draft");
  assert.equal(next.data.binding.download.status, "cleared");
  assert.equal(next.data.stage, "presented");
  assert.equal(
    (await f.post("commands", command, 200, manager)).replayed,
    true,
  );
  await f.send(d, {}, 409);
  assert.deepEqual(await f.repository.get("fixture", "policies", p.id), p);
  assert.deepEqual(
    await f.repository.get("fixture", "policies", prior.id),
    prior,
  );
  const path = f.url + "records/downloadreviews";
  for (const suffix of ["", "/" + review.id, "/" + review.id + "/revisions/1"])
    assert.equal((await fetch(path + suffix)).status, 403);
  await f.command("downloadreviews", review.data, undefined, 403);
  await f.command(
    "opportunities",
    { binding: { ...next.data.binding, download: undefined } },
    next,
    409,
  );
  const audit = await (await fetch(f.url + "audit")).text();
  for (const output of [
    audit,
    JSON.stringify(next),
    JSON.stringify(result.audit),
  ]) {
    assert.ok(!output.includes(input.sha256));
    assert.ok(!output.includes(input.review));
  }
  const issued = await f.write(p, "policy.issue", issue);
  const won = await f.bind(next, reconcile(issued));
  assert.equal(won.data.binding.reconciliation.policyId, p.id);
  assert.equal(won.data.binding.download.reviewId, review.id);
  await f.send(won, key(issued), 409);
});

test("term edits invalidate clearance and held issued terms cannot be reconciled or swapped", async (t) => {
  const f = await fixture(t),
    { d, p } = f;
  let current = await f.next(d);
  const changed = await f.command(
    "policies",
    { coverages: [{ name: "Schedule", limit: "$12,000" }] },
    p,
  );
  await f.write(changed, "policy.issue", issue, 409);
  current = await f.next(current, key(changed));
  const active = await f.write(changed, "policy.issue", issue);
  current = await f.next(current, {
    ...key(active),
    status: "held",
    followUpOn: today,
  });
  await f.bind(current, reconcile(active), 409);
  const alternative = await f.write(
    await f.makePolicy({ number: "OTHER" }),
    "policy.issue",
    issue,
  );
  await f.bind(current, reconcile(alternative), 409);
  await f.send(current, { ...key(active), status: "released" }, 422);
  const released = await f.next(current, {
    ...key(active),
    status: "released",
    resolution: "Wrong original verified by desk",
  });
  assert.equal(released.data.binding.download, undefined);
  const prior = await f.repository.revision(
    "fixture",
    "downloadreviews",
    current.data.binding.download.reviewId,
    3,
  );
  assert.equal(prior.data.status, "held");
});

test("withdrawal corrects a wrong draft selection without freeing an issued transaction or losing history", async (t) => {
  const f = await fixture(t);
  const second = await f.makePolicy({ effectiveDate: "2028-01-02" });
  const held = await f.next(f.d, { status: "held", followUpOn: today });
  const withdrawal = {
    status: "released",
    resolution: "Wrong draft for this transaction",
  };
  await f.send(held, { ...withdrawal, ...key(second) }, 409);
  await f.send(
    held,
    { ...withdrawal, sha256: await f.upload(synthetic()) },
    422,
  );
  const canceled = await f.next(held, withdrawal);
  const [released] = (
    await f.repository.list("fixture", "carrierwork", { limit: 10 })
  ).items;
  assert.equal(released.data.outcome, "released");
  const corrected = await f.next(canceled, {
    ...key(second),
    facts: { ...facts, effectiveDate: second.data.effectiveDate },
    resolution: "Confirmed revised effective date",
  });
  const id = held.data.binding.download.reviewId;
  const current = await f.repository.get("fixture", "downloadreviews", id);
  assert.equal(current.data.status, "released");
  assert.equal(current.data.resolution, withdrawal.resolution);
  assert.equal(
    (await f.repository.revision("fixture", "downloadreviews", id, 1)).data
      .status,
    "held",
  );
  await f.send(held, withdrawal, 409);
  const issued = await f.write(second, "policy.issue", issue);
  const withdrawn = await f.next(corrected, { ...withdrawal, ...key(issued) });
  await f.send(withdrawn, {}, 409);
});

test("a changed applicant invalidates clearance at both issuance and final reconciliation", async (t) => {
  const f = await fixture(t);
  const cleared = await f.next(f.d);
  const changed = await f.command(
    "accounts",
    { legalName: "Different fixture" },
    f.account,
  );
  await f.write(f.p, "policy.issue", issue, 409);
  await f.send(cleared, {}, 422);
  const restored = await f.command("accounts", { legalName: "" }, changed);
  const issued = await f.write(f.p, "policy.issue", issue);
  await f.command("accounts", { name: "New fixture name" }, restored);
  await f.bind(cleared, reconcile(issued), 409);
});

test("a transaction cannot be claimed twice, even by separate simultaneous proposals with the same number", async (t) => {
  const f = await fixture(t);
  const account = await f.command("accounts", {
    name: "Second fixture workshop",
  });
  const second = await f.command("opportunities", {
    ...f.deal.data,
    documentIds: [],
    accountId: account.id,
    preparation: { requirements: [] },
  });
  const d = await f.confirm(second);
  const p = await f.makePolicy({ accountId: account.id });
  const results = await Promise.all(
    [
      [f.d, f.p],
      [d, p],
    ].map(([deal, policy]) =>
      fetch(f.url + "commands", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...manager },
        body: JSON.stringify(
          record(deal, "opportunity.download", { ...f.input, ...key(policy) }),
        ),
      }),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    (await f.repository.list("fixture", "downloadreviews", { limit: 10 })).items
      .length,
    1,
  );
});

test("missing or conflicting issuance identities stay with management and replacement evidence needs a fresh check", async (t) => {
  const f = await fixture(t);
  const hold = { status: "held", followUpOn: today };
  const read = async () =>
    (await f.repository.list("fixture", "carrierwork", { limit: 10 })).items[0];
  let deal = f.d;
  for (const change of [
    { carrier: "" },
    { line: "Equipment" },
    { carrier: "Fixture West" },
  ]) {
    deal = await f.next(deal, { ...hold, facts: { ...facts, ...change } });
    const task = await read();
    assert.equal(task.data.link, null);
    assert.equal(task.data.task, "check_identity");
    // The fixture roster contains only a member. No eligible fallback exists.
    assert.equal(task.data.ownerId, null);
    assert.equal(task.data.route, "unassigned");
    await f.post(
      "commands",
      record(task, "carrier.assign", {
        ownerId: "member-1",
        dueDate: today,
        note: "Check policy",
      }),
      422,
      manager,
    );
  }
  deal = await f.next(deal, hold);
  const task = await read();
  assert.equal(task.data.ownerId, "member-1");
  assert.equal(task.data.task, "check_terms");
  await f.post(
    "commands",
    record(task, "carrier.respond", {
      type: "ready",
      note: "Verified the original",
    }),
  );
  const reply = await read();
  assert.equal(reply.data.status, "review");
  deal = await f.next(deal, hold);
  assert.equal((await read()).version, reply.version);
  await f.next(deal, {
    ...hold,
    sha256: await f.upload(synthetic()),
    resolution: "Received corrected transaction",
  });
  const replacement = await read();
  assert.equal(replacement.id, task.id);
  assert.equal(replacement.data.status, "open");
  assert.equal(replacement.data.response, undefined);
  const history = await f.repository.revision(
    "fixture",
    "carrierwork",
    task.id,
    reply.revision,
  );
  assert.equal(history.data.response.note, "Verified the original");
});
