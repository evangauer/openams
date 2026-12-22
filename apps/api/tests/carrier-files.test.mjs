import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import express from "express";
import {
  backend,
  openRepository,
  openFiles,
  firebaseServices,
} from "./support/backend.mjs";
import { createAmsRouter } from "../dist/routes.js";
import {
  SqliteCarrierStore,
  FirestoreCarrierStore,
} from "../dist/carrier-store.js";
import { fileHash } from "../dist/files.js";
import { connector } from "../../../scripts/carrier-connector.mjs";
import {
  createLocalBackup,
  restoreLocalBackup,
} from "../../../scripts/backup.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "carrier-intake-"));
  const folder = join(root, "exports");
  await mkdir(folder);
  const repository = openRepository(join(root, "agency.sqlite"));
  const files = openFiles(join(root, "files"));
  const store =
    backend === "sqlite"
      ? new SqliteCarrierStore(repository)
      : new FirestoreCarrierStore((await firebaseServices()).firestore);
  const tenantId = "fictional_" + randomUUID(),
    other = "other_" + randomUUID();
  const member = {
    id: "reviewer",
    name: "Test Manager",
    role: "manager",
    active: true,
  };
  const team = [member];
  const state = { blocked: false, enabled: true, demo: false };
  const app = express();
  app.use(express.json());
  app.use(
    "/api",
    createAmsRouter({
      authenticate(req, res, next) {
        if (!req.get("x-test-user")) return res.sendStatus(401);
        const acting =
          team.find((m) => m.id === req.get("x-test-actor")) ?? member;
        res.locals.amsActor = {
          tenantId: req.get("x-test-user"),
          userId: acting.id,
          name: acting.name,
          role: acting.role,
        };
        next();
      },
      actor: (req) => req.res.locals.amsActor,
      members: async () => team,
      workspaceName: async () => "Fictional Agency",
      enabled: async () => state.enabled,
      repository: () => repository,
      files,
      demo: { info: () => (state.demo ? {} : null) },
      carrierFiles: {
        store,
        guard: (req, res, next) => {
          assert.equal(res.locals.amsActor.tenantId, tenantId);
          if (state.blocked) return res.sendStatus(402);
          next();
        },
      },
    }),
  );
  const listener = app.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const server = "http://127.0.0.1:" + listener.address().port;
  t.after(async () => {
    listener.close();
    repository.close();
    await rm(root, { recursive: true, force: true });
  });
  const manage = (path = "", method = "GET", user = tenantId, body, actor) =>
    fetch(server + "/api/ams/carrier-files" + path, {
      method,
      body,
      headers: {
        ...(actor && { "x-test-actor": actor }),
        "x-test-user": user,
        "content-type": "application/octet-stream",
        "x-file-name": "manual.dat",
      },
    });
  const issued = await manage("/key", "POST");
  assert.equal(issued.status, 201);
  const { key } = await issued.json();
  const data = Buffer.from([255, 1, 0, 13, 10]),
    hash = fileHash(data);
  const send = (headers = {}, body = data) =>
    fetch(server + "/api/carrier-files", {
      method: "POST",
      body,
      headers: {
        authorization: "Bearer " + key,
        "content-type": "application/octet-stream",
        "x-file-sha256": hash,
        "x-file-name": "test.001",
        "x-openams-workspace": other,
        ...headers,
      },
    });
  const feeds = (body, path = "", user = tenantId, actor) =>
    fetch(server + "/api/ams/carrier-files/direct" + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(actor && { "x-test-actor": actor }),
        "x-test-user": user,
        "content-type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  const deliver = (grant, id, body = data, extra = {}) =>
    send(
      {
        authorization: "Bearer " + grant.key,
        "x-openams-pairing": grant.pairing,
        "x-delivery-id": id,
        "x-file-sha256": fileHash(body),
        ...extra,
      },
      body,
    );
  return {
    feeds,
    deliver,
    files,
    manage,
    send,
    store,
    member,
    team,
    state,
    folder,
    root,
    other,
    tenantId,
    config: { server, key },
    data,
    hash,
  };
}
test("real connector to inbox preserves bytes, review, tenant boundaries and retries", async (t) => {
  const {
    manage,
    send,
    store,
    folder,
    root,
    other,
    tenantId,
    config,
    data,
    hash,
  } = await fixture(t);
  await writeFile(join(folder, "Sample file.AL3"), data);
  await writeFile(join(folder, "Sample file.AL3.ready"), hash);
  const client = await connector({
    folder,
    state: join(root, "state"),
    config,
  });
  try {
    assert.equal((await client.scan(1)).confirmed, 1);
  } finally {
    client.close();
  }
  const page = await (await manage()).json();
  assert.equal(page.files.length, 1);
  assert.equal(page.files[0].name, "Sample file.AL3");
  assert.equal(page.files[0].sha256, hash);
  assert.deepEqual(Object.keys(page.connector).sort(), [
    "expiresAt",
    "issuedBy",
    "pairing",
    "paused",
    "testReceipt",
  ]);
  assert.equal((await manage("/key", "POST")).status, 409);
  const path = "/" + hash;
  const res = await manage(path + "/content");
  assert.match(res.headers.get("content-disposition"), /^attachment/);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), data);
  assert.deepEqual((await (await manage("", "GET", other)).json()).files, []);
  assert.equal((await manage(path + "/content", "GET", other)).status, 404);
  assert.equal((await manage(path + "/review", "POST", other)).status, 404);
  assert.equal((await manage(path + "/review", "POST")).status, 200);
  const reviewed = await store.get(tenantId, hash);
  assert.equal(reviewed.reviewedBy, "reviewer");
  assert.deepEqual(await (await send()).json(), {
    sha256: hash,
    bytes: data.length,
  });
  assert.equal((await manage("", "POST", tenantId, data)).status, 200);
  assert.deepEqual(await store.get(tenantId, hash), reviewed);
  assert.equal((await manage("", "POST", other, data)).status, 200);
  assert.equal((await store.get(other, hash)).reviewedBy, null);
  assert.equal((await manage("/revoke", "POST")).status, 200);
  assert.equal((await send()).status, 401);
  assert.equal((await manage(path + "/content")).status, 200);
});
test("upload requires a valid grant, active issuer, access, safe name and matching bytes", async (t) => {
  const { send, manage, member, state, config, store, tenantId } =
    await fixture(t);
  for (const json of [[1, 2, 3], { length: 5, byteLength: 5 }]) {
    const fake = await send(
      { "content-type": "application/json" },
      JSON.stringify(json),
    );
    assert.equal(fake.status, 415);
    assert.equal((await fake.json()).error, "binary_required");
  }
  assert.equal((await send({ authorization: "Bearer fake" })).status, 401);
  assert.equal(
    (
      await fetch(config.server + "/api/ams/carrier-files", {
        headers: { authorization: "Bearer " + config.key },
      })
    ).status,
    401,
  );
  assert.equal((await send({ "x-file-name": "..%2Fevil.xml" })).status, 400);
  assert.equal((await send({ "x-file-name": "bad.exe" })).status, 400);
  assert.equal((await send({ "x-file-sha256": "a".repeat(64) })).status, 422);
  assert.equal((await send({}, Buffer.alloc(0))).status, 400);
  state.blocked = true;
  assert.equal((await send()).status, 402);
  state.blocked = false;
  state.enabled = false;
  assert.equal((await send()).status, 401);
  state.enabled = true;
  member.role = "viewer";
  assert.equal((await manage()).status, 403);
  assert.equal((await send()).status, 403);
  member.role = "admin";
  member.active = false;
  assert.equal((await send()).status, 403);
  member.active = true;
  state.demo = true;
  assert.equal((await manage()).status, 403);
  assert.equal((await send()).status, 401);
  state.demo = false;
  const grant = await store.grant(tenantId);
  await store.revoke(tenantId);
  await store.issue(tenantId, {
    ...grant,
    expiresAt: new Date(0).toISOString(),
  });
  assert.equal((await send()).status, 401);
  assert.deepEqual((await (await manage()).json()).files, []);
});
test(
  "local recovery retains originals and forgets connector grants",
  { skip: backend !== "sqlite" },
  async (t) => {
    const { root, send, tenantId, hash, data, feeds, deliver } =
      await fixture(t);
    assert.equal((await send()).status, 200);
    const feed = await (await feeds({ feed: "restore-test" })).json();
    assert.equal((await deliver(feed, "receipt")).status, 201);
    const snapshot = root + "-backup",
      restored = root + "-restored";
    t.after(() =>
      Promise.all(
        [snapshot, restored].map((path) =>
          rm(path, { recursive: true, force: true }),
        ),
      ),
    );
    const manifest = await createLocalBackup(root, snapshot);
    assert.equal(manifest.carrierOriginalCount, 1);
    await restoreLocalBackup(snapshot, restored);
    const repository = openRepository(join(restored, "agency.sqlite"));
    try {
      const store = new SqliteCarrierStore(repository);
      assert.equal(await store.grant(tenantId), null);
      assert.deepEqual(await store.direct.feeds(tenantId), []);
      assert.ok(
        (await store.direct.find(tenantId, "restore-test", "receipt"))
          .receivedAt,
      );
      assert.equal((await store.get(tenantId, hash)).name, "test.001");
      assert.deepEqual(
        await openFiles(join(restored, "files")).get(
          `ams-documents/${tenantId}/carrier-files/${hash}`,
        ),
        data,
      );
    } finally {
      repository.close();
    }
  },
);

