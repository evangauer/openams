import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { createSchedulerAuthorization } from "../dist/firebase/scheduler.js";
import { CLIENT_ADDRESS_HEADER, requestLimitOptions } from "../dist/firebase/rate-limit.js";

const serviceAccount = "reminders@example-project.iam.gserviceaccount.com";
const audience = "https://ams.example.test/api/internal/reminders";
const valid = {
  iss: "https://accounts.google.com",
  email: serviceAccount,
  email_verified: true,
};

function run(handler, authorization) {
  return new Promise((resolve) => {
    const response = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        resolve({ status: this.statusCode, body, next: false });
      },
    };
    handler(
      { header: (name) => (name === "authorization" ? authorization : undefined) },
      response,
      () => resolve({ status: 200, next: true }),
    );
  });
}

const client = (payload, seen = {}) => ({
  verifyIdToken: async ({ idToken, audience: expected }) => {
    seen.idToken = idToken;
    seen.audience = expected;
    if (payload instanceof Error) throw payload;
    return { getPayload: () => payload };
  },
});

test("scheduler accepts only the configured service account and audience", async () => {
  const seen = {};
  const allowed = createSchedulerAuthorization({ serviceAccount, audience, client: client(valid, seen) });
  assert.equal((await run(allowed, "Bearer token-1")).next, true);
  assert.deepEqual(seen, { idToken: "token-1", audience });

  for (const payload of [
    { ...valid, email: "someone-else@example-project.iam.gserviceaccount.com" },
    { ...valid, email_verified: false },
    { ...valid, iss: "https://evil.example.test" },
    null,
    new Error("bad signature or audience"),
  ]) {
    const handler = createSchedulerAuthorization({ serviceAccount, audience, client: client(payload) });
    const result = await run(handler, "Bearer token-2");
    assert.equal(result.next, false);
    assert.equal(result.status, 404);
  }
});

test("scheduler refuses missing tokens and unconfigured deployments", async () => {
  const handler = createSchedulerAuthorization({ serviceAccount, audience, client: client(valid) });
  for (const header of [undefined, "", "Basic abc", "Bearer", "Bearer a b"])
    assert.equal((await run(handler, header)).status, 404);
  for (const options of [{ serviceAccount: undefined, audience }, { serviceAccount, audience: undefined }]) {
    const unconfigured = createSchedulerAuthorization({ ...options, client: client(valid) });
    assert.equal((await run(unconfigured, "Bearer token")).status, 404);
  }
});

test("pre-auth rate limit caps forged tokens per client before OIDC verification", async (t) => {
  let verifications = 0;
  const verifier = {
    verifyIdToken: async ({ idToken }) => {
      verifications += 1;
      if (idToken === "valid-token") return { getPayload: () => valid };
      throw new Error("invalid token");
    },
  };
  const app = express();
  app.get(
    "/internal/test",
    rateLimit(requestLimitOptions(2)),
    createSchedulerAuthorization({ serviceAccount, audience, client: verifier }),
    (_request, response) => response.json({ ok: true }),
  );
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/internal/test`;

  const call = (token, ip) =>
    fetch(url, { headers: { authorization: `Bearer ${token}`, [CLIENT_ADDRESS_HEADER]: ip } });

  assert.equal((await call("forged-1", "203.0.113.5")).status, 404);
  assert.equal((await call("forged-2", "203.0.113.5")).status, 404);
  const limited = await call("forged-3", "203.0.113.5");
  assert.equal(limited.status, 429);
  assert.equal(verifications, 2, "rate-limited caller must not reach verifyIdToken");

  // A different client address (the real service account) keeps its own admission.
  assert.equal((await call("valid-token", "198.51.100.9")).status, 200);
  assert.equal(verifications, 3);
});
