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

test("with reading on arrival turned on, an uploaded download is saved as a change file once and no policy changes", async (t) => {
  const f = await setup(t, { carrierInbox: true });
  // Other test files share the fixture agency's inbox on the Firestore
  // emulator, so this one counts files in an agency of its own.
  const tenant = "arrival_" + randomUUID();
  const manager = { role: "manager", tenant };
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
  const upload = async (bytes, name = "Sample-download.al3") => {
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
  const files = async () => (await call("carrier-files")).body.files;
  const send = async (command) =>
    (await f.post("commands", { id: randomUUID(), ...command }, 200, manager))
      .records;
  const [account] = await send({
    kind: "accounts",
    action: "create",
    data: { name: "Foxglove Workshop" },
  });
  const [draft] = await send({
    kind: "policies",
    action: "create",
    data: {
      accountId: account.id,
      number: "GL-3310",
      line: "General liability",
      carrier: "Evergreen Fixture",
      effectiveDate: "2026-02-01",
      expirationDate: "2027-02-01",
      premiumCents: 225000,
    },
  });
  const [policy] = await send({
    kind: "policies",
    recordId: draft.id,
    expectedVersion: draft.version,
    action: "policy.issue",
    data: { sourceReference: "Policy copy" },
  });

  // The setting needs a layout, a manager and an explicit choice.
  const none = await call("carrier-files/layout/arrival", "POST", { on: true });
  assert.equal(none.status, 409);
  assert.equal(none.body.error, "no_layout");
  await call("carrier-files/layout", "POST", layout);
  const original = await upload(sample);
  assert.equal((await files()).length, 1);
  assert.equal((await files())[0].reading, undefined);
  assert.equal(
    (await call("carrier-files/layout/arrival", "POST", { on: true }, { role: "member" })).status,
    403,
  );
  assert.equal(
    (await call("carrier-files/layout/arrival", "POST", { on: "yes" })).status,
    400,
  );
  const on = await call("carrier-files/layout/arrival", "POST", { on: true });
  assert.equal(on.body.saved.onArrival, true);
  assert.equal(on.body.saved.layout.name, layout.name);

  // The next arrival is read. Three transactions read and one did not.
  assert.equal(await upload(sample), original);
  const [written, download] = await files();
  assert.equal(download.sha256, original);
  assert.deepEqual(
    { ...download.reading, at: null },
    {
      at: null,
      layout: layout.name,
      changes: 3,
      unread: 1,
      files: [written.sha256],
      checked: 1,
    },
  );
  assert.equal(written.source, "reader");
  assert.equal(written.origin, original);
  assert.equal(written.name, `Read-${original.slice(0, 10)}-1.changes.csv`);
  assert.equal(written.reviewedAt, null);
  // It is exactly the file a manager would save from the reading by hand.
  const expected = formatChanges(
    readChanges(sample, layout, original).flatMap((r) => (r.fact ? [r.fact] : [])),
  );
  const content = await fetch(f.url + `carrier-files/${written.sha256}/content`, {
    headers: manager,
  });
  assert.equal(await content.text(), expected);
  const reading = await call(`carrier-files/${original}/read`);
  assert.deepEqual(reading.body.arrival, download.reading);

  // The file was checked on arrival under the uploading manager, so nothing
  // is left waiting. The change with something in doubt has a case with a due date,
  // and the two that agree with their policy only wait to be recorded.
  const waiting = async (headers = manager) =>
    (await call("session", "GET", undefined, headers)).body.carrierChangesWaiting;
  assert.equal(await waiting(), 0);
  const [batch] = (
    await f.repository.list(tenant, "carrierchanges", { limit: 5 })
  ).items;
  assert.equal(batch.data.sha256, written.sha256);
  assert.equal(batch.updatedBy, "member-1");
  const cases = (await f.repository.list(tenant, "carrierwork", { limit: 9 }))
    .items;
  assert.deepEqual(
    cases.map((c) => [c.data.sourceId, c.data.status]),
    [[batch.id, "open"]],
  );

  // A resend adds nothing and keeps the first reading.
  await upload(sample);
  assert.deepEqual(await files(), [written, download]);

  // The check offers what is not on the policy yet, and nothing is recorded.
  assert.deepEqual(
    batch.data.rows.map((r) => [r.fact.kind, r.fact.number, r.recordable ?? false]),
    [
      ["renewal", "GL-3310", true],
      ["endorsement", "GL-3310", true],
      ["cancellation", "BA-7702", false],
    ],
  );
  assert.deepEqual(
    await f.repository.get(tenant, "policies", policy.id),
    policy,
  );
  // A manager's recheck works as it does for any file.
  const [again] = await send({
    kind: "carrierchanges",
    action: "carrier.reconcile",
    recordId: batch.id,
    expectedVersion: batch.version,
    data: { sha256: written.sha256 },
  });
  assert.equal(again.data.rows.length, 3);
  // A hand-uploaded change file still waits for a manager to start its check.
  await upload(
    formatChanges([{ ...batch.data.rows[1].fact, reference: "END-HAND", source: undefined }].map(
      ({ source: _s, ...fact }) => fact,
    )),
    "hand.changes.csv",
  );
  assert.equal(await waiting(), 1);
  assert.equal(await waiting({ role: "member", tenant }), 0);

  // A file that is not a download is receipted and left alone. One that
  // cannot be read keeps its receipt and says why.
  const notice = await upload(
    Buffer.from("%PDF-1.4\n% Fictional\n"),
    "notice.pdf",
  );
  const broken = await upload(Buffer.from("not a download"), "broken.al3");
  const all = await files();
  assert.equal(all.length, 5);
  const failed = all.find((r) => r.sha256 === broken).reading;
  assert.equal(all.find((r) => r.sha256 === notice).reading, undefined);
  assert.deepEqual([failed.changes, failed.files], [0, []]);
  assert.match(failed.problem, /incomplete or uses an unsupported/);

  // Replacing the layout turns the setting off until it is chosen again.
  const replaced = await call("carrier-files/layout", "POST", {
    ...layout,
    name: "Second fictional layout",
  });
  assert.equal(replaced.body.saved.onArrival, undefined);
  const later = await upload(altered("REN-3310-27", "REN-3310-28"), "later.al3");
  assert.equal((await files()).find((r) => r.sha256 === later).reading, undefined);
  assert.equal((await files()).length, 6);
  const off = await call("carrier-files/layout/arrival", "POST", { on: false });
  assert.equal(off.body.saved.onArrival, false);
});

test("a layout that maps a new business code reads the whole term and never a prior number", () => {
  // Fill the fictional fourth transaction's term end and premium.
  const at = text.lastIndexOf("5BPI");
  const filled = Buffer.from(
    text.slice(0, at + 55) + "20271101" + "00000310000" + text.slice(at + 74),
    "ascii",
  );
  assert.equal(filled.length, sample.length);
  const kind = {
    ...layout.fields.kind,
    map: { ...layout.fields.kind.map, NBS: "new_business" },
  };
  const rows = read(filled, { kind });
  assert.deepEqual(rows[3].fact, {
    number: "GL-9001",
    carrier: "Evergreen Fixture",
    line: "General liability",
    kind: "new_business",
    effectiveDate: "2026-11-01",
    reference: "NEW-12",
    delta: null,
    expirationDate: "2027-11-01",
    premium: 310000,
    source: { sha256, message: 1, transaction: 4 },
  });
  const facts = rows.flatMap((r) => (r.fact ? [r.fact] : []));
  assert.deepEqual(parseChanges(formatChanges(facts)), facts);
  // Without its end and premium, new business yields no change.
  assert.deepEqual(read(sample, { kind })[3].problems, [
    "The expiration date is blank.",
    "The term premium is blank.",
  ]);
});
