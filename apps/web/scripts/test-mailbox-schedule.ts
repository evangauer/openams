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
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AmsMailbox } from "@openams/contracts";
import { MailboxSchedule } from "../src/features/agency/mailbox-schedule";

const at = new Date().toISOString();
const dueAt = new Date(Date.now() + 60_000).toISOString();
const mailbox: AmsMailbox = {
  id: "connection1",
  provider: "gmail",
  revision: 2,
  address: "office@example.test",
  state: "connected",
  folder: {
    id: "daily",
    name: "Daily updates",
    since: at,
    consentBy: "manager",
    consentAt: at,
  },
  pendingCount: 2,
  hasMore: true,
  syncing: false,
  lastAttemptAt: at,
  lastSyncedAt: null,
  nextAttemptAt: null,
  error: null,
  automation: {
    enabledBy: "manager",
    enabledAt: at,
    dueAt,
    lastRunAt: at,
    failures: 1,
    rescanning: false,
    pauseReason: null,
  },
};
const show = (patch: Partial<AmsMailbox>, manager = true, available = true) =>
  renderToStaticMarkup(
    createElement(MailboxSchedule, {
      mailbox: { ...mailbox, ...patch },
      available,
      manager,
      busy: false,
      owner: "Fictional Manager",
      change: () => {},
    }),
  );
assert.match(show({}), /Retry scheduled/);
assert.match(show({}), /2 left in the saved batch/);
assert.match(show({}), /Stop automatic sync/);
assert.doesNotMatch(show({}, false), /button/);
assert.match(show({ automation: null }), /Enable automatic sync/);
assert.doesNotMatch(
  show({ automation: null }, true, false),
  /Enable automatic sync/,
);
assert.match(
  show({
    automation: {
      ...mailbox.automation!,
      dueAt: new Date(Date.now() - 360_000).toISOString(),
    },
  }),
  /Automatic sync overdue/,
);
assert.match(
  show({
    automation: {
      ...mailbox.automation!,
      dueAt: null,
      pauseReason: "Reconnect first",
    },
  }),
  /Reconnect first/,
);
assert.match(
  show({ automation: { ...mailbox.automation!, rescanning: true } }),
  /Rechecking/,
);
assert.equal(show({ state: "disconnected" }), "");

let runs = 0;
const api = createServer(async (req, res) => {
  assert.equal(req.url, "/internal/mailboxes/run");
  assert.equal(req.headers.authorization, "Bearer fictional-scheduler");
  assert.equal(req.headers.cookie, undefined);
  assert.equal(req.headers["x-openams-workspace"], undefined);
  for await (const _ of req)
    assert.fail("A scheduler request must not forward a payload.");
  runs++;
  res.writeHead(204).end();
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
try {
  const { port } = api.address() as { port: number };
  Object.assign(process.env, {
    AMS_AUTH_MODE: "firebase",
    AMS_API_URL: "http://127.0.0.1:" + port,
  });
  const { POST } = await import("../src/app/api/internal/mailboxes/route");
  const run = (authorization: string) =>
    POST(
      new Request(
        "https://agency.example.test/api/internal/mailboxes?tenant=other",
        {
          method: "POST",
          headers: {
            authorization,
            cookie: "ignored",
            "x-openams-workspace": "other",
          },
          body: '{"tenant":"other"}',
        },
      ),
    );
  assert.equal((await run("")).status, 404);
  assert.equal((await run("Bearer fictional-scheduler")).status, 204);
  process.env.AMS_AUTH_MODE = "local";
  assert.equal((await run("Bearer fictional-scheduler")).status, 404);
  assert.equal(runs, 1);
} finally {
  api.close();
}
console.log(
  "Mailbox continuity controls, overdue and recovery states, and isolated scheduler forwarding passed.",
);
