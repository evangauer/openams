import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire, registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// `server-only` throws outside the React server build.
const serverOnlyEmpty = pathToFileURL(
  join(dirname(createRequire(import.meta.url).resolve("server-only")), "empty.js"),
).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: serverOnlyEmpty, shortCircuit: true };
    return next(specifier, context);
  },
});

// The web app forwards only an approved list of paths to the API. A server
// route missing from that list answers "Not found" on its screen while every
// API test passes, so check each carrier file route against the real proxy.
const source = readFileSync(
  new URL("../../api/src/carrier-files.ts", import.meta.url),
  "utf8",
);
const routes = [
  ...source.matchAll(/router\.(get|post)\(\s*base(?:\s*\+\s*"([^"]*)")?\s*,/g),
].map(([, method, suffix = ""]) => ({
  method: method.toUpperCase(),
  path: "carrier-files" + suffix.replace(":id", "a".repeat(64)),
}));
const mail = readFileSync(
  new URL("../../api/src/outgoing-mail-routes.ts", import.meta.url),
  "utf8",
);
const mailRoutes = [
  ...mail.matchAll(/router\.(get|post)\(\s*"\/ams\/(outgoing-mail[^"]*)"/g),
].map(([, method, path]) => ({
  method: method.toUpperCase(),
  path: path.replace(":id", "record_1"),
}));
const certificates = readFileSync(
  new URL("../../api/src/certificate-routes.ts", import.meta.url),
  "utf8",
);
const certificateRoutes = [
  ...certificates.matchAll(
    /router\.(get|post)\(\s*"\/ams\/(certificate[^"]*)"/g,
  ),
].map(([, method, path]) => ({
  method: method.toUpperCase(),
  path: path.replace(":id", "record_1"),
}));
assert.equal(
  certificateRoutes.length,
  (certificates.match(/router\.(get|post)\(/g) ?? []).length,
);
assert.ok(certificateRoutes.length >= 8, `found ${certificateRoutes.length} certificate routes`);
assert.equal(mailRoutes.length, (mail.match(/router\.(get|post)\(/g) ?? []).length);
assert.ok(mailRoutes.length >= 12, `found ${mailRoutes.length} outgoing email routes`);
assert.ok(routes.length >= 17, `found ${routes.length} carrier file routes`);
for (const expected of [
  "GET carrier-files",
  "POST carrier-files",
  "POST carrier-files/direct/replace",
  "GET carrier-files/layout",
  "POST carrier-files/layout",
  "POST carrier-files/layout/arrival",
  "POST carrier-files/layout/remove",
  `GET carrier-files/${"a".repeat(64)}/read`,
  "GET carrier-files/open",
  `POST carrier-files/${"a".repeat(64)}/record`,
])
  assert.ok(
    routes.some((r) => r.method + " " + r.path === expected),
    expected + " is a server route",
  );

const received: string[] = [];
const api = createServer((incoming, response) => {
  incoming.resume();
  incoming.on("end", () => {
    received.push(incoming.method + " " + incoming.url);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
  });
});
await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
const port = (api.address() as { port: number }).port;
Object.assign(process.env, {
  AMS_AUTH_MODE: "firebase",
  AMS_API_URL: `http://127.0.0.1:${port}`,
});
const agency = await import("../src/app/api/agency/[...path]/route");
const origin = "http://localhost:4600";
async function send(method: string, path: string) {
  const post = method === "POST";
  const upload = path === "carrier-files" || path === "certificate-templates";
  const request = new Request(`${origin}/api/agency/${path}`, {
    method,
    headers: {
      host: "localhost:4600",
      cookie: `__Host-openams_session=${"s".repeat(40)}`,
      ...(post && {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": upload ? "application/octet-stream" : "application/json",
        ...(upload && { "x-file-name": "sample.al3" }),
      }),
    },
    ...(post && { body: upload ? new Uint8Array([1, 2, 3]) : "{}" }),
  });
  const context = { params: Promise.resolve({ path: path.split("/") }) };
  received.length = 0;
  const response = await (post ? agency.POST : agency.GET)(request, context);
  return { status: response.status, forwarded: received.at(-1) };
}
for (const { method, path } of [...routes, ...mailRoutes, ...certificateRoutes]) {
  const result = await send(method, path);
  assert.deepEqual(
    result,
    { status: 200, forwarded: `${method} /ams/${path}` },
    `${method} ${path} must be on the web app's approved list`,
  );
}
// Anything else under the same prefix is still refused before it leaves.
for (const [method, path] of [
  ["GET", "carrier-files/layout/remove"],
  ["GET", "carrier-files/direct/replace"],
  ["POST", `carrier-files/${"a".repeat(64)}/read`],
  ["GET", `carrier-files/${"a".repeat(64)}/record`],
  ["POST", "carrier-files/open"],
  ["POST", `carrier-files/${"a".repeat(64)}/content`],
  ["GET", "carrier-files/layout/anything"],
  ["POST", "carrier-files/direct/anything"],
  ["GET", "outgoing-mail/record_1/send"],
  ["GET", "outgoing-mail/connect"],
  ["POST", "outgoing-mail/record_1/draft"],
  ["POST", "outgoing-mail/record_1/anything"],
  ["GET", "certificates"],
  ["POST", "certificates"],
  ["GET", "certificates/make"],
  ["GET", "certificate-templates/standard"],
  ["GET", "certificate-templates/record_1/preview"],
  ["POST", "certificate-templates/record_1/content"],
  ["POST", "certificate-templates/record_1/numbered"],
  ["POST", "certificates/record_1/anything"],
])
  assert.deepEqual(await send(method, path), {
    status: 404,
    forwarded: undefined,
  });
// The team's side of the client portal has a list of its own, used only where the portal is on.
const portalRoutes = ["portal-routes.ts", "portal-self-service.ts"].flatMap((file) =>
  [
    ...readFileSync(
      new URL(`../../api/src/${file}`, import.meta.url),
      "utf8",
    ).matchAll(/router\.(get|post)\(\s*"\/ams\/(portal\/[^"]*)"/g),
  ].map(([, method, path]) => ({
    method: method.toUpperCase(),
    path: path.replace(":id", "record_1").replace(":section", "inbox"),
  })),
);
assert.ok(portalRoutes.length >= 19, `found ${portalRoutes.length} portal routes`);
for (const on of [false, true]) {
  if (on) process.env.AMS_PORTAL_ENABLED = "1";
  else delete process.env.AMS_PORTAL_ENABLED;
  for (const { method, path } of portalRoutes)
    assert.deepEqual(
      await send(method, path),
      on
        ? { status: 200, forwarded: `${method} /ams/${path}` }
        : { status: 404, forwarded: undefined },
      `${method} ${path} with the portal ${on ? "on" : "off"}`,
    );
}
for (const [method, path] of [
  ["POST", "portal/accounts/record_1/shared"],
  ["GET", "portal/accounts/record_1/files"],
  ["GET", "portal/documents/record_1/share"],
])
  assert.deepEqual(await send(method, path), {
    status: 404,
    forwarded: undefined,
  });
api.close();
console.log(
  `The web app forwards all ${routes.length} carrier file, ${mailRoutes.length} outgoing email, ${certificateRoutes.length} certificate and ${portalRoutes.length} client portal routes and refuses other paths under them.`,
);