test("paging keeps all receipts when timestamps tie", async (t) => {
  const { store, tenantId, manage } = await fixture(t);
  const hashes = Array.from({ length: 52 }, (_, n) =>
    fileHash(Buffer.from(String(n))),
  );
  await Promise.all(
    hashes.map((sha256) =>
      store.put(tenantId, {
        sha256,
        name: "example.dat",
        bytes: 12,
        receivedAt: "2026-01-02T03:04:05.006Z",
        receivedBy: "manager",
        source: "manual",
        reviewedAt: null,
        reviewedBy: null,
      }),
    ),
  );
  const first = await (await manage()).json();
  assert.equal(first.files.length, 50);
  const next = await (
    await manage("?before=" + encodeURIComponent(first.next))
  ).json();
  assert.equal(next.next, null);
  assert.deepEqual(
    [...first.files, ...next.files].map((file) => file.sha256),
    hashes.sort().reverse(),
  );
  assert.equal((await manage("?before=bad")).status, 400);
});

test("preview is tenant scoped, read only and unavailable to connector keys", async (t) => {
  const { manage, send, store, tenantId, other, member, config } =
    await fixture(t);
  const bytes = Buffer.from(
    "1MHG176   ".padEnd(176) +
      "2TRG212   ".padEnd(212) +
      "5BPI285   F100015BISB10001    TEST-123".padEnd(285) +
      "3MTG060   ".padEnd(60),
  );
  const hash = fileHash(bytes);
  assert.equal((await send({ "x-file-sha256": hash }, bytes)).status, 200);
  const path = "/" + hash + "/preview";
  assert.equal((await manage(path, "GET", other)).status, 404);
  const response = await manage(path);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const { rows } = await response.json();
  assert.equal(rows[0].number, "TEST-123");
  assert.equal(rows[0].candidate, null);
  assert.equal((await store.get(tenantId, hash)).reviewedAt, null);
  assert.equal(
    (
      await fetch(config.server + "/api/ams/carrier-files" + path, {
        headers: { authorization: "Bearer " + config.key },
      })
    ).status,
    401,
  );
  assert.equal((await send()).status, 200);
  assert.equal(
    (
      await manage(
        "/" + fileHash(Buffer.from([255, 1, 0, 13, 10])) + "/preview",
      )
    ).status,
    422,
  );
  member.role = "viewer";
  assert.equal((await manage(path)).status, 403);
});

