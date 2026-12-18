// The MCP forwarder lets only a well-formed access key through, forwards the protocol's
// own headers and nothing that could name an agency, and passes the API's answer back.
// Fictional origins and keys only.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRequire, registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// `server-only` throws outside the React server build; resolve it to its no-op variant.
const serverOnlyEmpty = pathToFileURL(
  join(dirname(createRequire(import.meta.url).resolve("server-only")), "empty.js"),
).href;
registerHooks({
  resolve(specifier, context, next) {
    return specifier === "server-only"
      ? { url: serverOnlyEmpty, shortCircuit: true }
      : next(specifier, context);
  },
});

type Seen = { url: string | undefined; headers: Record<string, unknown>; body: string };
const seen: Seen[] = [];
let answer: { status: number; headers?: Record<string, string>; body?: string } = { status: 200, body: "{}" };
const api = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  seen.push({ url: request.url, headers: request.headers, body });
  response.writeHead(answer.status, { "Content-Type": "application/json", ...answer.headers });
  response.end(answer.body);
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
const { port } = api.address() as { port: number };

Object.assign(process.env, {
  AMS_AUTH_MODE: "firebase",
  AMS_API_URL: `http://127.0.0.1:${port}`,
  AMS_CLIENT_ADDRESS_DEPTH: "1",
});
const { POST, GET, DELETE } = await import("../src/app/api/mcp/route");

const key = "oaak_" + "ab".repeat(32);
const address = "https://workspace.example/api/mcp";
const message = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
const send = (headers: Record<string, string>, body: string = message) =>
  POST(new Request(address, { method: "POST", headers: { "content-type": "application/json", ...headers }, body }));

// Anything but a well-formed key is refused before the API is called.
for (const authorization of [undefined, "Bearer nothing", `Bearer ${key}0`, `Bearer ${key.toUpperCase()}`, `Basic ${key}`, `Bearer oacf_${"ab".repeat(32)}`]) {
  const refused = await send(authorization ? { authorization } : {});
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("www-authenticate"), 'Bearer realm="OpenAMS"');
  assert.equal(refused.headers.get("cache-control"), "private, no-store");
}
// So is a web page, a body that is not JSON and one that is too large.
assert.equal((await send({ authorization: `Bearer ${key}`, origin: "https://elsewhere.example" })).status, 403);
assert.equal((await send({ authorization: `Bearer ${key}`, "content-type": "text/plain" })).status, 415);
assert.equal((await send({ authorization: `Bearer ${key}`, "content-encoding": "gzip" })).status, 415);
assert.equal((await send({ authorization: `Bearer ${key}` }, "x".repeat(300 * 1024 + 1))).status, 413);
assert.equal(seen.length, 0);

// The key, the client address and the protocol's headers go through. A cookie, a
// workspace header and any other header do not.
const ok = await send({
  authorization: `Bearer ${key}`,
  cookie: "__Host-openams_session=fictional",
  "x-openams-workspace": "another-agency",
  "x-openams-client": "203.0.113.9",
  "x-forwarded-for": "198.51.100.12",
  "mcp-protocol-version": "2026-07-28",
  "mcp-method": "tools/list",
  "mcp-name": "whoami",
});
assert.equal(ok.status, 200);
assert.equal(ok.headers.get("content-type"), "application/json");
assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
assert.equal(seen.length, 1);
assert.equal(seen[0].url, "/mcp");
assert.equal(seen[0].body, message);
// What fetch adds on its own says nothing about the caller.
const { host: _host, connection: _connection, "content-length": _length, "accept-encoding": _encoding, "accept-language": _language, "sec-fetch-mode": _mode, "user-agent": _agent, pragma: _pragma, "cache-control": _cache, ...forwarded } = seen[0].headers;
assert.deepEqual(forwarded, {
  authorization: `Bearer ${key}`,
  accept: "application/json",
  "content-type": "application/json",
  "x-openams-client": "198.51.100.12",
  "mcp-protocol-version": "2026-07-28",
  "mcp-method": "tools/list",
  "mcp-name": "whoami",
});

// The API's refusals come back with what a client needs to act on them.
answer = { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="OpenAMS"' }, body: '{"error":"invalid_key"}' };
const unknown = await send({ authorization: `Bearer ${key}` });
assert.equal(unknown.status, 401);
assert.equal(unknown.headers.get("www-authenticate"), 'Bearer realm="OpenAMS"');
assert.deepEqual(await unknown.json(), { error: "invalid_key" });
answer = { status: 429, headers: { "Retry-After": "10" }, body: '{"error":"rate_limited"}' };
assert.equal((await send({ authorization: `Bearer ${key}` })).headers.get("retry-after"), "10");
// An accepted notification has no body.
answer = { status: 202 };
const accepted = await send({ authorization: `Bearer ${key}` });
assert.equal(accepted.status, 202);
assert.equal(await accepted.text(), "");

// Only POST: there is no stream to open and no session to end.
for (const method of [GET, DELETE]) {
  const refused = await method(new Request(address));
  assert.equal(refused.status, 405);
  assert.equal(refused.headers.get("allow"), "POST");
}

const renewal = {
  authorization: "Bearer fixture.token.signature",
  "x-renewal-agency": "fixture",
  "x-renewal-member": "producer%40example.test",
};
delete process.env.AMS_RENEWAL_SERVICE_ACCOUNT;
assert.equal((await send(renewal)).status, 401);
process.env.AMS_RENEWAL_SERVICE_ACCOUNT = "fixture@example.test";
process.env.AMS_RENEWAL_AUDIENCE = address;
await send({ ...renewal, cookie: "private=fixture" });
assert.equal(seen.at(-1)?.headers["x-renewal-agency"], "fixture");
assert.equal(seen.at(-1)?.headers["x-renewal-member"], renewal["x-renewal-member"]);
assert.equal(seen.at(-1)?.headers.cookie, undefined);
await send({ ...renewal, authorization: `Bearer ${key}` });
assert.equal(seen.at(-1)?.headers["x-renewal-agency"], undefined);
assert.equal((await send({ ...renewal, origin: address })).status, 403);

// With the API unreachable, the client is told the outcome is unknown.
api.close();
await once(api, "close");
const down = await send({ authorization: `Bearer ${key}` });
assert.equal(down.status, 503);

// Where access keys do not exist (the public demo), the endpoint does not either.
Object.assign(process.env, { AMS_AUTH_MODE: "", AMS_PREVIEW: "public", AMS_LOCAL_ENABLED: "1", AMS_LOCAL_API_URL: `http://127.0.0.1:${port}` });
assert.equal((await send({ authorization: `Bearer ${key}` })).status, 404);
assert.equal((await GET(new Request(address))).status, 404);

console.log("MCP forwarder: key check, header allowlist, refusal passthrough and method limits passed.");
