import test from "node:test";
import assert from "node:assert/strict";
import { readTransactions, previewAl3 } from "../dist/al3-preview.js";
import { recordLinks } from "../dist/repository.js";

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

test("a file with nothing in it to rely on is refused", () => {
  for (const input of [
    "",
    head,
    head + end,
    tx + end,
    head + tx + head + end,
    head + tx + "5BPI000" + end,
    head + tx + "5BPI285" + end,
    "Not a download at all. 1MHG and 2TRG are only words here.",
  ])
    assert.throws(() => readTransactions(bytes(input)), {
      code: "unsupported_al3",
    });
  assert.throws(() => readTransactions(bytes(head + tx.repeat(10_001) + end)), {
    code: "too_many_transactions",
  });
});

const seen = (input) =>
  readTransactions(Buffer.isBuffer(input) ? input : bytes(input)).map((row) => [
    row.message, row.transaction, row.number, Boolean(row.lost),
  ]);
test("damage stays in the transaction it is in, and the others are read", () => {
  const whole = (number) => tx + policy(number);
  // A wrong length: reading goes on at the next transaction that counts out exactly.
  assert.deepEqual(
    seen(head + whole("ONE") + tx + policy("TWO") + "5RMK099 too short" + whole("THREE") + end),
    [[1, 1, "ONE", false], [1, 2, "TWO", true], [1, 3, "THREE", false]],
  );
  // The names alone are not enough to start again, because free text can hold them.
  assert.deepEqual(
    seen(head + whole("ONE") + "5RMK999   2TRG212   1MHG176   nothing follows" + head + whole("TWO") + end),
    [[1, 1, "ONE", true], [2, 1, "TWO", false]],
  );
  // Cut short, or followed by something that isn't a download.
  assert.deepEqual(seen(bytes(head, whole("ONE"), whole("TWO")).subarray(0, -9)), [
    [1, 1, "ONE", false], [1, 2, null, true],
  ]);
  assert.deepEqual(seen(head + whole("ONE") + end + "End of transmission"), [
    [1, 1, "ONE", false], [2, 1, null, true],
  ]);
  // Lines before the first message, as some mailbox programs add.
  assert.deepEqual(seen("Received 02:14\r\n" + head + whole("ONE") + end), [
    [1, 1, null, true], [2, 1, "ONE", false],
  ]);
  // An odd character with the right length harms nothing it isn't in.
  const accent = Buffer.concat([
    bytes(head, tx, "5RMK012  "), Buffer.from([0xe9, 0]), bytes(" ", policy("ONE"), whole("TWO").replace("TWO", "T@O"), end),
  ]);
  assert.deepEqual(seen(accent).map((row) => row[2]), ["ONE", null]);
  const inside = policy("ONE").replace("??", "\u00e9?");
  const [row] = readTransactions(Buffer.from(head + tx + inside + end, "latin1"));
  assert.deepEqual([row.number, row.lost], [null, undefined]);
  assert.match(row.issue, /character that can't be read/);
});
test("a night far larger than one screen is read once, and hostile input stays quick", () => {
  const many = readTransactions(bytes(head + (tx + policy("BOOK-1")).repeat(5_000) + end));
  assert.equal(many.length, 5_000);
  const started = performance.now();
  // Every start leads into the same long path that never ends a message.
  assert.throws(() => readTransactions(bytes(head + "x" + "2TRG010   ".repeat(400_000))), { code: "unsupported_al3" });
  assert.ok(performance.now() - started < 15_000);
});

test("comparison reads one agency's terms by number and handles ambiguity and missing numbers", async () => {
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
  const record = (id, number) => ({
    id,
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
    linked: async (tenant, kind, links) => {
      assert.equal(tenant, "test-tenant");
      assert.equal(kind, "policies");
      assert.deepEqual(links, ["number:TEST1", "number:TEST2", "number:TEST3"]);
      return [record("a", "test 1"), record("b", "TEST-2"), record("c", "TEST-2")];
    },
  };
  const { rows } = await previewAl3(sample, repo, "test-tenant");
  assert.equal(rows[0].candidate.carrier, "Fictional Mutual");
  assert.ok(!("notes" in rows[0].candidate));
  assert.equal(rows[1].issue, "Multiple policy terms");
  assert.equal(rows[2].issue, "No matching policy number");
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
/** Terms by link, as the repository finds them. */
const book = (terms) => ({
  linked: async (tenant, _kind, links) => {
    assert.equal(tenant, "fixture");
    return terms.filter((term) =>
      recordLinks({ kind: "policies", ...term }).some((link) =>
        links.includes(link),
      ),
    );
  },
});
const run = async (terms, ...checks) =>
  (await previewAl3(sample, book(terms), "fixture", checks)).rows[0];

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
  const { rows } = await previewAl3(
    batch,
    book([prior, current]),
    "fixture",
    [
      check("renewal", "2027-01-01", 1, 2),
      check("cancellation", "2026-01-01", 2),
      check("endorsement", "2026-01-01"),
      check("cancellation", "2026-06-30", 2, 2),
    ],
  );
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

test("status, reinstatements, overlaps and ambiguous identity never produce false certainty", async () => {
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
    const known = term("a", { carrierId: "one", carrierNaic: "11111" });
    const later = term("b", {
      effectiveDate: "2027-01-01",
      expirationDate: "2028-01-01",
      ...mismatch,
    });
    assert.match((await run([known, later], endorse)).issue, /shared/);
    assert.ok(
      (await run([active, { ...later, archivedAt: "2026-01-01" }], endorse))
        .candidate,
    );
  }
  // A blank identifier is unknown, and a line can go by another name.
  const later = term("b", {
    effectiveDate: "2027-01-01",
    expirationDate: "2028-01-01",
    carrierNaic: "11111",
    line: "commercial property",
  });
  assert.ok((await run([active, later], endorse)).candidate);
});
