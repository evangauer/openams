// With AMS_APPS_SOURCE=external the web process learns the app list from the API at run
// time: the page policy, the published key and the access proxy all follow it.
// Fictional origins only.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { NextRequest } from "next/server";

let registered: unknown[] = [];
let down = false;
const seen: string[] = [];
const api = createServer((request, response) => {
  seen.push(`${request.method} ${request.url}`);
  if (down) {
    response.writeHead(500).end();
    return;
  }
  if (request.url?.startsWith("/internal/connected-apps")) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ apps: registered }));
    return;
  }
  const authorized = request.headers.authorization === "Bearer controller";
  response.writeHead(authorized ? 200 : 404, { "Content-Type": "application/json" });
  response.end(JSON.stringify(authorized ? { tenantId: "agency_fixture" } : { error: "not_found", message: "Not found." }));
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
const { port } = api.address() as { port: number };

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
Object.assign(process.env, {
  AMS_AUTH_MODE: "firebase",
  AMS_API_URL: `http://127.0.0.1:${port}`,
  AMS_APP_URL: "https://workspace.example",
  AMS_APPS_SOURCE: "external",
  AMS_APPS_SIGNING_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
});
delete process.env.AMS_APPS;
const { connectedAppSettings, checkConnectedAppConfig, forgetConnectedApps } = await import("../src/lib/server/connected-apps");
const { proxy } = await import("../src/proxy");
const jwks = await import("../src/app/.well-known/jwks.json/route");
const { PUT } = await import("../src/app/api/internal/access/[...path]/route");

checkConnectedAppConfig();
// No app yet: nothing is framed, but the key is already published for apps to pin.
assert.deepEqual((await connectedAppSettings())?.apps, []);
assert.equal((await jwks.GET()).status, 200);
const policy = async () => (await proxy(new NextRequest("https://workspace.example/"))).headers.get("Content-Security-Policy")!;
assert.doesNotMatch(await policy(), /tool\.example/);

process.env.AMS_OVERVIEW_URL = "https://video.example/tour";
assert.match(await policy(), /frame-src[^;]* https:\/\/video\.example/);
assert.doesNotMatch(await policy(), /connect-src[^;]*video\.example/);
const form = await proxy(new NextRequest("https://workspace.example/f/sample"));
assert.doesNotMatch(form.headers.get("Content-Security-Policy")!, /video\.example/);
delete process.env.AMS_OVERVIEW_URL;

// A list set at run time applies once this process reads it again (within 30 seconds).
registered = [{ id: "sample-app", label: "Sample", url: "https://tool.example/work", roles: ["admin"], agencies: "all" }];
assert.deepEqual((await connectedAppSettings())?.apps, []);
const fresh = await connectedAppSettings({ fresh: true });
assert.equal(fresh?.apps[0].origin, "https://tool.example");
assert.match(await policy(), /frame-src[^;]* https:\/\/tool\.example/);
// A locked app's preview frames its public page: that origin joins the frame policy too.
registered = [{
  id: "sample-app", label: "Sample", url: "https://tool.example/work",
  preview: { description: "Sample.", embedUrl: "https://media.example/walkthrough", action: { label: "Go", url: "https://elsewhere.example/" } },
}];
await connectedAppSettings({ fresh: true });
const framed = (await policy()).split("; ").find((directive) => directive.startsWith("frame-src"))!;
assert.match(framed, / https:\/\/tool\.example(?: |$)/);
assert.match(framed, / https:\/\/media\.example(?: |$)/);
// A link the preview only opens is never framed.
assert.doesNotMatch(framed, /elsewhere\.example|demo\.example/);

// An app open without core access keeps that flag on the way from the stored list, so
// launches (token route) and the free workspace see the same entitlement as the API.
registered = [{
  id: "directory", label: "Sample directory", url: "https://directory.example/", roles: ["admin", "manager", "member"],
  agencies: "listed", authorization: true, openWhilePending: true, entryLinks: true,
}];
const free = (await connectedAppSettings({ fresh: true }))?.apps[0];
assert.deepEqual([free?.id, free?.openWhilePending, free?.entryLinks, free?.origin], ["directory", true, true, "https://directory.example"]);
registered = [{ id: "sample-app", label: "Sample", url: "https://tool.example/work" }];
assert.equal((await connectedAppSettings({ fresh: true }))?.apps[0].openWhilePending, false);

// A list this process can't accept (the workspace's own origin) shows no app.
forgetConnectedApps();
registered = [{ id: "sample-app", label: "Sample", url: "https://workspace.example/work" }];
assert.deepEqual((await connectedAppSettings())?.apps, []);

// The API being down keeps the last list for a while, and shows none when there is none.
registered = [{ id: "sample-app", label: "Sample", url: "https://tool.example/work" }];
await connectedAppSettings({ fresh: true });
down = true;
assert.equal((await connectedAppSettings({ fresh: true }))?.apps.length, 1);
forgetConnectedApps();
assert.deepEqual((await connectedAppSettings())?.apps, []);
down = false;

// The access proxy forwards the deployment's app list, and checks rules against the current one.
const put = (path: string, body: unknown, bearer: string | null = "controller") => PUT(
  new Request(`https://workspace.example/api/internal/access/${path}`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      ...(bearer !== null ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body),
  }),
  { params: Promise.resolve({ path: path.split("/") }) },
);
seen.length = 0;
assert.equal((await put("v1/apps", { apps: registered })).status, 200);
assert.deepEqual(seen, ["PUT /internal/access/v1/apps"]);
assert.equal((await put("v1/apps", { apps: [{ id: "big", label: "Big", url: `https://tool.example/${"x".repeat(17_000)}` }] })).status, 413);

// Unauthenticated or unauthorized callers never trigger an uncached registry read.
seen.length = 0;
assert.equal((await put("v1/agencies/agency_fixture/apps", { apps: [{ id: "another-app", roles: ["admin"] }] }, null)).status, 404);
assert.equal(seen.length, 0);
assert.equal((await put("v1/agencies/agency_fixture/apps", { apps: [{ id: "another-app", roles: ["admin"] }] }, "stranger")).status, 404);
assert.deepEqual(seen, ["GET /internal/access/v1/agencies/agency_fixture"]);

assert.equal((await put("v1/agencies/agency_fixture/apps", { apps: [{ id: "sample-app", roles: ["admin"] }] })).status, 200);
const unknown = await put("v1/agencies/agency_fixture/apps", { apps: [{ id: "another-app", roles: ["admin"] }] });
assert.equal(unknown.status, 400);
assert.equal((await unknown.json()).error, "unknown_app");

api.close();
console.log("Connected app source: a run-time list reaches the page policy, the key and the access proxy.");
