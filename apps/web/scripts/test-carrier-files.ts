import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";

// The standalone test process needs the same async context primitive as Next.
Object.assign(globalThis, { AsyncLocalStorage });
const { unstable_doesMiddlewareMatch } = await import("next/experimental/testing/server");
const { config } = await import("../src/proxy");

// The page proxy buffers only the first 10 MiB. Preserve the full 20 MiB
// upload body on both paths without changing routing for adjacent pages.
const matches = (url: string) => unstable_doesMiddlewareMatch({
  config: config as Parameters<typeof unstable_doesMiddlewareMatch>[0]["config"],
  url,
});
assert.equal(matches("/api/carrier-files"), false);
assert.equal(matches("/api/agency/carrier-files"), false);
assert.equal(matches("/api/agency/carrier-files/key"), true);
assert.equal(matches("/api/agency/carrier-files-extra"), true);
assert.equal(matches("/"), true);
console.log("Carrier uploads bypass page buffering only at the two exact inbox paths.");
