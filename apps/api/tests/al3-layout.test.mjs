import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  al3Layout,
  formatChanges,
  parseChanges,
  readChanges,
} from "@openams/contracts";
import { setup } from "./support/submission-fixture.mjs";

// Fictional sample with invented positions. Not a carrier export or a standard.
const example = (name) =>
  readFile(new URL("../../../docs/examples/" + name, import.meta.url));
const sample = await example("Sample-download.al3");
const layout = JSON.parse(await example("Sample-download.layout.json"));
const sha256 = "a".repeat(64);
const text = sample.toString("ascii");
const altered = (from, to) => {
  assert.ok(text.includes(from), from);
  assert.equal(from.length, to.length);
  return Buffer.from(text.replace(from, to), "ascii");
};
const read = (bytes, changes = {}) =>
  readChanges(
    bytes,
    { ...layout, fields: { ...layout.fields, ...changes } },
    sha256,
  );

test("a layout reads each transaction's type, dates, amounts and names, and the result is a valid change file", () => {
  const rows = readChanges(sample, layout, sha256);
  assert.deepEqual(
    rows.map((r) => [r.message, r.transaction, r.number, r.type]),
    [
      [1, 1, "GL-3310", "REN"],
      [1, 2, "GL-3310", "END"],
      [1, 3, "BA-7702", "CAN"],
      [1, 4, "GL-9001", "NBS"],
    ],
  );
  const [renewal, endorsement, cancellation, unread] = rows;
  assert.deepEqual(renewal.fact, {
    number: "GL-3310",
    carrier: "Evergreen Fixture",
    line: "General liability",
    kind: "renewal",
    effectiveDate: "2027-02-01",
    reference: "REN-3310-27",
    delta: null,
    expirationDate: "2028-02-01",
    premium: 247500,
    source: { sha256, message: 1, transaction: 1 },
  });
  assert.deepEqual(
    [endorsement.fact.kind, endorsement.fact.delta, endorsement.fact.premium],
    ["endorsement", 8500, undefined],
  );
  assert.deepEqual(
    [cancellation.fact.kind, cancellation.fact.line, cancellation.fact.delta],
    ["cancellation", "Business auto", null],
  );
  // A type the layout does not map is reported and never guessed.
  assert.equal(unread.fact, null);
  assert.match(unread.problems[0], /Transaction type NBS is not read/);
  const facts = rows.flatMap((r) => (r.fact ? [r.fact] : []));
  assert.deepEqual(parseChanges(formatChanges(facts)), facts);
  // Files without renewals or sources keep the shorter headers.
  const plain = facts.slice(1).map(({ source: _source, ...fact }) => fact);
  assert.deepEqual(parseChanges(formatChanges(plain)), plain);
  assert.throws(() => formatChanges([]));
  assert.throws(() => formatChanges([facts[0], plain[0]]));
});

