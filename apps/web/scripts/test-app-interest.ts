import assert from "node:assert/strict";
import { interestShareNote, receiveInterestMessage } from "../src/features/agency/app-interest";

// A connected app's interest page asks the workspace who is interested (docs/connected-apps.md).
const origin = "https://interest.example";
const posted: { message: unknown; target: string }[] = [];
const frame = { postMessage: (message: unknown, target: string) => posted.push({ message, target }) } as unknown as Window;
const calls: { url: string; init?: RequestInit }[] = [];
let answer: Response = Response.json({ token: "sample-token", expiresAt: "2030-01-01T00:00:00.000Z" });
const request = (async (url: string, init?: RequestInit) => {
  calls.push({ url, init });
  return answer;
}) as typeof fetch;
let closed = 0;
const receive = (data: unknown, from: { source?: Window | null; origin?: string } = {}, signal = new AbortController().signal) =>
  receiveInterestMessage(
    { data, source: from.source === undefined ? frame : from.source, origin: from.origin ?? origin } as MessageEvent,
    { source: frame, app: { id: "sample-app" }, origin, signal, close: () => { closed += 1; }, request },
  );

assert.equal(interestShareNote("Sample app"), "Shares your name, email, agency and role with Sample app.");

await receive({ openams: 1, type: "interest.request", requestId: "r-1" });
assert.deepEqual(calls.map(call => [call.url, call.init?.method]), [["/api/apps/sample-app/interest", "POST"]]);
assert.deepEqual(posted, [{
  message: { openams: 1, type: "interest.response", requestId: "r-1", token: "sample-token", expiresAt: "2030-01-01T00:00:00.000Z" },
  target: origin,
}]);

// Refused: the page hears that it failed, never why.
answer = new Response("{}", { status: 403 });
await receive({ openams: 1, type: "interest.request", requestId: "r-2" });
assert.deepEqual(posted.at(-1), {
  message: { openams: 1, type: "interest.response", requestId: "r-2", error: "Unable to share your details right now." }, target: origin,
});

// Ignored: another origin, another window, not an OpenAMS message, a bad request ID, an unknown type.
const before = calls.length;
await receive({ openams: 1, type: "interest.request", requestId: "r-3" }, { origin: "https://elsewhere.example" });
await receive({ openams: 1, type: "interest.request", requestId: "r-3" }, { source: {} as Window });
await receive({ openams: 1, type: "interest.request", requestId: "r-3" }, { source: null });
await receive({ type: "interest.request", requestId: "r-3" });
await receive({ openams: 1, type: "interest.request", requestId: "not ok!" });
await receive({ openams: 1, type: "interest.request" });
await receive({ openams: 1, type: "token.request", requestId: "r-3" });
await receive("interest.request");
assert.equal(calls.length, before);

// The page may close its pop-up, but only from its own frame and origin.
await receive({ openams: 1, type: "close" }, { origin: "https://elsewhere.example" });
assert.equal(closed, 0);
await receive({ openams: 1, type: "close" });
assert.equal(closed, 1);

// Nothing is sent once the pop-up has closed.
const controller = new AbortController();
const sent = posted.length;
answer = Response.json({ token: "late", expiresAt: "2030-01-01T00:00:00.000Z" });
const pending = receive({ openams: 1, type: "interest.request", requestId: "r-4" }, {}, controller.signal);
controller.abort();
await pending;
assert.equal(posted.length, sent);

console.log("App interest: request, refusal, ignored messages, close and abort pass.");
