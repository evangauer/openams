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