test("term checks bind only to verified original positions and reject client-supplied targets", async (t) => {
  const { send, config, tenantId, other, member, store } = await fixture(t);
  const bytes = Buffer.from(
    "1MHG176   ".padEnd(176) +
      "2TRG212   ".padEnd(212) +
      "5BPI285   F100015BISB10001    TEST-123".padEnd(285) +
      "2TRG212   ".padEnd(212) +
      "3MTG060   ".padEnd(60),
  );
  const hash = fileHash(bytes);
  assert.equal((await send({ "x-file-sha256": hash }, bytes)).status, 200);
  const check = {
    message: 1,
    transaction: 1,
    kind: "endorsement",
    effectiveDate: "2028-02-29",
  };
  const compare = (checks, tenant = tenantId) =>
    fetch(config.server + "/api/ams/carrier-files/" + hash + "/preview", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(tenant
          ? { "x-test-user": tenant }
          : { authorization: "Bearer " + config.key }),
      },
      body: JSON.stringify({ checks }),
    });
  const response = await compare([check]);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(
    (await response.json()).rows[0].issue,
    "No matching policy number",
  );
  for (const checks of [
    [],
    [check, check],
    Array(251).fill(check),
    ...[
      { effectiveDate: "2026-02-29" },
      { message: 2 },
      { transaction: 2 },
      { transaction: 3 },
      { number: "TEST-999" },
      { tenantId: other },
      { kind: "issue" },
      { policyId: "other" },
    ].map((fields) => [{ ...check, ...fields }]),
  ])
    assert.equal((await compare(checks)).status, 400);
  assert.equal((await compare([check], other)).status, 404);
  assert.equal((await compare([check], null)).status, 401);
  member.role = "viewer";
  assert.equal((await compare([check])).status, 403);
  assert.equal((await store.get(tenantId, hash)).reviewedAt, null);
});

