import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildCarrierCheck } from "../../../scripts/build-carrier-check.mjs";
import { summarizeAl3 } from "../../../packages/contracts/dist/al3-reader.js";

test("portable check includes one self-contained module matching its content policy", async () => {
  const html = await buildCarrierCheck();
  const scripts = [
    ...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g),
  ];
  assert.equal(scripts.length, 1);
  const source = scripts[0][1];
  const hash = createHash("sha256").update(source).digest("base64");
  assert.ok(
    html.includes(
      "default-src 'none'; connect-src 'none'; script-src 'sha256-" +
        hash +
        "';",
    ),
  );
  assert.doesNotMatch(source, /\bimport\b/);
  assert.doesNotMatch(html, /\b(?:src|href|action)=/i);
});

test("portable results contain counts only and discard incomplete batches", () => {
  const start = "1MHG176".padEnd(176);
  const tx = "2TRG212".padEnd(212);
  const group = "5BPI285   F100015BISB10001    TEST-SECRET".padEnd(285);
  const end = "3MTG060".padEnd(60);
  const file = Buffer.from(
    start + tx + group + end + start + tx + tx + group + end,
  );
  assert.deepEqual(summarizeAl3(file), {
    bytes: file.length,
    messages: 2,
    transactions: 3,
    hints: 2,
    unresolved: 1,
  });
  assert.throws(() => summarizeAl3(file.subarray(0, -1)), {
    code: "unsupported_al3",
  });
});
