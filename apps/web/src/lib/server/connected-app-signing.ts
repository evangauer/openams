import type { ConnectedAppCoreAccess } from "@openams/contracts/connected-apps";
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";

export function connectedAppSigner(pem: string | undefined) {
  if (!pem) throw new Error("Connected apps require AMS_APPS_SIGNING_KEY.");
  const key = createPrivateKey({ key: pem, format: "pem" });
  const expectedHeader = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
  if (pem.trim().split(/\r?\n/, 1)[0] !== expectedHeader)
    throw new Error("Connected apps require AMS_APPS_SIGNING_KEY as a PKCS#8 PEM.");
  const { kty, crv, x, y } = createPublicKey(key).export({ format: "jwk" });
  if (kty !== "EC" || crv !== "P-256" || !x || !y)
    throw new Error("Connected apps require an EC P-256 signing key.");
  const kid = createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("base64url");
  const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signed = (claims: object, now: number) => {
    const iat = Math.floor(now / 1000);
    const exp = iat + 60;
    const input = [
      encoded({ alg: "ES256", typ: "JWT", kid }),
      encoded({ ...claims, iat, exp, jti: randomBytes(16).toString("base64url") }),
    ].join(".");
    const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });
    return { token: `${input}.${signature.toString("base64url")}`, expiresAt: new Date(exp * 1000).toISOString() };
  };
  return {
    jwk: { kty, crv, x, y, kid, alg: "ES256", use: "sig" },
    /**
     * Who is interested in an app they can't open, for its interest page. `purpose` marks it,
     * it carries no access or grant, and its audience is the interest page's origin.
     */
    issueInterest(claims: {
      iss: string; aud: string; app: string; sub: string; agency: string;
      agency_name: string; role: string; email: string; name?: string;
    }, now = Date.now()) {
      return signed({ ...claims, purpose: "interest" }, now);
    },
    issue(claims: {
      iss: string; aud: string; app: string; sub: string; agency: string;
      agency_name: string; role: string; email: string; name?: string;
      access: "active" | "read_only";
      core_access?: ConnectedAppCoreAccess;
      authorization_grant?: string;
    }, now = Date.now()) {
      return signed(claims, now);
    },
  };
}