test("guided delivery pins the agency and server, sends only its fictional file and deduplicates repeated runs", async (t) => {
  const { root, folder, config, manage, other } = await fixture(t);
  const { connector: grant } = await (await manage()).json();
  assert.match(grant.pairing, /^[0-9a-f]{24}$/);
  assert.equal(grant.testReceipt, null);
  const configPath = join(root, "config.json");
  await writeFile(configPath, JSON.stringify(config));
  await writeFile(join(root, "unrelated.dat"), "do not scan");
  const cmd = fileURLToPath(
    new URL("../../../scripts/carrier-connector.mjs", import.meta.url),
  );
  const run = (pairing = grant.pairing, server = config.server, extra = []) =>
    promisify(execFile)(
      process.execPath,
      [
        cmd,
        "--config",
        configPath,
        "--test",
        "--pairing",
        pairing,
        "--server",
        server,
        ...extra,
      ],
      {
        cwd: root,
        env: { ...process.env, TMPDIR: folder, TEMP: folder, TMP: folder },
      },
    );
  await assert.rejects(run("a".repeat(24)), /Configuration does not match/);
  await assert.rejects(
    run(grant.pairing, "https://example.invalid"),
    /Configuration does not match/,
  );
  for (const extra of [
    ["--folder", root],
    ["--once"],
    ["--stage", "unrelated.dat"],
    ["--require-ready"],
  ])
    await assert.rejects(run(undefined, undefined, extra));
  assert.equal((await (await manage()).json()).files.length, 0);
  const first = await run();
  const again = await run();
  assert.equal(first.stdout, again.stdout);
  assert.ok(!first.stdout.includes(config.key));
  const page = await (await manage()).json();
  assert.equal(page.files.length, 1);
  assert.equal(page.files[0].name, "openams-test-" + grant.pairing + ".dat");
  assert.equal(page.files[0].source, "connector");
  const checksum = page.files[0].sha256.slice(0, 12);
  assert.ok(first.stdout.includes(checksum));
  assert.deepEqual(page.connector.testReceipt, {
    receivedAt: page.files[0].receivedAt,
    checksum,
  });
  assert.equal((await (await manage("", "GET", other)).json()).connector, null);
  assert.equal((await manage("/revoke", "POST")).status, 200);
  await assert.rejects(run(), /Upload refused/);
  assert.deepEqual(await readdir(folder), []);
  assert.equal((await manage("/key", "POST")).status, 201);
  const next = (await (await manage()).json()).connector;
  assert.notEqual(next.pairing, grant.pairing);
  assert.equal(next.testReceipt, null);
  await assert.rejects(run(next.pairing), /Configuration does not match/);
});

test("a manual upload cannot stand in for a connector receipt", async (t) => {
  const { manage, tenantId } = await fixture(t);
  const { pairing } = (await (await manage()).json()).connector;
  const body = Buffer.from("OpenAMS fictional delivery " + pairing + "\n");
  assert.equal((await manage("", "POST", tenantId, body)).status, 200);
  assert.equal((await (await manage()).json()).connector.testReceipt, null);
});

