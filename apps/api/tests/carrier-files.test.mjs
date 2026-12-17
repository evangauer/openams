import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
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
  const state = { blocked: false, enabled: true, demo: false };
  const app = express();
  app.use(express.json());
  app.use(
    "/api",
    createAmsRouter({
      authenticate(req, res, next) {
        if (!req.get("x-test-user")) return res.sendStatus(401);
        res.locals.amsActor = {
          tenantId: req.get("x-test-user"),
          userId: member.id,
          name: member.name,
          role: member.role,
        };
        next();
      },
      actor: (req) => req.res.locals.amsActor,
      members: async () => [member],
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
  const manage = (path = "", method = "GET", user = tenantId, body) =>
    fetch(server + "/api/ams/carrier-files" + path, {
      method,
      body,
      headers: {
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
  return {
    manage,
    send,
    store,
    member,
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
    const { root, send, tenantId, hash, data } = await fixture(t);
    assert.equal((await send()).status, 200);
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
