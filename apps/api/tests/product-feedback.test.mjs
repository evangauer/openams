import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import { createAmsRouter } from "../dist/routes.js";
import { productFeedbackFromEnv } from "../dist/product-feedback.js";

test("feedback is optional and requires a valid destination and transport", () => {
  assert.equal(productFeedbackFromEnv({}), undefined);
  assert.throws(() => productFeedbackFromEnv({ AMS_PRODUCT_FEEDBACK_TO: "ideas@example.org" }));
  assert.throws(() => productFeedbackFromEnv({ AMS_PRODUCT_FEEDBACK_TO: "bad" }));
});

test("only reviewed text reaches the configured inbox across agencies", async (t) => {
  const recipient = "ideas@example.org";
  const messages = [];
  const app = express();
  const deps = {
    authenticate(req, res, next) {
      if (!req.get("authorization")) return res.sendStatus(401);
      next();
    },
    actor: (req) => ({ tenantId: req.get("authorization"), userId: "staff", role: "member" }),
    enabled: async (tenant) => tenant !== "disabled",
    demo: { info: (tenant) => tenant === "demo" ? {} : null },
    productFeedback: { recipient, async send(text) {
      messages.push(text);
      if (text === "uncertain") throw new Error("private transport details");
    } },
  };
  app.use(express.json(), createAmsRouter(deps));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const post = (tenant, overrides = {}) => fetch(
    "http://127.0.0.1:" + server.address().port + "/ams/product-feedback", {
      method: "POST",
      headers: { authorization: tenant, "content-type": "application/json" },
      body: JSON.stringify({ recipient, message: "Add task dates", ...overrides }),
    });
  assert.equal((await post("")).status, 401);
  assert.equal((await post("disabled")).status, 404);
  assert.equal((await post("demo")).status, 404);
  assert.equal((await post("one", { recipient: "elsewhere@example.org" })).status, 409);
  assert.equal((await post("one", { tenantId: "two" })).status, 400);
  assert.equal((await post("one", { message: " " })).status, 400);
  assert.deepEqual(messages, []);
  assert.deepEqual(await (await post("one")).json(), { accepted: true });
  assert.deepEqual(await (await post("two", { message: "Add task files" })).json(), { accepted: true });
  const failed = await post("one", { message: "uncertain" });
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /private transport/);
  assert.deepEqual(messages, ["Add task dates", "Add task files", "uncertain"]);
  for (let i = 0; i < 4; i++) assert.equal((await post("one")).status, 200);
  assert.equal((await post("one")).status, 429);
  assert.equal((await post("two")).status, 200);
  deps.productFeedback = undefined;
  assert.equal((await post("two")).status, 404);
});