test("direct sender identity, stable retries, AL3 counts and duplicate originals preserve manual review", async (t) => {
  const { feeds, deliver, manage, other, tenantId, store } = await fixture(t);
  const response = await feeds({ feed: "daily" });
  assert.equal(response.status, 201);
  const grant = await response.json();
  assert.equal((await feeds({ feed: "daily" })).status, 409);
  const body = Buffer.from(
    "1MHG176   ".padEnd(176) +
      "2TRG212   ".padEnd(212) +
      "3MTG060   ".padEnd(60),
  );
  const upload = () =>
    deliver(grant, "batch-1", body, { "x-transaction-count": "2" });
  const first = await upload();
  assert.equal(first.status, 201);
  const receipt = await first.json();
  assert.deepEqual(receipt, {
    deliveryId: "batch-1",
    sha256: fileHash(body),
    bytes: body.length,
    receivedAt: receipt.receivedAt,
    replayed: false,
  });
  assert.ok(receipt.receivedAt);
  const row = await store.get(tenantId, receipt.sha256);
  assert.equal(row.source, "direct");
  assert.equal(row.feed, "daily");
  assert.equal(
    (await manage("/" + receipt.sha256 + "/review", "POST")).status,
    200,
  );
  const reviewed = await store.get(tenantId, receipt.sha256);
  const again = await upload();
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { ...receipt, replayed: true });
  assert.equal(
    (await deliver(grant, "batch-1", body, { "x-transaction-count": "1" }))
      .status,
    409,
  );
  assert.equal(
    (await deliver(grant, "batch-1", Buffer.from("changed"))).status,
    409,
  );
  assert.equal((await deliver(grant, "batch-2", body)).status, 201);
  const second = await (await feeds({ feed: "backup-feed" })).json();
  assert.equal((await deliver(second, "batch-1", body)).status, 201);
  assert.deepEqual(await store.get(tenantId, receipt.sha256), reviewed);
  assert.equal((await manage().then((r) => r.json())).files.length, 1);
  const page = await (await feeds()).json();
  assert.equal(page.deliveries.length, 3);
  assert.equal(page.deliveries.filter((r) => r.reusedOriginal).length, 2);
  assert.equal(JSON.stringify(page).includes(grant.key), false);
  assert.equal(
    JSON.stringify(page).includes(fileHash(Buffer.from(grant.key))),
    false,
  );
  const one = await (
    await feeds(null, "?feed=daily&deliveryId=batch-1")
  ).json();
  assert.equal(one.deliveries.length, 1);
  assert.equal(one.deliveries[0].observedCount, 1);
  assert.equal(one.deliveries[0].expectedCount, 2);
  const checks = [
    { feed: "daily", deliveryId: "batch-1" },
    { feed: "daily", deliveryId: "missing" },
  ];
  assert.deepEqual(
    await (await feeds(checks, "/check")).json(),
    one.deliveries,
  );
  assert.deepEqual(await (await feeds(checks, "/check", other)).json(), []);
  assert.equal((await feeds([...checks, checks[0]], "/check")).status, 400);
  assert.equal(
    (await feeds([{ ...checks[0], tenantId: other }], "/check")).status,
    400,
  );
  assert.equal((await feeds(Array(101).fill(checks[0]), "/check")).status, 400);
  assert.ok(one.deliveries[0].conflictAt);
  assert.equal((await feeds(null, "?feed=daily")).status, 400);
  assert.deepEqual(await (await feeds(null, "", other)).json(), {
    feeds: [],
    deliveries: [],
    next: null,
  });
  assert.equal(await store.get(other, receipt.sha256), null);
  assert.equal((await manage("/" + receipt.sha256 + "/preview")).status, 200);
});