test("anything that does not read cleanly leaves the transaction without a change", () => {
  const problem = (bytes, pattern, changes) => {
    const [row] = read(bytes, changes).filter((r) => r.problems.length && r.type !== "NBS");
    assert.ok(row, String(pattern));
    assert.equal(row.fact, null);
    assert.match(row.problems.join(" "), pattern);
  };
  problem(altered("REN 20270201", "REN 20270231"), /effective date is not a valid date/);
  problem(altered("REN 20270201", "REN ????????"), /effective date is blank/);
  problem(altered("2028020100000247500", "2027020100000247500"), /does not follow/);
  problem(altered("2028020100000247500", "202802010000024750X"), /term premium is not a valid amount/);
  // Fill characters before a value are padding.
  assert.equal(
    read(altered("2028020100000247500", "20280201??????????1"))[0].fact.premium,
    1,
  );
  problem(altered("2028020100000247500", "????????00000247500"), /expiration date is blank/);
  problem(altered("00000008500+", "????????????"), /premium change is blank/);
  problem(altered("00000008500+", "00000085.00+"), /premium change is not a valid amount/);
  problem(altered("CAN-58               BAUTO", "CAN-58               TRUCK"), /no line for code TRUCK/);
  problem(altered("REN-3310-27 ", "=1+1        "), /formula character/);
  problem(altered("EVGFX ", "OTHER "), /no carrier for code OTHER/);
  problem(sample, /No 9ZZZ group for the effective date/, {
    effectiveDate: { group: "9ZZZ", start: 31, length: 8, format: "yyyymmdd" },
  });
  problem(sample, /too short for the term premium/, {
    premium: { group: "5BPI", start: 280, length: 11, format: "cents" },
  });
  problem(sample, /layout has no expiration date/, { expirationDate: undefined });
  // A credit keeps its sign, a zero stays zero and whole dollars are accepted.
  const [, credit] = read(altered("00000008500+", "00000008500-"));
  assert.equal(credit.fact.delta, -8500);
  const [, free] = read(altered("00000008500+", "00000000000-"));
  assert.equal(Object.is(free.fact.delta, 0), true);
  const [, dollars] = read(altered("00000008500+", "       85.5 "), {
    delta: { group: "2TRG", start: 71, length: 12, format: "dollars" },
  });
  assert.equal(dollars.fact.delta, 8550);
  // Short years, a fixed carrier and a missing reference still give a change.
  const [, short] = read(altered("END 20260615", "END 260615  "), {
    effectiveDate: { group: "2TRG", start: 35, length: 6, format: "yymmdd" },
    carrier: { value: "Evergreen Fixture" },
    reference: undefined,
  });
  assert.equal(short.fact.effectiveDate, "2026-06-15");
  assert.equal(short.fact.reference, "END 2026-06-15");
  // A prior number is kept only when it differs from the new one.
  const renumbered = altered(
    "00000247500" + "?".repeat(25),
    "00000247500" + "GL-3300".padEnd(25),
  );
  assert.equal(read(renumbered)[0].fact.priorNumber, "GL-3300");
});

test("a layout must map transaction codes to known changes and give dates and amounts a format", () => {
  assert.equal(al3Layout.safeParse(layout).success, true);
  const invalid = (fields, extra = {}) =>
    assert.equal(
      al3Layout.safeParse({
        ...layout,
        ...extra,
        fields: { ...layout.fields, ...fields },
      }).success,
      false,
    );
  const { kind, effectiveDate, delta } = layout.fields;
  invalid({ kind: { ...kind, map: { REN: "reissue" } } });
  invalid({ kind: { ...kind, map: undefined } });
  invalid({ kind: { value: "renewal" } });
  invalid({ effectiveDate: { ...effectiveDate, format: "text" } });
  invalid({ effectiveDate: { ...effectiveDate, format: undefined } });
  invalid({ delta: { ...delta, format: "yyyymmdd" } });
  invalid({ delta: { ...delta, start: 7 } });
  invalid({ delta: { ...delta, start: 990, length: 12 } });
  invalid({ delta: { ...delta, group: "trg" } });
  invalid({ surprise: delta });
  invalid({}, { name: "" });
  invalid({}, { secret: true });
});

