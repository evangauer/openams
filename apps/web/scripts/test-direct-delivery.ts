import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRequire, registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const empty = pathToFileURL(
  join(
    dirname(createRequire(import.meta.url).resolve("server-only")),
    "empty.js",
  ),
).href;
registerHooks({
  resolve(name, context, next) {
    return name === "server-only"
      ? { url: empty, shortCircuit: true }
      : next(name, context);
  },
});
const seen: { url: string; headers: Record<string, unknown>; body: Buffer }[] =
  [];
const api = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const part of req) chunks.push(part);
  seen.push({
    url: req.url!,
    headers: req.headers,
    body: Buffer.concat(chunks),
  });
  res.writeHead(201, { "content-type": "application/json" });
  res.end('{"received":true}');
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
try {
  const { port } = api.address() as { port: number };
  Object.assign(process.env, {
    AMS_AUTH_MODE: "firebase",
    AMS_API_URL: "http://127.0.0.1:" + port,
  });
  const { POST } = await import("../src/app/api/carrier-files/route");
  const body = Buffer.from([0, 255, 13, 10]);
  const headers = {
    authorization: "Bearer oacd_" + "1".repeat(64),
    "content-type": "application/octet-stream",
    "content-length": String(body.length),
    "x-file-name": "test.001",
    "x-file-sha256": "2".repeat(64),
    "x-delivery-id": "batch-1",
    "x-transaction-count": "3",
    "x-openams-pairing": "fictional-pairing",
    cookie: "fake-cookie",
    "x-openams-workspace": "other",
    "x-feed": "fixture",
  };
  const send = (extra: Record<string, string>) =>
    POST(
      new Request("https://agency.example/api/carrier-files?tenant=other", {
        method: "POST",
        body,
        headers: { ...headers, ...extra },
      }),
    );
  assert.equal((await send({ origin: "https://agency.example" })).status, 401);
  assert.equal((await send({ authorization: "Bearer invalid" })).status, 401);
  assert.equal((await send({ "content-length": "0" })).status, 413);
  assert.equal((await send({ "content-encoding": "gzip" })).status, 415);
  assert.equal(seen.length, 0);
  const result = await send({});
  assert.equal(result.status, 201);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await result.json(), { received: true });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "/carrier-files");
  assert.deepEqual(seen[0].body, body);
  for (const [field, value] of Object.entries(headers)) {
    assert.equal(
      seen[0].headers[field],
      ["cookie", "x-openams-workspace", "x-feed"].includes(field)
        ? undefined
        : value,
    );
  }
  console.log(
    "Direct delivery forwards only the sender credential, delivery metadata and original bytes.",
  );
} finally {
  api.close();
}

const { deliveryList, deliveryHeaders, compareDeliveries, pauseLabel } =
  await import("../src/features/agency/delivery-check");
const day = (value: string) => value.slice(0, 10);
assert.equal(
  pauseLabel("issuer", "Former Manager", "2027-03-01T00:00:00.000Z", day),
  "Paused · Former Manager issued this key and is no longer an active manager",
);
assert.equal(
  pauseLabel("expired", "Test Manager", "2026-12-01T00:00:00.000Z", day),
  "Paused · this key expired 2026-12-01",
);
assert.equal(pauseLabel(null, "Test Manager", "2027-03-01T00:00:00.000Z", day), "");
const { csvText } = await import("../src/features/agency/csv-export");
const line = [
  "example-feed",
  "txn-01",
  "daily.al3",
  "a".repeat(64),
  "851",
  "3",
];
const expected = deliveryList(
  csvText([deliveryHeaders, line, ["other-feed", ...line.slice(1)]]),
);
const receipt = {
  ...expected[0],
  pairing: "pairing",
  observedCount: 3,
  firstSeenAt: "2026-12-20T00:00:00.000Z",
  receivedAt: "2026-12-20T00:00:01.000Z",
  receivedBy: "test-manager",
  originalName: "daily.al3",
  reusedOriginal: false,
  conflictAt: null,
};
assert.deepEqual(
  compareDeliveries(expected, [receipt]).map((r) => r.issues),
  [[], ["Missing"]],
);
assert.deepEqual(
  compareDeliveries(expected, [
    {
      ...receipt,
      receivedAt: null,
      observedCount: 2,
      sha256: "b".repeat(64),
      bytes: 1,
      conflictAt: receipt.receivedAt,
    },
  ])[0].issues,
  [
    "Unconfirmed",
    "Conflicting resend",
    "Checksum differs",
    "Size differs",
    "Count differs",
    "Sender count not confirmed",
  ],
);
assert.deepEqual(
  compareDeliveries(
    [{ ...expected[0], expectedCount: null }],
    [{ ...receipt, expectedCount: null, observedCount: null }],
  )[0].issues,
  ["Expected count missing", "Unable to count"],
);
assert.throws(
  () => deliveryList(csvText([deliveryHeaders, line, line])),
  /Repeated/,
);
assert.throws(
  () => deliveryList(csvText([deliveryHeaders, ...Array(101).fill(line)])),
  /100 rows/,
);
assert.throws(
  () =>
    deliveryList(
      csvText([
        deliveryHeaders,
        [...line.slice(0, 3), "bad", ...line.slice(4)],
      ]),
    ),
  /SHA-256/,
);
console.log(
  "Expected delivery check finds missing or conflicting receipts, unreadable counts and mismatched metadata.",
);