test("feed keys cannot be used as folder, browser or agency credentials and require the active issuer and pairing", async (t) => {
  const {
    feeds,
    deliver,
    send,
    manage,
    member,
    state,
    store,
    tenantId,
    config,
  } = await fixture(t);
  assert.equal((await feeds({ feed: "bad/feed" })).status, 400);
  assert.equal((await feeds({ feed: "staff", tenantId })).status, 400);
  const grant = await (await feeds({ feed: "staff" })).json();
  const attempt = (headers = {}) => deliver(grant, "day-1", undefined, headers);
  assert.equal(
    (await attempt({ "x-openams-pairing": randomUUID() })).status,
    401,
  );
  assert.equal((await attempt({ origin: "https://example.test" })).status, 401);
  assert.equal(
    (await attempt({ "x-file-sha256": "0".repeat(64) })).status,
    422,
  );
  assert.equal((await attempt({ "x-transaction-count": "-1" })).status, 400);
  assert.equal((await attempt({ "x-delivery-id": "../bad" })).status, 400);
  assert.equal((await attempt({ "x-file-name": "bad.exe" })).status, 400);
  assert.equal((await send({ "x-delivery-id": "folder" })).status, 401);
  assert.equal(
    (await send({ authorization: "Bearer " + grant.key })).status,
    401,
  );
  assert.equal(
    (
      await fetch(config.server + "/api/ams/carrier-files/direct", {
        headers: { authorization: "Bearer " + grant.key },
      })
    ).status,
    401,
  );
  state.blocked = true;
  assert.equal((await attempt()).status, 402);
  state.blocked = false;
  state.demo = true;
  assert.equal((await attempt()).status, 401);
  assert.equal((await feeds()).status, 403);
  state.demo = false;
  state.enabled = false;
  assert.equal((await attempt()).status, 401);
  state.enabled = true;
  member.active = false;
  assert.equal((await attempt()).status, 403);
  member.active = true;
  for (const role of ["viewer", "member", "accountant"]) {
    member.role = role;
    assert.equal((await attempt()).status, 403);
    assert.equal((await feeds()).status, 403);
    assert.equal((await feeds({ feed: "extra" })).status, 403);
  }
  member.role = "admin";
  assert.deepEqual((await (await manage()).json()).files, []);
  assert.deepEqual(await store.direct.list(tenantId, "~"), []);
  assert.equal((await attempt()).status, 201);
  const revoke = () =>
    feeds({ feed: grant.feed, pairing: grant.pairing }, "/revoke");
  assert.equal((await revoke()).status, 200);
  assert.equal((await attempt()).status, 401);
  const next = await (await feeds({ feed: "staff" })).json();
  assert.equal((await revoke()).status, 409);
  assert.equal((await deliver(next, "day-1")).status, 200);
  assert.equal(
    (await deliver(next, "day-1", Buffer.from("replacement"))).status,
    409,
  );
  const prior = (await store.direct.feeds(tenantId))[0];
  await store.direct.revoke(tenantId, prior.feed, prior.pairing);
  await store.direct.issue(tenantId, {
    ...prior,
    expiresAt: new Date(0).toISOString(),
  });
  assert.equal((await deliver(next, "day-2")).status, 401);
  assert.equal((await send()).status, 200);
});

test("a key whose issuing manager lost access shows as paused to the next manager, who replaces it and receives the missed file once", async (t) => {
  const f = await fixture(t);
  const { feeds, deliver, manage, member, team, store, tenantId, config } = f;
  const successor = { id: "successor", name: "Next Manager", role: "manager", active: true };
  team.push(successor);
  const as = "successor";
  const page = async () => (await feeds(undefined, "", tenantId, as)).json();
  const inbox = async () => (await manage("", "GET", tenantId, undefined, as)).json();
  const session = async () =>
    (
      await fetch(config.server + "/api/ams/session", {
        headers: { "x-test-user": tenantId, "x-test-actor": as },
      })
    ).json();
  const grant = await (await feeds({ feed: "daily" })).json();
  assert.equal((await deliver(grant, "file-1")).status, 201);
  let [feed] = (await page()).feeds;
  assert.equal(feed.paused, null);
  assert.equal(feed.lastDelivery.deliveryId, "file-1");
  assert.equal((await inbox()).directPaused, 0);
  assert.equal((await inbox()).connector.paused, null);
  assert.equal((await session()).carrierKeysPaused, 0);

  // Deactivation and a role change both stop the key. Nothing is stored and nobody is told.
  const missed = Buffer.from("fictional missed delivery");
  for (const change of [{ active: false }, { role: "member" }]) {
    Object.assign(member, change);
    assert.equal((await deliver(grant, "file-2", missed)).status, 403);
    const listed = await page();
    assert.equal(listed.feeds[0].paused, "issuer");
    assert.equal(listed.feeds[0].lastDelivery.deliveryId, "file-1");
    assert.equal(listed.deliveries.length, 1);
    const files = await inbox();
    assert.equal(files.directPaused, 1);
    assert.equal(files.connector.paused, "issuer");
    // The folder key and the direct key are both flagged on the manager's next visit.
    assert.equal((await session()).carrierKeysPaused, 2);
    Object.assign(member, { active: true, role: "manager" });
    assert.equal((await page()).feeds[0].paused, null);
  }
  member.active = false;

  const replace = (pairing) =>
    feeds({ feed: grant.feed, pairing }, "/replace", tenantId, as);
  const replaced = await replace(grant.pairing);
  assert.equal(replaced.status, 201);
  const next = await replaced.json();
  assert.equal(next.feed, grant.feed);
  assert.notEqual(next.key, grant.key);
  assert.equal((await replace(grant.pairing)).status, 409);
  assert.equal((await deliver(grant, "file-2", missed)).status, 401);
  assert.equal((await deliver(next, "file-2", missed)).status, 201);
  const again = await deliver(next, "file-2", missed);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).replayed, true);
  // An earlier delivery keeps its receipt under the same feed.
  assert.equal((await deliver(next, "file-1")).status, 200);
  const listed = await page();
  [feed] = listed.feeds;
  assert.equal(feed.paused, null);
  assert.equal(feed.issuedBy, as);
  assert.equal(feed.lastDelivery.deliveryId, "file-2");
  assert.equal(listed.deliveries.length, 2);
  const files = await inbox();
  assert.equal(files.directPaused, 0);
  const stored = files.files.filter((row) => row.sha256 === fileHash(missed));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].reviewedAt, null);
  assert.equal((await session()).carrierKeysPaused, 1);

  await store.direct.replace(tenantId, next.pairing, {
    ...(await store.direct.feeds(tenantId))[0],
    expiresAt: new Date(0).toISOString(),
  });
  assert.equal((await page()).feeds[0].paused, "expired");
  assert.equal((await inbox()).directPaused, 1);
});

