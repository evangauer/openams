// Check the order of email-link redemption and browser verification without
// contacting the identity service or ever receiving a real sign-in link.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const mocks = new Map([
  ["firebase/app", "export const getApps = () => [{}], initializeApp = () => ({});"],
  ["firebase/app-check", `
    export class ReCaptchaEnterpriseProvider {}
    export function initializeAppCheck() { return {}; }
    export async function getToken() {
      globalThis.events.push("verify");
      if (globalThis.blocked) throw new Error("private provider error");
      return {token: "fixture"};
    }
  `],
  ["firebase/auth", `
    export * from "${import.meta.resolve("firebase/auth")}";
    export function initializeAuth() { return {}; }
    export async function signOut() {}
    export async function signInWithEmailLink() {
      globalThis.events.push("redeem");
      return {user: {getIdToken: async () => "fixture"}};
    }
  `],
]);
registerHooks({
  resolve(specifier, context, next) {
    const source = mocks.get(specifier);
    return source ? { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) } : next(specifier, context);
  },
});
Object.assign(process.env, {
  NEXT_PUBLIC_FIREBASE_API_KEY: "fixture",
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "auth.example",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "fixture",
  NEXT_PUBLIC_FIREBASE_APP_ID: "fixture",
  NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY: "fixture",
  NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: "",
});
const state = Object.assign(globalThis, { events: [] as string[], blocked: true });
globalThis.fetch = async (url, init) => {
  assert.equal(url, "/api/auth/session");
  assert.equal(new Headers(init?.headers).get("X-Firebase-AppCheck"), "fixture");
  state.events.push("session");
  return new Response("{}");
};
const { completeSignIn, signInErrorMessage } = await import("../src/lib/firebase-client");
const finish = () => completeSignIn("owner@example.test", "https://ams.example/sign-in/finish");
await assert.rejects(finish(), (error) => {
  assert.match(signInErrorMessage(error), /try the same link/);
  assert.doesNotMatch(signInErrorMessage(error), /private provider/);
  return true;
});
assert.deepEqual(state.events, ["verify"]);
state.blocked = false;
assert.deepEqual(await finish(), { kind: "done" });
assert.deepEqual(state.events, ["verify", "verify", "redeem", "verify", "session"]);
console.log("A blocked browser can retry before the email code is redeemed.");
