import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import {
  createPortalScanner,
  portalScannerFromEnv,
} from "../dist/portal-scanner.js";

async function fixture(
  t,
  { version, answer = "stream: OK", silent = false } = {},
) {
  const sockets = new Set(),
    received = [];
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let input = Buffer.alloc(0),
      started = false,
      size = 0,
      pieces = [];
    socket.on("data", (chunk) => {
      input = Buffer.concat([input, chunk]);
      if (!started) {
        const end = input.indexOf(0);
        if (end < 0) return;
        const command = input.subarray(0, end).toString();
        input = input.subarray(end + 1);
        if (silent) return;
        if (command === "zVERSION") {
          socket.end(
            (version ??
              `ClamAV 1.5.5/28196/${new Date()
                .toUTCString()
                .replace(/^\w+, /, "")
                .replace(/ GMT$/, "")}`) + "\0",
          );
          return;
        }
        assert.equal(command, "zINSTREAM");
        started = true;
      }
      while (input.length >= 4) {
        const length = input.readUInt32BE();
        if (input.length < length + 4) return;
        input = input.subarray(4);
        if (!length) {
          received.push(Buffer.concat(pieces));
          socket.end(answer + "\0");
          return;
        }
        pieces.push(input.subarray(0, length));
        size += length;
        assert.ok(size <= 20 * 1024 * 1024);
        input = input.subarray(length);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  return {
    scanner: createPortalScanner({
      host: "127.0.0.1",
      port: server.address().port,
      timeoutMs: 150,
    }),
    received,
  };
}

test("scanner is opt-in and cannot point at a remote service", () => {
  assert.equal(portalScannerFromEnv({}), undefined);
  assert.throws(
    () =>
      portalScannerFromEnv({
        AMS_PORTAL_UPLOADS_ENABLED: "1",
        AMS_PORTAL_CLAMD_HOST: "scanner.example",
      }),
    /loopback/,
  );
  assert.throws(
    () =>
      portalScannerFromEnv({
        AMS_PORTAL_UPLOADS_ENABLED: "1",
        AMS_PORTAL_CLAMD_PORT: "NaN",
      }),
    /loopback/,
  );
});
test("ClamD framing preserves bytes across multiple chunks", async (t) => {
  const { scanner, received } = await fixture(t);
  const bytes = Buffer.alloc(180000, 42);
  assert.equal((await scanner.scan(bytes)).status, "clean");
  assert.deepEqual(received, [bytes]);
  await assert.rejects(scanner.scan(Buffer.alloc(0)), /size/);
  await assert.rejects(
    scanner.scan(Buffer.alloc(20 * 1024 * 1024 + 1)),
    /size/,
  );
});
test("scanner rejects malware and fails closed on stale, oversized, unexpected or missing responses", async (t) => {
  const infected = await fixture(t, { answer: "stream: Example-Test FOUND" });
  assert.equal(
    (await infected.scanner.scan(Buffer.from("test"))).status,
    "infected",
  );
  for (const setup of [
    { version: "ClamAV 1.5.5/1/Mon Jan 1 00:00:00 2024" },
    { answer: "stream: scanner limits exceeded ERROR" },
    { answer: "x".repeat(5000) },
    { silent: true },
  ]) {
    const { scanner, received } = await fixture(t, setup);
    await assert.rejects(scanner.scan(Buffer.from("test")));
    if (setup.version) assert.equal(received.length, 0);
  }
});
test("a refused file carries a reason only when no virus was found in it, and never a virus's name", async (t) => {
  for (const [name, reason] of [
    ["Heuristics.Encrypted.PDF", "encrypted"],
    ["Heuristics.Encrypted.Zip", "encrypted"],
    ["Heuristics.Limits.Exceeded.MaxFileSize", "limits"],
    ["Example-Test", undefined],
  ]) {
    const { scanner } = await fixture(t, { answer: `stream: ${name} FOUND` });
    const { engine, ...scan } = await scanner.scan(Buffer.from("test"));
    assert.match(engine, /^1\.5\.5\//);
    assert.deepEqual(scan, { status: "infected", ...(reason && { reason }) });
  }
  const { createRemotePortalScanner } =
    await import("../dist/portal-scanner.js");
  for (const [status, sent, reason] of [
    ["infected", "encrypted", "encrypted"],
    ["infected", "limits", "limits"],
    ["infected", "Example-Test", undefined],
    ["infected", { encrypted: true }, undefined],
    ["clean", "encrypted", undefined],
  ]) {
    const remote = createRemotePortalScanner({
      url: "https://scanner.example",
      authorize: async () => "Bearer synthetic",
      fetch: async () =>
        Response.json({
          status,
          reason: sent,
          engine: "1.5.5/28196",
          signatureTime: new Date().toISOString(),
        }),
    });
    assert.deepEqual(await remote.scan(Buffer.from("test")), {
      status,
      engine: "1.5.5/28196",
      ...(reason && { reason }),
    });
  }
});
test(
  "real local ClamAV accepts a clean file and rejects the harmless EICAR test file",
  { skip: !process.env.AMS_TEST_CLAMD_PORT },
  async () => {
    const scanner = createPortalScanner({
      host: "127.0.0.1",
      port: Number(process.env.AMS_TEST_CLAMD_PORT),
    });
    assert.equal(
      (await scanner.scan(Buffer.from("Fictional insurance document"))).status,
      "clean",
    );
    const eicar = Buffer.from(
      "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*",
    );
    assert.equal((await scanner.scan(eicar)).status, "infected");
  },
);

test("remote scanner authenticates only to its configured HTTPS origin and bounds its replies", async () => {
  const { createRemotePortalScanner } =
    await import("../dist/portal-scanner.js");
  const good = {
    status: "clean",
    engine: "1.5.5/28196",
    signatureTime: new Date().toISOString(),
  };
  const calls = [];
  const scanner = createRemotePortalScanner({
    url: "https://scanner.example",
    authorize: async (audience) => {
      calls.push(audience);
      return "Bearer synthetic-token";
    },
    fetch: async (url, options) => {
      assert.equal(url.href, "https://scanner.example/scan");
      assert.equal(options.redirect, "error");
      assert.deepEqual([...options.body], [1, 2, 3]);
      assert.equal(options.headers.authorization, "Bearer synthetic-token");
      assert.equal(Object.keys(options.headers).length, 2);
      return Response.json(good);
    },
  });
  assert.deepEqual(await scanner.scan(Buffer.from([1, 2, 3])), {
    status: "clean",
    engine: good.engine,
  });
  assert.deepEqual(calls, ["https://scanner.example"]);
  for (const url of [
    "http://scanner.example",
    "https://x:y@scanner.example",
    "https://scanner.example/other",
    "https://scanner.example?file=x",
  ]) {
    assert.throws(() =>
      createRemotePortalScanner({ url, authorize: async () => "" }),
    );
  }
  for (const response of [
    Response.json({ ...good, status: "unknown" }),
    Response.json({ ...good, signatureTime: "2020-01-01" }),
    new Response("x".repeat(5000)),
    new Response("unavailable", { status: 503 }),
  ]) {
    const broken = createRemotePortalScanner({
      url: "https://scanner.example",
      authorize: async () => "Bearer synthetic",
      fetch: async () => response,
    });
    await assert.rejects(
      broken.scan(Buffer.from("test")),
      /Scanner unavailable/,
    );
  }
  let contacted = false;
  const stuck = createRemotePortalScanner({
    url: "https://scanner.example",
    timeoutMs: 10,
    authorize: () => new Promise(() => {}),
    fetch: async () => {
      contacted = true;
      return Response.json(good);
    },
  });
  await assert.rejects(stuck.scan(Buffer.from("test")), /Scanner unavailable/);
  assert.equal(contacted, false);
  const infected = createRemotePortalScanner({
    url: "https://scanner.example",
    authorize: async () => "Bearer synthetic",
    fetch: async () => Response.json({ ...good, status: "infected" }),
  });
  assert.equal((await infected.scan(Buffer.from("test"))).status, "infected");
  assert.throws(
    () =>
      portalScannerFromEnv({
        AMS_PORTAL_UPLOADS_ENABLED: "1",
        AMS_PORTAL_SCANNER_URL: "https://scanner.example",
      }),
    /authentication/,
  );
});