test("unconfirmed storage can resume, revocation during transfer cannot confirm a receipt", async (t) => {
  const { feeds, deliver, files, manage, tenantId, store, member } =
    await fixture(t);
  const grant = await (await feeds({ feed: "recover" })).json();
  const put = files.put.bind(files);
  files.put = async () => {
    throw new Error("Fixture outage");
  };
  assert.equal((await deliver(grant, "001")).status, 503);
  assert.equal(
    (await store.direct.find(tenantId, "recover", "001")).receivedAt,
    null,
  );
  assert.equal(
    (await deliver(grant, "001", Buffer.from("different"))).status,
    409,
  );
  assert.deepEqual((await (await manage()).json()).files, []);
  files.put = put;
  assert.equal((await deliver(grant, "001")).status, 201);
  assert.equal((await deliver(grant, "001")).status, 200);
  files.put = async (...args) => {
    await put(...args);
    member.active = false;
  };
  assert.equal(
    (await deliver(grant, "disabled", Buffer.from("stopped"))).status,
    403,
  );
  assert.equal(
    (await store.direct.find(tenantId, "recover", "disabled")).receivedAt,
    null,
  );
  member.active = true;
  files.put = async (...args) => {
    await put(...args);
    await store.direct.revoke(tenantId, "recover", grant.pairing);
  };
  assert.equal(
    (await deliver(grant, "002", Buffer.from("second original"))).status,
    401,
  );
  assert.equal(
    (await store.direct.find(tenantId, "recover", "002")).receivedAt,
    null,
  );
  assert.equal((await (await manage()).json()).files.length, 1);
});

