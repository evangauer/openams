import test from "node:test";
import assert from "node:assert/strict";
import { readTransactions, previewAl3 } from "../dist/al3-preview.js";

// Synthetic framing examples only. These are not carrier exports.
const head = "1MHG176   ".padEnd(176);
const tx = "2TRG212   ".padEnd(212);
const end = "3MTG060   ".padEnd(60);
const policy = (number) =>
  ("5BPI285   F100015BISB10001    " + number.padEnd(25)).padEnd(285, "?");
const bytes = (...groups) => Buffer.from(groups.join(""), "ascii");

test("reads fixed byte boundaries across messages without scanning names in payloads", () => {
  const rows = readTransactions(
    bytes(
      head,
      "\r\n",
      tx,
      "5RMK022   2TRG212   xx",
      policy("TEST-001"),
      "\n",
      tx,
      end,
      head,
      tx,
      policy("TEST-002"),
      end,
    ),
  );
  assert.deepEqual(
    rows.map((r) => [r.message, r.transaction, r.number]),
    [
      [1, 1, "TEST-001"],
      [1, 2, null],
      [2, 1, "TEST-002"],
    ],
  );
  assert.equal(rows[1].issue, "No policy group");
});

test("unsupported fields and duplicate policy groups require manual review", () => {
  for (const group of [
    policy("???"),
    policy(""),
    policy("TEST").replace("F10001", "F20002"),
    policy("TEST") + policy("TEST"),
    "5BPI011    ",
  ]) {
    const [row] = readTransactions(bytes(head, tx, group, end));
    assert.equal(row.number, null);
    assert.ok(row.issue);
  }
});

test("bad lengths, nesting, binary payloads and oversized batches fail as a whole", () => {
  for (const input of [
    "",
    head,
    head + end,
    tx + end,
    head + tx + head + end,
    head + tx + end + "x",
    head + tx + "5BPI000" + end,
    head + tx + "5BPI285" + end,
    head + policy("TEST") + tx + end,
    head + tx + "5RMK010  \0" + end,
    head + tx.repeat(251) + end,
  ])
    assert.throws(() => readTransactions(bytes(input)), {
      code: "unsupported_al3",
    });
});

test("comparison scopes every page and handles ambiguity, missing and incomplete results", async () => {
  const sample = bytes(
    head,
    tx,
    policy("TEST-1"),
    tx,
    policy("TEST-2"),
    tx,
    policy("TEST-3"),
    end,
  );
  const record = (number) => ({
    data: {
      number,
      carrier: "Fictional Mutual",
      status: "active",
      effectiveDate: "2026-01-01",
      expirationDate: "2027-01-01",
      notes: "private",
    },
  });
  const repo = {
    list: async (tenant, kind, opts) => {
      assert.equal(tenant, "test-tenant");
      assert.equal(kind, "policies");
      assert.equal(opts.includeArchived, "false");
      return opts.cursor
        ? { items: [record("TEST-2")], nextCursor: null }
        : { items: [record("TEST-1"), record("TEST-2")], nextCursor: "next" };
    },
  };
  const { rows } = await previewAl3(sample, repo, "test-tenant");
  assert.equal(rows[0].candidate.carrier, "Fictional Mutual");
  assert.ok(!("notes" in rows[0].candidate));
  assert.equal(rows[1].issue, "Multiple policy terms");
  assert.equal(rows[2].issue, "No matching policy number");
  const partial = await previewAl3(
    sample,
    { list: async () => ({ items: [record("TEST-1")], nextCursor: "later" }) },
    "test-tenant",
  );
  assert.ok(
    partial.rows.every(
      (row) => !row.candidate && row.issue === "Policy search incomplete",
    ),
  );
});

const term = (id, data = {}) => ({
  id,
  data: {
    accountId: "fixture-account",
    number: "TEST-123",
    line: "Property",
    carrier: "Fictional Mutual",
    status: "active",
    effectiveDate: "2026-01-01",
    expirationDate: "2027-01-01",
    reinstatements: [],
    ...data,
  },
});
const check = (kind, effectiveDate, transaction = 1, message = 1) => ({
  kind,
  effectiveDate,
  message,
  transaction,
});
const sample = bytes(head, tx, policy("TEST-123"), end);
const run = async (terms, ...checks) =>
  (
    await previewAl3(
      sample,
      { list: async () => ({ items: terms }) },
      "fixture",
      checks,
    )
  ).rows[0];

