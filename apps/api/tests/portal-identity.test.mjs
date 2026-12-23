import assert from "node:assert/strict";
import { test } from "node:test";
import { firebasePortalIdentity } from "../dist/firebase/portal-identity.js";

test("portal identity requires App Check, fresh verified email and configured MFA", async () => {
  const now = Math.floor(Date.now() / 1000);
  let decoded = {
    uid: "fictional-person",
    iss: "https://securetoken.google.com/demo-portal",
    email: "jamie@meadow.example",
    email_verified: true,
    auth_time: now,
    firebase: { tenant: "fictional-identity-tenant" },
  };
  let user = {
    email: decoded.email,
    emailVerified: true,
    disabled: false,
    tokensValidAfterTime: new Date((now - 10) * 1000).toUTCString(),
    multiFactor: { enrolledFactors: [] },
  };
  const auth = {
    verifyIdToken: async (_token, checkRevoked) => {
      assert.equal(checkRevoked, true);
      return decoded;
    },
    getUser: async () => user,
  };
  const appCheck = {
    verifyToken: async (token) => {
      if (token !== "valid-check") throw Error("invalid");
    },
  };
  const identity = firebasePortalIdentity(auth, appCheck, true);
  await assert.rejects(identity.verify("id-token"), { status: 401 });
  await assert.rejects(identity.verify("id-token", "invalid"), { status: 401 });
  await assert.rejects(identity.verify("id-token", "valid-check"), {
    code: "mfa_enrollment_required",
  });
  user.multiFactor.enrolledFactors = [{ factorId: "totp" }];
  await assert.rejects(identity.verify("id-token", "valid-check"), {
    code: "mfa_required",
  });
  decoded.firebase.sign_in_second_factor = "totp";
  const principal = await identity.verify("id-token", "valid-check");
  assert.equal(principal.issuer, decoded.iss + "/fictional-identity-tenant");
  await identity.active(principal);
  for (const change of [
    { email_verified: false },
    { email: undefined },
    { auth_time: now - 301 },
    // A minute is allowed. The clock moves on while this runs.
    { auth_time: now + 65 },
  ]) {
    const previous = decoded;
    decoded = { ...decoded, ...change };
    await assert.rejects(identity.verify("id-token", "valid-check"), {
      status: 401,
    });
    decoded = previous;
  }
  for (const change of [
    { disabled: true },
    { emailVerified: false },
    { email: "someone-else@meadow.example" },
    { tokensValidAfterTime: new Date((now + 1) * 1000).toUTCString() },
  ]) {
    const previous = user;
    user = { ...user, ...change };
    await assert.rejects(identity.active(principal), { status: 401 });
    user = previous;
  }
  await assert.rejects(identity.active({ ...principal, secondFactor: false }), {
    status: 401,
  });
});
