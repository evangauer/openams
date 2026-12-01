import assert from "node:assert/strict";
import { test } from "node:test";
import { portalConfig } from "../dist/portal-config.js";
test("portal rollout is opt-in, explicit, HTTPS-only and unavailable to previews", () => {
  assert.equal(portalConfig({}), null);
  const config = {
    AMS_PORTAL_ENABLED: "1",
    AMS_AUTH_MODE: "firebase",
    AMS_APP_URL: "https://portal.example",
    AMS_PORTAL_AGENCIES: "meadow,harbor",
  };
  assert.equal(portalConfig(config).enabled("meadow"), true);
  assert.equal(portalConfig(config).enabled("other"), false);
  for (const change of [
    { AMS_PORTAL_AGENCIES: "" },
    { AMS_PORTAL_AGENCIES: "*" },
    { AMS_APP_URL: "http://portal.example" },
    { AMS_APP_URL: "https://portal.example/path" },
    { AMS_AUTH_MODE: "local" },
    { AMS_PREVIEW: "public" },
  ])
    assert.throws(() => portalConfig({ ...config, ...change }));
});
