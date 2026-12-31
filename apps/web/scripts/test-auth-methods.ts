import assert from "node:assert/strict";
import { runtimeSmsSignin, documentSmsSignin, internationalPhone, phoneSetupRequested, shownPhone } from "../src/lib/auth-methods";
assert.equal(runtimeSmsSignin({}), false);
assert.equal(runtimeSmsSignin({ AMS_SMS_SIGNIN: "1" }), true);
for (const flag of ["1", "true", "yes", "required"]) assert.equal(runtimeSmsSignin({ AMS_SMS_SIGNIN: "1", AMS_REQUIRE_MFA: flag }), false);
assert.equal(runtimeSmsSignin({ AMS_SMS_SIGNIN: "false" }), false);
assert.equal(runtimeSmsSignin({ AMS_SMS_SIGNIN: "1", AMS_AUTH_TENANT_ID: "demo-tenant" }), false);
assert.equal(runtimeSmsSignin({ AMS_SMS_SIGNIN: "1", AMS_AUTH_TENANT_ID: "  " }), true);
assert.equal(documentSmsSignin(undefined), false);
for (const typed of [
  "2025550123", "(202) 555-0123", "202.555.0123", "1 202 555 0123", "+1 (202) 555-0123",
  // As copied from a contact: invisible marks, a space that keeps its line, another dash.
  "\u202a+1\u00a0(202)\u00a0555\u20110123\u202c",
]) assert.equal(internationalPhone(typed), "+12025550123", typed);
// Another country's number needs its code.
assert.equal(internationalPhone("+44 20 7946 0018"), "+442079460018");
for (const typed of [
  "", "555 0123", "202 555 012", "202 555 01234", "+1 202 555 012", "0202 555 012", "1234567890", "020 7946 0018",
  "+0123456789", "+1", "+12025550123, +12025550124", "2025550123 x4", "https://example.org",
]) assert.throws(() => internationalPhone(typed), /^Error: Enter your 10-digit mobile number\. Outside the U\.S\. and Canada, start with \+/, typed);
assert.equal(shownPhone("+12025550123"), "+1 (202) 555-0123");
assert.equal(shownPhone("+442079460018"), "+442079460018");
assert.equal(phoneSetupRequested("https://ams.fixture.example/sign-in/finish?phone=add"), true);
const destination = encodeURIComponent("https://ams.fixture.example/sign-in/finish?phone=add");
assert.equal(phoneSetupRequested(`https://ams.fixture.example/sign-in/finish?continueUrl=${destination}`), true);
assert.equal(phoneSetupRequested("https://ams.fixture.example/sign-in/finish?continueUrl=https%3A%2F%2Fother.example%2Fsign-in%2Ffinish%3Fphone%3Dadd"), false);
assert.equal(phoneSetupRequested("https://ams.fixture.example/sign-in/finish"), false);
console.log("SMS policy, phone formatting and email-link setup destination checks passed.");