test("simultaneous direct delivery retries produce one receipt and one inbox original", async (t) => {
  const { feeds, deliver, manage } = await fixture(t);
  const grant = await (await feeds({ feed: "race" })).json();
  const results = await Promise.all([
    deliver(grant, "001"),
    deliver(grant, "001"),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
  assert.equal((await (await feeds()).json()).deliveries.length, 1);
  assert.equal((await (await manage()).json()).files.length, 1);
});

test("direct CLI pins its configuration and verifies real receipts for a test and a single completed file", async (t) => {
  const { config, root, feeds, manage } = await fixture(t);
  const feed = await (await feeds({ feed: "single-file" })).json();
  const path = join(root, "config.json");
  const cmd = fileURLToPath(
    new URL("../../../scripts/carrier-connector.mjs", import.meta.url),
  );
  await writeFile(path, JSON.stringify({ server: config.server, ...feed }), {
    mode: 0o600,
  });
  const run = (args, pairing = feed.pairing) =>
    promisify(execFile)(
      process.execPath,
      [
        cmd,
        "--direct",
        "--config",
        path,
        "--server",
        config.server,
        "--pairing",
        pairing,
        ...args,
      ],
      { cwd: root },
    );
  await assert.rejects(run(["--test"], randomUUID()));
  await assert.rejects(run(["--test", "--file", "fixture.dat"]));
  await assert.rejects(run(["--file", "fixture.dat", "--delivery", "item-1"]));
  assert.equal((await (await feeds()).json()).deliveries.length, 0);
  const first = JSON.parse((await run(["--test"])).stdout);
  const again = JSON.parse((await run(["--test"])).stdout);
  assert.deepEqual(again, { ...first, replayed: true });
  assert.equal(first.replayed, false);
  const check = (await (await feeds()).json()).deliveries[0];
  assert.equal(check.expectedCount, 1);
  assert.equal(check.observedCount, 1);
  const file = join(root, "fixture.dat"),
    body = Buffer.from("Fictional closed original");
  await writeFile(file, body);
  const args = ["--file", file, "--delivery", "item-1", "--checksum"];
  await assert.rejects(run([...args, "0".repeat(64)]));
  assert.equal((await (await feeds()).json()).deliveries.length, 1);
  const result = JSON.parse((await run([...args, fileHash(body)])).stdout);
  assert.equal(result.sha256, fileHash(body));
  assert.equal(result.bytes, body.length);
  assert.deepEqual(
    Buffer.from(
      await (await manage("/" + result.sha256 + "/content")).arrayBuffer(),
    ),
    body,
  );
  assert.equal((await (await feeds()).json()).deliveries.length, 2);
});

test("folder and direct deliveries are read on arrival for the agency that turned it on, and a replay adds nothing", async (t) => {
  const { feeds, deliver, files, send, store, tenantId, other } =
    await fixture(t);
  const example = (name) =>
    readFile(new URL("../../../docs/examples/" + name, import.meta.url));
  // Fictional sample with invented positions.
  const sample = await example("Sample-download.al3");
  const layout = JSON.parse(await example("Sample-download.layout.json"));
  const saved = {
    layout,
    savedAt: new Date().toISOString(),
    savedBy: "manager",
    onArrival: true,
  };
  await store.saveLayout(tenantId, saved);
  const folder = () =>
    send(
      { "x-file-sha256": fileHash(sample), "x-file-name": "daily.al3" },
      sample,
    );
  assert.equal((await folder()).status, 200);
  const first = await store.get(tenantId, fileHash(sample));
  assert.equal(first.source, "connector");
  assert.deepEqual(
    [
      first.reading.changes,
      first.reading.unread,
      first.reading.files.length,
      first.unread,
    ],
    [3, 1, 1, 1],
  );
  const written = await store.get(tenantId, first.reading.files[0]);
  assert.equal(written.pending, "done");
  assert.deepEqual(
    [written.source, written.origin, written.receivedBy],
    ["reader", first.sha256, first.receivedBy],
  );
  assert.equal(
    fileHash(await files.get(`ams-documents/${tenantId}/carrier-files/${written.sha256}`)),
    written.sha256,
  );
  assert.equal((await folder()).status, 200);
  assert.equal((await store.list(tenantId, "~")).length, 2);

  // A direct sender's file is read after its receipt is confirmed.
  const grant = await (await feeds({ feed: "daily" })).json();
  const second = Buffer.from(
    sample.toString("ascii").replace("REN-3310-27", "REN-3310-28"),
    "ascii",
  );
  const delivered = await deliver(grant, "batch-1", second, {
    "x-file-name": "direct.al3",
  });
  assert.equal(delivered.status, 201);
  const direct = await store.get(tenantId, fileHash(second));
  assert.equal(direct.source, "direct");
  assert.equal(direct.reading.changes, 3);
  assert.equal((await store.list(tenantId, "~")).length, 4);
  const replay = await deliver(grant, "batch-1", second, {
    "x-file-name": "direct.al3",
  });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replayed, true);
  assert.equal((await store.list(tenantId, "~")).length, 4);
  assert.deepEqual(await store.get(tenantId, fileHash(second)), direct);

  // Another agency's setting and files are untouched.
  assert.equal(await store.layout(other), null);
  assert.deepEqual(await store.list(other, "~"), []);
});
