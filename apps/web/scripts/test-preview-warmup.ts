import assert from "node:assert/strict";
import { warmPreviews } from "../src/lib/server/preview-warmup";

const host = "https://workspace.example";
process.env.AMS_APP_URL = host;
delete process.env.AMS_PREVIEW_WARMUP_URLS;
const tour = "https://media.example/tour";
const embedUrl = "https://example.org/demo";
const apps = [{ preview: { description: "Sample", embedUrl } }];
const calls: string[] = [];
const send = async (url: URL) => { calls.push(url.href); return true; };
const setting = JSON.stringify([tour, embedUrl]);
for (const value of [undefined, "{}", "not json", '["a","b","c","d"]', '["https://other.example/"]']) {
  await warmPreviews(tour, apps, value, send);
}
await warmPreviews(undefined, [], setting, send);
for (const bad of [host + "/tour", "https://example.org:8443/watch", "http://example.org/", "https://127.0.0.1/",
  "https://test.local/", "https://a.localhost/", tour + "?private", tour + "#test", "https://demo@example.org/"]) {
  await warmPreviews(bad, apps, JSON.stringify([bad]), send);
}
assert.equal(calls.length, 0);
let now = 1_000;
const original = Date.now;
try {
  Date.now = () => now;
  await Promise.all(Array.from({ length: 10 }, () => warmPreviews(tour, apps, setting, send)));
  assert.deepEqual(calls, [tour, embedUrl]);
  now += 299_999;
  await warmPreviews(tour, apps, setting, send);
  assert.equal(calls.length, 2);
  now++;
  await warmPreviews(tour, apps, setting, async url => {
    calls.push(url.href);
    if (url.href === tour) throw new Error("offline");
    return false;
  });
  await warmPreviews(tour, apps, setting, send);
  assert.equal(calls.length, 4);
  now += 30_000;
  await warmPreviews(tour, [], setting, send);
  assert.deepEqual(calls, [tour, embedUrl, tour, embedUrl, tour]);
} finally {
  Date.now = original;
}
console.log("Preview warm-up opt-in, current catalog, parallel visits and failure recovery passed.");
