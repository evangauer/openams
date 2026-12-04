// The internal status proxy requires a bearer token before calling the API, forwards
// the client address for admission limits, and passes rate-limit responses through.
// Fictional origins only.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

const seen: { url: string | undefined; auth: string | undefined; client: string | undefined }[] = [];
let forceStatus: number | null = null;
const api = createServer((request, response) => {
  seen.push({
    url: request.url,
    auth: request.headers.authorization,
    client: typeof request.headers["x-openams-client"] === "string" ? request.headers["x-openams-client"] : undefined,
  });
  if (forceStatus === 429) {
    response.writeHead(429, { "Content-Type": "application/json", "Retry-After": "30" });
    response.end(JSON.stringify({ error: "rate_limited" }));
    return;
  }
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ status: "ok" }));
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
const { port } = api.address() as { port: number };

Object.assign(process.env, {
  AMS_AUTH_MODE: "firebase",
  AMS_API_URL: `http://127.0.0.1:${port}`,
  AMS_CLIENT_ADDRESS_DEPTH: "1",
});
const { GET } = await import("../src/app/api/internal/status/route");

// Missing or malformed bearer tokens are refused immediately without reaching the API.
const missing = await GET(new Request("https://workspace.example/api/internal/status"));
assert.equal(missing.status, 404);
assert.equal(missing.headers.get("cache-control"), "no-store");
const malformed = await GET(new Request("https://workspace.example/api/internal/status", {
  headers: { authorization: "Bearer bad token" },
}));
assert.equal(malformed.status, 404);
assert.equal(seen.length, 0);

// Valid bearer tokens forward with the client address.
const ok = await GET(new Request("https://workspace.example/api/internal/status", {
  headers: { authorization: "Bearer status-token", "x-forwarded-for": "198.51.100.12" },
}));
assert.equal(ok.status, 200);
assert.deepEqual(seen, [{ url: "/internal/status/v1", auth: "Bearer status-token", client: "198.51.100.12" }]);

// Rate-limit refusals and Retry-After pass through.
forceStatus = 429;
const limited = await GET(new Request("https://workspace.example/api/internal/status", {
  headers: { authorization: "Bearer status-token", "x-forwarded-for": "198.51.100.12" },
}));
assert.equal(limited.status, 429);
assert.equal(limited.headers.get("retry-after"), "30");

api.close();
console.log("Internal status proxy: bearer check, client address forwarding and rate-limit passthrough passed.");
