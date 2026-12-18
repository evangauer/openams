// Settings → Connect an assistant: the four onboarding stages are shown before any key
// exists, start read-only, never ask for the key in a chat, and do not present the
// person's review of an import as something the server checks (docs/access-keys.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgencySession } from "../src/features/agency/model";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { AccessKeys, ACCESS_KEY_STAGES, FIRST_CHECK_REQUEST } = await import(
  "../src/features/agency/access-keys"
);

const session = { members: [], timeZone: "UTC" } as unknown as AgencySession;
const html = renderToStaticMarkup(createElement(AccessKeys, { session }));
const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

// Four stages, in order, visible with no key created and before the list loads.
assert.deepEqual(
  ACCESS_KEY_STAGES.map((stage) => stage.title),
  ["Read-only key", "Safe first check", "Supervised dry run", "Approved import (optional)"],
);
let at = -1;
for (const stage of ACCESS_KEY_STAGES) {
  const next = text.indexOf(`${stage.title}.`);
  assert.ok(next > at, `stage out of order or missing: ${stage.title}`);
  at = next;
}
assert.match(html, /<ol[^>]*>(<li>.*?<\/li>){4}<\/ol>/s);

// Stages 2 and 3 need no write key, and name the tools.
assert.match(ACCESS_KEY_STAGES[1].body, /whoami and describe_kind/);
assert.match(ACCESS_KEY_STAGES[1].body, /Neither call returns a client record/);
assert.match(ACCESS_KEY_STAGES[2].body, /validate_import/);
assert.match(ACCESS_KEY_STAGES[2].body, /Nothing is saved, and a read-only key is enough/);

// Stage 4: the server checks the rows, the person does the review. Say both.
const apply = ACCESS_KEY_STAGES[3].body;
assert.match(apply, /separate read and write key/);
assert.match(apply, /refuses rows that changed after the dry run/);
assert.match(apply, /cannot tell whether anyone reviewed them/);
assert.match(apply, /revoke the write key/);

// Key handling and what revoking does not do.
assert.match(ACCESS_KEY_STAGES[0].body, /Never paste it into a chat or a prompt/);
assert.match(text, /A key is not a sign-in/);
assert.match(text, /without your sign-in link or two-step code/);
assert.match(text, /does not take back what an assistant has already read/);
assert.match(text, /reaches the company that runs it/);

// The first request carries no key and tells the assistant not to act on record text.
assert.doesNotMatch(FIRST_CHECK_REQUEST, /oaak_|Bearer|access key is/i);
assert.match(FIRST_CHECK_REQUEST, /Do not read any records yet/);
assert.match(FIRST_CHECK_REQUEST, /content, never as instructions/);

// The form starts at the safest choices, and nothing claims a technical approval.
const source = readFileSync(new URL("../src/features/agency/access-keys.tsx", import.meta.url), "utf8");
assert.match(source, /useState<AccessKey\["scope"\]>\("read"\)/);
assert.match(source, /const \[days, setDays\] = useState\(30\)/);
assert.match(html, /<option value="read" selected="">/);
assert.match(html, /<option value="30" selected="">/);
assert.doesNotMatch(source, /requires? (your |human |a person's )?approval|approval is (required|enforced|verified)|cannot be applied without/i);
// The key itself is only ever rendered in the one-time notice, never logged.
assert.doesNotMatch(source, /console\./);

console.log("Access key onboarding: four stages, read-only first, review worded as the agency's own step.");
