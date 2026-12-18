import { createHmac, createPrivateKey, hkdfSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { AmsRoleSchema } from "./index.js";

const lifetime = 300;
const documentId = z.string().regex(/^[^/]{1,128}$/).refine((id) => id !== "." && id !== "..");
const subject = z.object({
  app: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
  user: documentId,
  agency: documentId,
  role: AmsRoleSchema,
});
const grant = subject.extend({ exp: z.number().int() }).strict();

// Derived from the key itself (its PKCS#8 bytes), not its PEM text, so processes that hold
// the same key formatted differently still agree.
const derived = new Map<string, Buffer>();
function grantKey(signingKey: string, issuer: string) {
  const cacheKey = `${issuer}\n${signingKey}`;
  let key = derived.get(cacheKey);
  if (!key) {
    const der = createPrivateKey(signingKey.replace(/\\n/g, "\n")).export({ type: "pkcs8", format: "der" });
    key = Buffer.from(hkdfSync("sha256", der, issuer, "openams:connected-app-authorization:v1", 32));
    if (derived.size > 8) derived.clear();
    derived.set(cacheKey, key);
  }
  return key;
}
function mac(payload: string, signingKey: string, issuer: string) {
  return createHmac("sha256", grantKey(signingKey, issuer)).update(payload).digest();
}

export function issueConnectedAppGrant(
  claims: z.infer<typeof subject>, signingKey: string, issuer: string, now = Date.now(),
) {
  const payload = Buffer.from(JSON.stringify({
    ...subject.parse(claims),
    exp: Math.floor(now / 1000) + lifetime,
  })).toString("base64url");
  return `${payload}.${mac(payload, signingKey, issuer).toString("base64url")}`;
}

export function readConnectedAppGrant(
  token: unknown, app: string, signingKey: string, issuer: string, now = Date.now(),
) {
  if (typeof token !== "string" || token.length > 640) return null;
  const parts = /^([\w-]+)\.([\w-]{43})$/.exec(token);
  if (!parts) return null;
  const sig = Buffer.from(parts[2]!, "base64url");
  if (sig.length !== 32 || !timingSafeEqual(sig, mac(parts[1]!, signingKey, issuer))) return null;
  try {
    const parsed = grant.safeParse(JSON.parse(Buffer.from(parts[1]!, "base64url").toString()));
    if (!parsed.success || parsed.data.app !== app) return null;
    const seconds = Math.floor(now / 1000);
    return parsed.data.exp > seconds && parsed.data.exp <= seconds + lifetime ? parsed.data : null;
  } catch {
    return null;
  }
}
