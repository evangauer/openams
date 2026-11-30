import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  portalMailContent,
  portalMailFromEnv,
  portalMailSecrets,
  portalSignInLink,
} from "../dist/portal-mail.js";

const brand = {
  name: "Meadow <script> unsafe.example/path",
  accent: "forest",
  supportEmail: "help@meadow.example",
  privacyUrl: "https://meadow.example/privacy",
  termsUrl: "https://meadow.example/terms",
};
test("portal mail escapes agency values and carries no account or message details", () => {
  for (const kind of [
    "invitation",
    "sign_in",
    "client_update",
    "team_update",
  ]) {
    const content = portalMailContent({
      id: "fixture",
      to: "client@example.test",
      brand,
      kind,
      link: "https://portal.example/portal/meadow#invite=example&second=one",
    });
    assert.ok(!content.html.includes("<script>"));
    assert.ok(!content.subject.includes("unsafe.example"));
    assert.ok(!content.html.includes("OpenAMS"));
    assert.match(content.html, /invite=example&(?:amp|#38);second=one/);
    assert.ok(content.text.includes("does not change coverage"));
  }
});
test("queued invitation capabilities are encrypted and bound to their agency and grant", () => {
  const secrets = portalMailSecrets(randomBytes(32).toString("base64"));
  const token = randomBytes(32).toString("base64url");
  const sealed = secrets.seal(token, "agency/grant");
  assert.ok(!sealed.includes(token));
  assert.equal(secrets.open(sealed, "agency/grant"), token);
  assert.throws(() => secrets.open(sealed, "another/grant"));
  assert.throws(() =>
    portalMailSecrets(randomBytes(32).toString("base64")).open(
      sealed,
      "agency/grant",
    ),
  );
  const tampered = Buffer.from(sealed, "base64");
  tampered[30] ^= 1;
  assert.throws(() =>
    secrets.open(tampered.toString("base64"), "agency/grant"),
  );
  assert.throws(() => portalMailSecrets("not-a-key"));
});
test("mail is default-off and invalid configuration does not disclose credentials", () => {
  assert.equal(portalMailFromEnv({}), undefined);
  assert.throws(
    () =>
      portalMailFromEnv({
        AMS_PORTAL_MAIL_ENABLED: "1",
        AMS_SMTP_URL: "a-private-fixture-value",
      }),
    (error) => !error.message.includes("a-private-fixture-value"),
  );
  assert.throws(() =>
    portalMailFromEnv({
      AMS_PORTAL_MAIL_ENABLED: "1",
      AMS_SMTP_URL: "https://smtp.example",
    }),
  );
});
test("branded sign-in preserves the provider proof and returns only to the agency path", () => {
  const link = portalSignInLink(
    "https://auth.example/action?mode=signIn&apiKey=fake&oobCode=one-time&tenantId=tenant",
    "https://portal.example",
    "meadow",
    "invitation",
  );
  const url = new URL(link);
  assert.equal(url.pathname, "/portal/meadow");
  assert.equal(url.searchParams.get("tenantId"), "tenant");
  assert.equal(url.hash, "#invite=invitation");
  assert.throws(() =>
    portalSignInLink(
      "https://auth.example/action?mode=resetPassword",
      "https://portal.example",
      "meadow",
    ),
  );
});
