import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  connector,
  stageCompleted,
} from "../../../scripts/carrier-connector.mjs";

const key = () => "oacf_" + randomBytes(32).toString("hex");
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "fictional-exports-"));
  const folder = join(root, "inbox"),
    state = join(root, "state");
  await mkdir(folder);
  const requests = [];
  const responses = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    requests.push({
      name: decodeURIComponent(req.headers["x-file-name"]),
      bytes,
      hashOk: req.headers["x-file-sha256"] === sha256,
      url: req.url,
      auth: req.headers.authorization === "Bearer " + config.key,
    });
    const reply = responses.shift() ?? 200;
    const status = typeof reply === "number" ? reply : 200;
    res.writeHead(status, { location: "/forbidden" });
    res.end(
      JSON.stringify({
        sha256: reply === "wrong digest" ? "wrong" : sha256,
        bytes: reply === "wrong length" ? 0 : bytes.length,
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const config = {
    server: "http://127.0.0.1:" + server.address().port,
    key: key(),
  };
  const open = (requireReady = false) =>
    connector({ folder, state, config, requireReady });
  t.after(async () => {
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  return { open, requests, responses, config, folder, state, root };
}

test("completed exports are delivered once per destination, never moved or overwritten", async (t) => {
  const { folder, root, open, requests, config } = await fixture(t);
  const a = join(folder, "Fictional export.001");
  const bytes = Buffer.from([0, 1, 13, 10, 255]);
  await writeFile(a, bytes);
  await writeFile(join(folder, "duplicate.AL3"), bytes);
  await writeFile(join(folder, ".writing.xml"), "ignore");
  await writeFile(join(folder, "scratch.dat.part"), "ignore");
  await mkdir(join(folder, "nested.xml"));
  await writeFile(join(folder, "nested.xml", "ignored.dat"), "ignore");
  let client = await open();
  try {
    const r = await client.scan(1);
    assert.equal(r.confirmed, 1);
    assert.equal(r.known, 1);
    assert.deepEqual(requests[0].bytes, bytes);
    assert.ok(requests[0].auth && requests[0].hashOk);
    assert.equal(requests[0].url, "/api/carrier-files");
    assert.deepEqual(await readFile(a), bytes);
  } finally {
    client.close();
  }
  client = await open();
  try {
    assert.equal((await client.scan(1)).confirmed, 0);
    await writeFile(a, "fictional revision");
    assert.equal((await client.scan(1)).confirmed, 1);
    assert.equal(requests.at(-1).name, "Fictional export.001");
    await writeFile(join(root, "outside"), "do not upload");
    await link(join(root, "outside"), join(folder, "linked.dat"));
    assert.equal((await client.scan(1)).errors, 1);
    assert.equal(requests.length, 2);
  } finally {
    client.close();
  }
  config.key = key();
  const other = await open();
  try {
    assert.equal((await other.scan(1)).confirmed, 2);
  } finally {
    other.close();
  }
});

test("a failed transfer survives restart and source removal, redirects and wrong receipts", async (t) => {
  const { folder, open, requests, responses, state } = await fixture(t);
  const path = join(folder, "fictional.xml");
  const content = "<fictional-test-export/>";
  await writeFile(path, content);
  responses.push(503, 307, 202, "wrong digest", "wrong length", 200);
  let client = await open();
  try {
    assert.equal((await client.scan(1)).pending, 1);
  } finally {
    client.close();
  }
  await rm(path);
  for (const name of await readdir(state)) {
    const bytes = await readFile(join(state, name));
    assert.ok(!bytes.includes(content) && !bytes.includes("fictional.xml"));
  }
  client = await open();
  try {
    assert.equal((await client.scan(1)).status, 307);
    assert.equal((await client.scan(1)).pending, 1);
    assert.equal((await client.scan(1)).status, 502);
    assert.equal((await client.scan(1)).status, 502);
    assert.equal((await client.scan(1)).confirmed, 1);
    assert.equal((await client.scan(1)).pending, 0);
    assert.equal(requests.length, 6);
    assert.ok(
      requests.every(
        (r) => r.url === "/api/carrier-files" && r.bytes.toString() === content,
      ),
    );
  } finally {
    client.close();
  }
});

test("invalid destinations and credentials fail closed", async (t) => {
  const { config, open } = await fixture(t);
  for (const server of [
    "http://example.test",
    "https://a.example/path",
    "https://user@example.test",
    "file:///tmp/x",
  ]) {
    config.server = server;
    await assert.rejects(open(), /configuration/);
  }
  config.server = "https://example.test";
  config.key = "bad";
  await assert.rejects(open(), /configuration/);
});

test("unsettled and empty files wait for a later scan", async (t) => {
  const { folder, open, requests } = await fixture(t);
  const path = join(folder, "fictional.dat");
  await writeFile(path, "");
  const client = await open();
  try {
    assert.equal((await client.scan(1)).deferred, 1);
    const scan = client.scan(300);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await writeFile(path, "finished");
    assert.equal((await scan).deferred, 1);
    assert.equal(requests.length, 0);
    assert.equal((await client.scan(1)).confirmed, 1);
  } finally {
    client.close();
  }
});

test("unattended pickup requires a matching digest from the completed export", async (t) => {
  const { folder, root, open, requests, responses } = await fixture(t);
  const source = join(folder, "Delivery.002");
  const marker = source + ".ready";
  const full = Buffer.from("fictional delivery");
  const hash = createHash("sha256").update(full).digest("hex");
  const client = await open(true);
  try {
    await writeFile(source, "fictional");
    assert.equal((await client.scan(1)).deferred, 1);
    await writeFile(marker, hash);
    assert.equal((await client.scan(1)).deferred, 1);
    await writeFile(source, full);
    await writeFile(marker, hash + "extra");
    assert.equal((await client.scan(1)).deferred, 1);
    await writeFile(marker, hash + "\r\n");
    await link(marker, join(root, "second-link"));
    assert.equal((await client.scan(1)).deferred, 1);
    assert.equal(requests.length, 0);
    await rm(join(root, "second-link"));
    responses.push(503);
    assert.equal((await client.scan(1)).pending, 1);
  } finally {
    client.close();
  }
  await writeFile(source, "new incomplete data");
  const retry = await open(true);
  try {
    const result = await retry.scan(1);
    assert.equal(result.confirmed, 1);
    assert.equal(result.deferred, 1);
    assert.equal(requests.length, 2);
    assert.ok(requests.every((r) => r.bytes.equals(full)));
  } finally {
    retry.close();
  }
});

test("manual pending data cannot leak into unattended pickup", async (t) => {
  const { folder, open, responses, requests } = await fixture(t);
  await writeFile(join(folder, "file.001"), "fictional bytes");
  const manual = await open();
  responses.push(503);
  try {
    assert.equal((await manual.scan(1)).pending, 1);
  } finally {
    manual.close();
  }
  const automatic = await open(true);
  try {
    const result = await automatic.scan(1);
    assert.equal(result.deferred, 1);
    assert.equal(result.pending, 0);
    assert.equal(requests.length, 1);
  } finally {
    automatic.close();
  }
});

test("explicit staging preserves the original, refuses collisions and supports numbered files", async (t) => {
  const { root, folder, open, requests } = await fixture(t);
  const name = "Fictional.003",
    source = join(root, name);
  const target = join(folder, name);
  await writeFile(source, "finished");
  await writeFile(target + ".ready", "stale");
  await assert.rejects(stageCompleted(source, folder));
  await assert.rejects(readFile(target), { code: "ENOENT" });
  await rm(target + ".ready");
  await stageCompleted(source, folder);
  assert.equal(await readFile(source, "utf8"), "finished");
  assert.equal(await readFile(target, "utf8"), "finished");
  const reader = await open(true);
  try {
    assert.equal((await reader.scan(1)).confirmed, 1);
    assert.equal(requests[0].bytes.toString(), "finished");
    await rm(target + ".ready");
    await writeFile(source, "different delivery");
    await assert.rejects(stageCompleted(source, folder), { code: "EEXIST" });
    assert.equal(await readFile(target, "utf8"), "finished");
  } finally {
    reader.close();
  }
});

test("a missing or replaced pickup folder cannot strand the queue or feed it new files", async (t) => {
  const { root, folder, open, requests, responses } = await fixture(t);
  const source = join(root, "delivery.001");
  const offline = join(root, "disconnected");
  await writeFile(source, "closed original");
  await stageCompleted(source, folder);
  const client = await open(true);
  t.after(() => client.close());
  responses.push(503);
  assert.equal((await client.scan(1)).pending, 1);
  await rename(folder, offline);
  await assert.rejects(open(true), { code: "ENOENT" });
  const retry = await client.scan(1);
  assert.equal(retry.sourceUnavailable, true);
  assert.equal(retry.errors, 1);
  assert.equal(retry.confirmed, 1);
  assert.equal(retry.pending, 0);
  assert.deepEqual(requests[1].bytes, requests[0].bytes);

  await mkdir(folder);
  await writeFile(source, "wrong directory");
  await stageCompleted(source, folder);
  assert.equal((await client.scan(1)).sourceUnavailable, true);
  assert.equal(requests.length, 2);

  await rename(folder, join(root, "other"));
  await rename(offline, folder);
  const next = join(root, "next.002");
  await writeFile(next, "next delivery");
  await stageCompleted(next, folder);
  const resumed = await client.scan(1);
  assert.equal(resumed.errors, 0);
  assert.equal(resumed.known, 1);
  assert.equal(resumed.confirmed, 1);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].bytes.toString(), "next delivery");
});

test("oversized change files stay out of staging and the transfer queue", async (t) => {
  const { folder, root, requests, open } = await fixture(t);
  const file = join(root, "large.changes.csv");
  const bytes = Buffer.alloc(200_001, 65);
  await writeFile(file, bytes);
  await assert.rejects(stageCompleted(file, folder), /completed regular file/);
  await writeFile(join(folder, "large.CHANGES.CSV"), bytes);
  const client = await open();
  try {
    const scan = await client.scan(1);
    assert.equal(scan.errors, 1);
    assert.equal(requests.length, 0);
  } finally {
    client.close();
  }
});

test("only the named change format enters the pickup queue alongside existing formats", async (t) => {
  const { folder, open, requests } = await fixture(t);
  await writeFile(join(folder, "weekly.changes.csv"), "fictional changes");
  await writeFile(join(folder, "ordinary.csv"), "unrelated");
  await writeFile(join(folder, "writing.changes.csv.part"), "incomplete");
  const client = await open();
  try {
    assert.equal((await client.scan(1)).confirmed, 1);
    assert.deepEqual(
      requests.map((item) => item.name),
      ["weekly.changes.csv"],
    );
    assert.equal((await client.scan(1)).known, 1);
  } finally {
    client.close();
  }
});
