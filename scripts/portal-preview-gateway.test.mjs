import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { createPortalPreviewGateway } from "./portal-preview-gateway.mjs";

test("private phone preview isolates the client routes and adapts only trusted requests", async (t) => {
  const received = [];
  const upstream = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    received.push({ path: request.url, headers: request.headers, body });
    response.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": ["openams_portal_local=test; Path=/api/portal; HttpOnly; SameSite=Strict", "staff=secret; Path=/"],
    });
    response.end(JSON.stringify({ ok: true }));
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const uiRequests = [];
  const frontend = http.createServer((request, response) => {
    uiRequests.push(request.url);
    response.end("Production interface");
  }).listen(0, "127.0.0.1");
  await once(frontend, "listening");
  const config = {
    upstream: `http://127.0.0.1:${upstream.address().port}`,
    uiUpstream: `http://127.0.0.1:${frontend.address().port}`,
    publicOrigin: "https://preview.example.test",
    entryToken: randomBytes(32).toString("base64url"),
    cookieToken: randomBytes(32).toString("base64url"),
    expiresAt: Date.now() + 60000,
  };
  const gateway = createPortalPreviewGateway(config).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => {
    for (const server of [gateway, upstream, frontend]) { server.closeAllConnections(); server.close(); }
  });
  const target = `http://127.0.0.1:${gateway.address().port}`;
  const cookie = `__Host-openams_preview=${config.cookieToken}`;
  const request = (path, options = {}) => new Promise((resolve, reject) => {
    const headers = { host: "preview.example.test", cookie, ...options.headers };
    if (options.body) headers["content-length"] = Buffer.byteLength(options.body);
    const pending = http.request(target + path, { method: options.method || "GET", headers }, (result) => {
      const chunks = [];
      const responseHeaders = new Headers();
      for (let i = 0; i < result.rawHeaders.length; i += 2)
        responseHeaders.append(result.rawHeaders[i], result.rawHeaders[i + 1]);
      result.on("data", (chunk) => chunks.push(chunk));
      result.on("end", () => resolve(new Response(Buffer.concat(chunks), {
        status: result.statusCode, headers: responseHeaders,
      })));
      result.on("error", reject);
    });
    pending.on("error", reject);
    pending.end(options.body);
  });
  assert.equal((await request("/portal", { headers: { cookie: "" } })).status, 404);
  assert.equal((await request("/portal", { headers: { cookie: `${cookie}wrong` } })).status, 404);
  assert.equal((await request("/portal", { headers: { host: "wrong.example.test" } })).status, 404);
  const entry = await request(`/preview/${config.entryToken}`, { headers: { cookie: "" } });
  assert.equal(entry.status, 303);
  assert.equal(entry.headers.get("location"), "/portal");
  assert.match(entry.headers.get("set-cookie"), /Secure; HttpOnly; SameSite=Lax/);
  assert.equal(entry.headers.get("referrer-policy"), "no-referrer");
  for (const path of ["/", "/portal/team", "/brand/openams-mark.svg", "/api/portal/id-cards/a/preview", "/api/portal/certificates/a/self-service", "/api/agency/portal/snapshot", "/api/agency/local-session", "/api/auth/session", "/__nextjs_original-stack-frames", "/_next/static/../server/app/portal.js"]) {
    assert.equal((await request(path)).status, 404, path);
  }
  assert.equal(received.length, 0, "blocked requests never reach the local server");
  for (const headers of [{}, { origin: "https://evil.example.test" }, { origin: config.publicOrigin, "sec-fetch-site": "cross-site" }]) {
    assert.equal((await request("/api/portal/demo", { method: "POST", headers, body: "{}" })).status, 403);
  }
  const portalToken = randomBytes(32).toString("base64url");
  const result = await request("/api/portal/requests", {
    method: "POST",
    headers: {
      origin: config.publicOrigin,
      "content-type": "application/json",
      cookie: `${cookie}; openams_portal_local=${portalToken}; staff=do-not-forward`,
      authorization: "Bearer do-not-forward",
      "x-forwarded-host": "evil.example.test",
      "x-middleware-subrequest": "middleware",
    },
    body: '{"subject":"Fictional request"}',
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ok: true });
  assert.equal(received[0].headers.host, new URL(config.upstream).host);
  assert.equal(received[0].headers.origin, config.upstream);
  assert.equal(received[0].headers.cookie, `openams_portal_local=${portalToken}`);
  assert.equal(received[0].headers.authorization, undefined);
  assert.equal(received[0].headers["x-forwarded-host"], undefined);
  assert.equal(received[0].headers["x-middleware-subrequest"], undefined);
  assert.equal(received[0].body, '{"subject":"Fictional request"}');
  assert.equal(result.headers.getSetCookie().length, 1);
  assert.match(result.headers.get("set-cookie"), /; Secure$/);
  assert.equal(result.headers.get("cache-control"), "private, no-store, no-transform");
  const tooLarge = await request("/api/portal/requests", {
    method: "POST", headers: { origin: config.publicOrigin }, body: "a".repeat(301 * 1024),
  });
  assert.equal(tooLarge.status, 413);
  assert.equal(received.length, 1);
  // What a client can get without waiting on the agency: an ID card and a certificate copy.
  assert.equal((await request("/api/portal/id-cards/policy_1")).status, 200);
  assert.equal((await request("/api/portal/certificates/certificate_1/copy", {
    method: "POST", headers: { origin: config.publicOrigin, "content-type": "application/json" }, body: "{}",
  })).status, 200);
  assert.equal((await request("/api/portal/certificates/certificate_1/copy")).status, 404);
  assert.deepEqual(received.splice(1).map((entry) => entry.path), [
    "/api/portal/id-cards/policy_1", "/api/portal/certificates/certificate_1/copy",
  ]);
  assert.equal((await request("/_next/static/chunks/app.js")).status, 200);
  assert.equal(await (await request("/portal")).text(), "Production interface");
  assert.deepEqual(uiRequests, ["/_next/static/chunks/app.js", "/portal"]);
  assert.equal(received.length, 1, "page requests use the separate production interface");
  assert.equal(gateway.requestTimeout, 300_000);
  assert.equal(gateway.timeout, 75_000);
  // Exercise the idle cutoff with a short socket timeout and an unfinished upload.
  gateway.setTimeout(100);
  const stalled = http.request(target + "/api/portal/documents", {
    method: "POST",
    headers: { host: "preview.example.test", origin: config.publicOrigin, cookie, "content-length": 10 },
  });
  const interrupted = once(stalled, "error", { signal: AbortSignal.timeout(5_000) });
  stalled.write("one");
  const [failure] = await interrupted;
  assert.equal(failure.code, "ECONNRESET");
  assert.equal(received.length, 1, "incomplete uploads never reach the upstream");
  config.expiresAt = Date.now() - 1;
  assert.equal((await request("/portal")).status, 404);
  assert.equal((await request(`/preview/${config.entryToken}`)).status, 404);
});