test("a manager loads the agency layout, reads a stored original and takes it through to recorded policies", async (t) => {
  const f = await setup(t, { carrierInbox: true });
  const manager = { role: "manager" };
  const call = async (path, method = "GET", body, headers = manager) => {
    const response = await fetch(f.url + path, {
      method,
      headers: {
        ...headers,
        ...(body && { "content-type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const upload = async (bytes, name) => {
    const response = await fetch(f.url + "carrier-files", {
      method: "POST",
      headers: {
        ...manager,
        "content-type": "application/octet-stream",
        "x-file-name": name,
      },
      body: bytes,
    });
    assert.equal(response.status, 200);
    return (await response.json()).sha256;
  };
  const issue = async (number, line, premiumCents) => {
    const draft = await f.command("policies", {
      accountId: f.account.id,
      number,
      line,
      carrier: "Evergreen Fixture",
      effectiveDate: "2026-02-01",
      expirationDate: "2027-02-01",
      premiumCents,
    });
    return (
      await f.post("commands", {
        kind: "policies",
        recordId: draft.id,
        expectedVersion: draft.version,
        id: randomUUID(),
        action: "policy.issue",
        data: { sourceReference: "Policy copy" },
      })
    ).records[0];
  };
  const liability = await issue("GL-3310", "General liability", 225000);
  await issue("BA-7702", "Business auto", 180000);
  const original = await upload(sample, "Sample-download.al3");

  // Nothing is read until the agency supplies its own layout.
  assert.deepEqual((await call("carrier-files/layout")).body, { saved: null });
  const before = await call(`carrier-files/${original}/read`);
  assert.equal(before.status, 409);
  assert.equal(before.body.error, "no_layout");
  assert.equal((await call("carrier-files/layout", "POST", layout, { role: "member" })).status, 403);
  assert.equal(
    (await call("carrier-files/layout", "POST", { ...layout, fields: {} })).status,
    400,
  );
  const saved = await call("carrier-files/layout", "POST", layout);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.saved.layout.name, layout.name);
  assert.ok(saved.body.saved.savedBy);
  assert.deepEqual((await call("carrier-files/layout")).body, saved.body);

  const reading = await call(`carrier-files/${original}/read`);
  assert.equal(reading.status, 200);
  assert.equal(reading.body.name, "Sample-download.al3");
  assert.equal(reading.body.layout.name, layout.name);
  assert.deepEqual(
    reading.body.rows.map((r) => [r.type, r.fact?.kind ?? null]),
    [
      ["REN", "renewal"],
      ["END", "endorsement"],
      ["CAN", "cancellation"],
      ["NBS", null],
    ],
  );
  assert.equal(reading.body.rows[0].fact.source.sha256, original);
  // Reading saved nothing and changed nothing.
  assert.deepEqual(
    await f.repository.get("fixture", "policies", liability.id),
    liability,
  );
  // Only a download can be read.
  const csv = formatChanges(reading.body.rows.flatMap((r) => (r.fact ? [r.fact] : [])));
  const changes = await upload(csv, "Read-sample.changes.csv");
  assert.equal((await call(`carrier-files/${changes}/read`)).status, 422);

  // The saved change file pairs with the original and offers each change.
  const check = async (prior) =>
    (
      await f.post(
        "commands",
        {
          id: randomUUID(),
          kind: "carrierchanges",
          action: "carrier.reconcile",
          recordId: prior?.id,
          expectedVersion: prior?.version,
          data: { sha256: changes },
        },
        200,
        manager,
      )
    ).records[0];
  const batch = await check();
  assert.deepEqual(
    batch.data.rows.map((r) => [r.fact.kind, r.status, r.recordable]),
    [
      ["renewal", "exception", true],
      ["endorsement", "exception", true],
      ["cancellation", "exception", true],
    ],
  );
  // Recording the renewal with the ordinary commands links the original's position.
  const draft = (
    await f.post("commands", {
      kind: "policies",
      recordId: liability.id,
      expectedVersion: liability.version,
      id: randomUUID(),
      action: "policy.renew",
      data: {
        number: "GL-3310",
        effectiveDate: "2027-02-01",
        expirationDate: "2028-02-01",
        premiumCents: 247500,
      },
    })
  ).records.find((r) => r.id !== liability.id);
  await f.post("commands", {
    kind: "policies",
    recordId: draft.id,
    expectedVersion: draft.version,
    id: randomUUID(),
    action: "policy.issue",
    data: { sourceReference: "REN-3310-27" },
  });
  const checked = await check(batch);
  assert.equal(checked.data.rows[0].status, "matched");
  assert.equal(checked.data.rows[0].recorded.termId, draft.id);

  // Removing the layout stops reading again.
  assert.deepEqual((await call("carrier-files/layout/remove", "POST")).body, {
    saved: null,
  });
  assert.equal((await call(`carrier-files/${original}/read`)).status, 409);
});
