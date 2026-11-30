// Exercise the public HTTP/cookie boundary against a loopback API fixture. Provider
// identity and account authorization are separately exercised by the emulator suite.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire, registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const empty = pathToFileURL(
  join(
    dirname(createRequire(import.meta.url).resolve("server-only")),
    "empty.js",
  ),
).href;
const jar = new Map<string, string>();
Object.assign(globalThis, { portalTestCookies: jar });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: empty, shortCircuit: true };
    if (specifier === "next/headers")
      return {
        url: "data:text/javascript,export async function cookies(){return {get(name){const value=globalThis.portalTestCookies.get(name);return value?{value}:undefined;}}}",
        shortCircuit: true,
      };
    return next(specifier, context);
  },
});
let reply: { status: number; body: unknown } = { status: 200, body: {} };
const seen: {
  url: string;
  authorization?: string;
  site?: string;
  check?: string;
  body: string;
}[] = [];
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    seen.push({
      url: request.url || "",
      authorization: request.headers.authorization,
      site: request.headers["x-portal-site"] as string,
      check: request.headers["x-firebase-appcheck"] as string,
      body,
    });
    response.writeHead(reply.status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(reply.body));
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const env = process.env as Record<string, string | undefined>;
  const origin = "https://insurance.example";
  Object.assign(env, {
    AMS_AUTH_MODE: "firebase",
    AMS_APP_URL: origin,
    AMS_API_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
  });
  delete env.AMS_PREVIEW;
  delete env.AMS_PORTAL_ENABLED;
  const route = await import("../src/app/api/portal/[...path]/route");
  const { portalCookie } = await import("../src/lib/server/portal-context");
  const call = (
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const request = new Request(`${origin}/api/portal/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        host: "insurance.example",
        origin,
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (body === undefined ? route.GET : route.POST)(request, {
      params: Promise.resolve({ path: path.split("/") }),
    });
  };
  assert.equal(
    (await call("meadow/snapshot")).status,
    404,
    "closed by default",
  );
  env.AMS_PORTAL_ENABLED = "1";
  for (const path of [
    "snapshot",
    "meadow/demo",
    "meadow/../identity/me",
    "meadow/invitations",
    "team/snapshot",
  ])
    assert.equal((await call(path, {})).status, 404, path);
  assert.equal(
    (
      await call(
        "meadow/session",
        {},
        { host: "evil.example", "x-forwarded-host": "insurance.example" },
      )
    ).status,
    404,
  );
  jar.set("__Host-openams_session", "staff-session");
  assert.equal(
    (await call("meadow/snapshot")).status,
    401,
    "a staff cookie is not a client session",
  );
  assert.equal(
    (await call("meadow/session", {}, { origin: "https://evil.example" }))
      .status,
    403,
  );
  assert.equal(
    (
      await call(
        "meadow/session",
        {},
        { origin: "", "sec-fetch-site": "same-origin" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await call("meadow/session", {}, { "sec-fetch-site": "cross-site" }))
      .status,
    403,
  );
  assert.equal(
    (await call("meadow/session", {}, { "content-type": "text/plain" })).status,
    415,
  );
  assert.equal(
    (await call("meadow/session", { large: "x".repeat(310 * 1024) })).status,
    413,
  );
  assert.equal(seen.length, 0);
  reply = { status: 200, body: { token: "s".repeat(43) } };
  const accepted = await call(
    "meadow/session",
    { idToken: "identity-proof", invitation: "i".repeat(43) },
    { "x-firebase-appcheck": "app-check-proof" },
  );
  assert.equal(accepted.status, 200);
  const cookie = accepted.headers.get("set-cookie") || "";
  assert.ok(cookie.startsWith(`${portalCookie("meadow")}=`));
  for (const flag of [
    "Secure",
    "HttpOnly",
    "SameSite=strict",
    "Path=/",
    "Max-Age=28800",
  ])
    assert.ok(cookie.includes(flag), flag);
  assert.notEqual(portalCookie("meadow"), portalCookie("harbor"));
  assert.deepEqual(await accepted.json(), { ok: true });
  assert.equal(seen.at(-1)!.check, "app-check-proof");
  assert.equal(seen.at(-1)!.site, "meadow");
  assert.equal(seen.at(-1)!.url, "/portal/session");
  jar.set(portalCookie("meadow"), "s".repeat(43));
  reply = { status: 200, body: { accounts: [] } };
  const read = await call("meadow/snapshot", undefined, {
    authorization: "Bearer attacker",
    "x-portal-site": "harbor",
  });
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("cache-control"), "private, no-store");
  assert.equal(seen.at(-1)!.authorization, `Bearer ${"s".repeat(43)}`);
  assert.equal(seen.at(-1)!.site, "meadow");
  assert.equal((await call("harbor/snapshot")).status, 401);
  assert.equal((await call("meadow/export")).status, 200);
  assert.equal(seen.at(-1)!.url, "/portal/export");
  reply = { status: 403, body: { message: "Uploads closed" } };
  let consumed = false;
  const uploadRequest = new Request(
    `${origin}/api/portal/meadow/documents?id=fixture`,
    {
      method: "POST",
      headers: {
        host: "insurance.example",
        origin,
        "content-type": "application/octet-stream",
      },
      body: new ReadableStream(
        {
          pull(controller) {
            consumed = true;
            controller.enqueue(new Uint8Array([1]));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      ),
      duplex: "half",
    } as RequestInit,
  );
  const refusedUpload = await route.POST(uploadRequest, {
    params: Promise.resolve({ path: ["meadow", "documents"] }),
  });
  assert.equal(refusedUpload.status, 403);
  assert.equal(
    consumed,
    false,
    "do not buffer a client's file before admission",
  );
  assert.equal(seen.at(-1)!.url, "/portal/upload-check");
  assert.equal(seen.at(-1)!.body, "");
  jar.delete(portalCookie("meadow"));
  reply = { status: 200, body: { sent: true } };
  assert.equal(
    (await call("meadow/sign-in-link", { email: "client@example.test" }))
      .status,
    200,
  );
  assert.equal(seen.at(-1)!.url, "/portal/sign-in-link");
  jar.set(portalCookie("meadow"), "s".repeat(43));
  reply = { status: 401, body: { message: "Session ended" } };
  assert.match(
    (await call("meadow/snapshot")).headers.get("set-cookie") || "",
    /Max-Age=0/,
  );
  reply = { status: 200, body: { token: "invalid" } };
  const invalid = await call("meadow/session", {});
  assert.equal(invalid.status, 503);
  assert.equal(invalid.headers.get("set-cookie"), null);
  env.AMS_PREVIEW = "public";
  assert.equal((await call("meadow/session", {})).status, 404);
  console.log(
    "Portal proxy: default-off, canonical host, CSRF, client cookie purpose, agency scope, token redaction and no-store passed.",
  );
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