test("one bounded comparison handles repeated numbers across messages and term boundaries", async () => {
  const batch = bytes(
    head,
    tx,
    policy("TEST-123"),
    tx,
    policy("TEST-123"),
    end,
    head,
    tx,
    policy("TEST-123"),
    tx,
    policy("TEST-123"),
    end,
  );
  const prior = term("first", {
    status: "expired",
    effectiveDate: "2025-01-01",
    expirationDate: "2026-01-01",
  });
  const current = term("second", { previousPolicyId: prior.id });
  let calls = 0;
  const { rows } = await previewAl3(
    batch,
    {
      list: async (tenant, kind, opts) => {
        assert.equal(tenant, "fixture");
        calls++;
        return opts.cursor
          ? { items: [current] }
          : { items: [prior], nextCursor: "next" };
      },
    },
    "fixture",
    [
      check("renewal", "2027-01-01", 1, 2),
      check("cancellation", "2026-01-01", 2),
      check("endorsement", "2026-01-01"),
      check("cancellation", "2026-06-30", 2, 2),
    ],
  );
  assert.equal(calls, 2);
  assert.equal(rows[0].candidate.effectiveDate, "2026-01-01");
  assert.match(rows[1].issue, /Multiple terms/);
  assert.equal(rows[1].candidate, null);
  assert.equal(rows[2].candidate.expirationDate, "2027-01-01");
  assert.equal(rows[3].candidate.status, "active");
  assert.deepEqual(Object.keys(rows[3].candidate).sort(), [
    "carrier",
    "effectiveDate",
    "expirationDate",
    "status",
  ]);
});

test("renewals require a unique eligible predecessor and flag existing or renumbered successors", async () => {
  const renewal = check("renewal", "2027-01-01");
  const previous = term("a", { status: "expired" });
  assert.equal((await run([previous], renewal)).candidate.status, "expired");
  for (const data of [
    { status: "draft" },
    { status: "cancelled" },
    { nonrenewal: {} },
    { expirationDate: "2026-12-31" },
    { expirationDate: "2027-01-02" },
  ])
    assert.equal((await run([term("a", data)], renewal)).candidate, null);
  assert.equal((await run([previous, term("b")], renewal)).candidate, null);
  const next = {
    previousPolicyId: "a",
    effectiveDate: "2027-01-01",
    expirationDate: "2028-01-01",
  };
  assert.match(
    (await run([previous, term("b", next)], renewal)).issue,
    /duplicate renewal/,
  );
  assert.match(
    (await run([previous, term("b", { ...next, number: "OTHER" })], renewal))
      .issue,
    /linked renewal/,
  );
});

test("status, reinstatements, overlaps, ambiguous identity and incomplete scans never produce false certainty", async () => {
  const event = { cancellationDate: "2026-04-01", effectiveDate: "2026-05-01" };
  const active = term("a", { reinstatements: [event] });
  const endorse = check("endorsement", "2026-05-01");
  assert.ok((await run([active], endorse)).candidate);
  for (const date of ["2025-12-31", "2026-04-01", "2026-04-30", "2027-01-01"])
    assert.equal(
      (await run([active], check("endorsement", date))).candidate,
      null,
    );
  assert.ok(
    (await run([active], check("cancellation", "2027-01-01"))).candidate,
  );
  for (const item of [
    active,
    term("b", { status: "cancelled", cancellationDate: "2026-04-01" }),
  ])
    assert.match(
      (await run([item], check("cancellation", "2026-04-01"))).issue,
      /duplicate/,
    );
  assert.equal(
    (await run([term("b", { status: "draft" })], endorse)).candidate,
    null,
  );
  assert.equal((await run([active, term("b")], endorse)).candidate, null);
  for (const mismatch of [
    { carrier: "Other Fictional" },
    { carrierId: "other" },
    { carrierNaic: "00000" },
    { accountId: "other" },
    { line: "Other" },
  ]) {
    const later = term("b", {
      effectiveDate: "2027-01-01",
      expirationDate: "2028-01-01",
      ...mismatch,
    });
    assert.match((await run([active, later], endorse)).issue, /shared/);
    assert.ok(
      (await run([active, { ...later, archivedAt: "2026-01-01" }], endorse))
        .candidate,
    );
  }
  const partial = await previewAl3(
    sample,
    { list: async () => ({ items: [active], nextCursor: "next" }) },
    "fixture",
    [endorse],
  );
  assert.equal(partial.rows[0].canCompare, false);
  assert.equal(partial.rows[0].candidate, null);
});
