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
  rm,
  writeFile,
} from "node:fs/promises";
import { connector } from "../../../scripts/carrier-connector.mjs";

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
  const open = () => connector({ folder, state, config });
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
