// A Cloud Storage connection that stalls must not hold up, lose or double a file.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getStorage } from "firebase-admin/storage";
import { CloudStorageAmsFiles } from "../dist/firebase/storage-files.js";

const KEY = "ams-documents/agency_a/cmd_1/hash1";
const PATIENCE = 200;

/**
 * Enough of Cloud Storage's HTTP API for one object, honoring the create-only
 * precondition. `stall(request)` picks requests the server leaves without an answer
 * until `release()`.
 */
async function storageServer(stall) {
  const seen = [];
  let object = null;
  let release;
  const released = new Promise((resolve) => (release = resolve));
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://storage");
    const kind = request.method === "POST" ? "upload" : "read";
    const entry = { kind, socket: request.socket, status: null };
    entry.answered = new Promise((resolve) => (entry.settle = resolve));
    seen.push(entry);
    const answer = (status, body, headers = {}) => {
      entry.status = status;
      response.writeHead(status, headers).end(body, entry.settle);
    };
    const refuse = (status) =>
      answer(status, JSON.stringify({ error: { code: status, message: "no" } }), {
        "content-type": "application/json",
      });
    if (stall(kind, seen.filter((row) => row.kind === kind).length)) await released;
    if (kind === "read") return object ? answer(200, object) : refuse(404);
    const parts = [];
    for await (const part of request) parts.push(part);
    if (object && url.searchParams.get("ifGenerationMatch") === "0") return refuse(412);
    // multipart/related: a JSON part, then the file's bytes.
    const body = Buffer.concat(parts);
    const boundary = /boundary=(\S+)/.exec(request.headers["content-type"])[1];
    const from = body.indexOf("\r\n\r\n", body.indexOf(`--${boundary}`, 1)) + 4;
    object = body.subarray(from, body.lastIndexOf(`\r\n--${boundary}--`));
    const md5Hash = createHash("md5").update(object).digest("base64");
    answer(200, JSON.stringify({ name: KEY, size: String(object.length), md5Hash }), {
      "content-type": "application/json",
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  process.env.STORAGE_EMULATOR_HOST = `http://127.0.0.1:${server.address().port}`;
  const app = initializeApp({ projectId: "demo-openams" }, `storage-${Math.random()}`);
  return {
    seen,
    release,
    stored: () => object,
    bucket: getStorage(app).bucket("files"),
    /** Answers what is still waiting first: the client library would go on retrying. */
    async close() {
      release();
      await Promise.all(seen.map((row) => row.answered));
      server.close();
      await deleteApp(app);
    },
  };
}
const count = (storage, kind) => storage.seen.filter((row) => row.kind === kind).length;
function memoryQuota() {
  let bytes = 0;
  return {
    bytes: () => bytes,
    reserve: async (_tenant, size) => void (bytes += size),
    release: async (_tenant, size) => void (bytes -= size),
  };
}

test("a file whose upload stalls is stored through another connection", async (t) => {
  const storage = await storageServer((kind, nth) => kind === "upload" && nth === 1);
  t.after(() => storage.close());
  t.mock.method(console, "warn", () => {});
  const quota = memoryQuota();
  const files = new CloudStorageAmsFiles(storage.bucket, { patienceMs: PATIENCE, quota });
  const bytes = Buffer.alloc(3 * 1024 * 1024, 7);
  await files.put(KEY, bytes, "image/jpeg");
  assert.deepEqual(storage.stored(), bytes);
  const uploads = storage.seen.filter((row) => row.kind === "upload");
  assert.deepEqual(uploads.map((row) => row.status), [null, 200]);
  assert.notEqual(uploads[0].socket, uploads[1].socket, "the second one has its own connection");
  assert.equal(quota.bytes(), bytes.length, "the file is counted once");
  assert.equal(console.warn.mock.callCount(), 1);
  assert.doesNotMatch(console.warn.mock.calls[0].arguments.join(" "), /agency_a|hash1/);

  // The stalled upload gets through at last: refused, as the file is already there.
  storage.release();
  await uploads[0].answered;
  assert.equal(uploads[0].status, 412);
  assert.deepEqual(storage.stored(), bytes);
  assert.equal(quota.bytes(), bytes.length);
});

test("a stalled read is asked again, before a file is stored and when it is opened", async (t) => {
  const storage = await storageServer((kind, nth) => kind === "read" && nth !== 2 && nth !== 4);
  t.after(() => storage.close());
  t.mock.method(console, "warn", () => {});
  const files = new CloudStorageAmsFiles(storage.bucket, { patienceMs: PATIENCE, maxReadBytes: 1024 });
  await files.put(KEY, Buffer.from("fictional"), "text/plain");
  assert.equal(count(storage, "read"), 2);
  assert.equal(count(storage, "upload"), 1);
  assert.equal((await files.get(KEY)).toString(), "fictional");
  assert.equal(count(storage, "read"), 4);
});

test("an answered request is sent once, and no more than three go out for one file", async (t) => {
  const quick = await storageServer(() => false);
  t.after(() => quick.close());
  t.mock.method(console, "warn", () => {});
  const files = new CloudStorageAmsFiles(quick.bucket, { patienceMs: PATIENCE });
  await files.put(KEY, Buffer.from("fictional"), "text/plain");
  await files.put(KEY, Buffer.from("fictional"), "text/plain");
  assert.equal(count(quick, "upload"), 1);
  await assert.rejects(files.put(KEY, Buffer.from("other"), "text/plain"), { code: "file_conflict" });
  assert.equal(console.warn.mock.callCount(), 0);

  const dead = await storageServer((kind) => kind === "upload");
  t.after(() => dead.close());
  const waiting = new CloudStorageAmsFiles(dead.bucket, { patienceMs: 20 }).put(
    KEY,
    Buffer.from("fictional"),
    "text/plain",
  );
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(count(dead, "upload"), 3);
  dead.release();
  await waiting;
  assert.equal(dead.stored().toString(), "fictional");
});

/** A bucket whose first save creates the file but whose answer never comes. */
function lostAnswerBucket() {
  const objects = new Map();
  let saves = 0;
  const failure = (code) => Object.assign(new Error("storage"), { code });
  return {
    objects,
    file: (key) => ({
      async download() {
        if (!objects.has(key)) throw failure(404);
        return [objects.get(key)];
      },
      async save(bytes) {
        if (objects.has(key)) throw failure(412);
        objects.set(key, Buffer.from(bytes));
        if (++saves === 1) await new Promise(() => {});
      },
    }),
  };
}

test("a file that got through without an answer is found, and stays counted", async (t) => {
  t.mock.method(console, "warn", () => {});
  const quota = memoryQuota();
  const bucket = lostAnswerBucket();
  const files = new CloudStorageAmsFiles(bucket, { patienceMs: 20, quota });
  await files.put(KEY, Buffer.from("123456"), "text/plain");
  assert.equal(bucket.objects.get(KEY).toString(), "123456");
  assert.equal(quota.bytes(), 6);
});
