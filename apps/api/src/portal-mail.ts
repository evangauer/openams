import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import nodemailer from "nodemailer";
import { z } from "zod";
import type { PortalBrand } from "@openams/contracts";
import { escapeHtml } from "./firebase/mail-layout.js";
import { mailSafeName } from "./firebase/invitation-mail.js";

export type PortalMailKind =
  | "invitation"
  | "sign_in"
  | "client_update"
  | "team_update";
export type PortalMailMessage = {
  id: string;
  to: string;
  brand: PortalBrand;
  kind: PortalMailKind;
  link: string;
};
export type PortalMailer = (message: PortalMailMessage) => Promise<void>;
export class PortalMailFailure extends Error {
  constructor(public outcome: "retry" | "failed" | "uncertain") {
    super("Portal mail was not confirmed.");
  }
}
export const portalMailHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** A capability awaiting delivery is encrypted, with the agency and grant as AAD. */
export function portalMailSecrets(encoded: string) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded))
    throw new Error(
      "AMS_PORTAL_OUTBOX_KEY must be a base64-encoded 32-byte key.",
    );
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("Invalid portal outbox key.");
  return {
    seal(value: string, purpose: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(purpose));
      const bytes = Buffer.concat([
        cipher.update(value, "utf8"),
        cipher.final(),
      ]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64");
    },
    open(value: string, purpose: string) {
      const bytes = Buffer.from(value, "base64");
      if (bytes.length < 29 || bytes.length > 4096)
        throw new Error("Invalid sealed mail.");
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        bytes.subarray(0, 12),
      );
      decipher.setAuthTag(bytes.subarray(12, 28));
      decipher.setAAD(Buffer.from(purpose));
      return Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}

/** No policy numbers, request titles, message bodies, or client names enter mail. */
export function portalMailContent(message: PortalMailMessage) {
  const agency = mailSafeName(message.brand.name);
  const invitation = message.kind === "invitation";
  const signIn = message.kind === "sign_in";
  const team = message.kind === "team_update";
  const subject = invitation
    ? `Your invitation from ${agency}`
    : signIn
      ? `Sign in to ${agency}`
      : `A portal update from ${agency}`;
  const heading = invitation
    ? "Your client portal is ready"
    : signIn
      ? "Your secure sign-in link"
      : team
        ? "A client needs your team"
        : "Your agency has an update";
  const paragraph = invitation
    ? "Your agency invited this email address to its client portal. Open the invitation and verify your email to accept. The invitation expires in 24 hours."
    : signIn
      ? "Use this one-time link to sign in. If you did not request it, ignore this message."
      : team
        ? "Open your service inbox to review a client request."
        : "Sign in to your client portal to read the update securely.";
  const label = invitation
    ? "Accept invitation"
    : signIn
      ? "Sign in securely"
      : team
        ? "Open service inbox"
        : "Open client portal";
  const color = {
    saffron: "#806500",
    ocean: "#1b5682",
    forest: "#276346",
    plum: "#704268",
  }[message.brand.accent];
  const e = escapeHtml;
  const footer =
    "This message does not change coverage, report a claim to a carrier, or confirm a payment. Replies go to your agency's support address.";
  return {
    subject,
    text: [
      agency,
      "",
      heading,
      "",
      paragraph,
      "",
      message.link,
      "",
      footer,
      `Support: ${message.brand.supportEmail}`,
      `Privacy: ${message.brand.privacyUrl}`,
    ].join("\n"),
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head><body style="margin:0;background:#f6f5f1;font-family:Arial,sans-serif;color:#16181d"><table role="presentation" width="100%"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" style="max-width:560px;background:#fff;border-radius:16px;border-top:6px solid ${color}"><tr><td style="padding:32px"><p style="font-size:18px;font-weight:bold;color:${color}">${e(agency)}</p><h1 style="font-size:27px;line-height:1.2">${e(heading)}</h1><p style="font-size:16px;line-height:1.6">${e(paragraph)}</p><p style="padding:12px 0"><a href="${e(message.link)}" style="display:inline-block;background:${color};color:white;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:bold">${e(label)}</a></p><p style="font-size:12px;line-height:1.6;color:#5b6170">${e(footer)}</p><p style="font-size:13px"><a href="mailto:${e(message.brand.supportEmail)}">Contact your team</a> · <a href="${e(message.brand.privacyUrl)}">Privacy</a> · <a href="${e(message.brand.termsUrl)}">Terms</a></p></td></tr></table></td></tr></table></body></html>`,
  };
}

/** SMTP acceptance is not inbox delivery. Uncertain acceptance is never auto-retried. */
export function portalMailFromEnv(env: NodeJS.ProcessEnv) {
  if (env.AMS_PORTAL_MAIL_ENABLED !== "1") return undefined;
  let url: URL;
  try {
    url = new URL(env.AMS_SMTP_URL || "");
  } catch {
    throw new Error("Portal mail requires a valid SMTP URL.");
  }
  if (
    !["smtp:", "smtps:"].includes(url.protocol) ||
    url.search ||
    url.hash ||
    !url.hostname
  )
    throw new Error(
      "Portal mail requires a configured SMTP transport without URL options.",
    );
  const configuredFrom = (env.AMS_MAIL_FROM || "").trim();
  if (/[\r\n]/.test(configuredFrom)) throw new Error("Invalid mail sender.");
  const from = z
    .email()
    .parse(configuredFrom.match(/^[^<>]*<([^<>]+)>$/)?.[1] || configuredFrom);
  const secrets = portalMailSecrets(env.AMS_PORTAL_OUTBOX_KEY || "");
  const transport = nodemailer.createTransport({
    host: url.hostname,
    port: Number(url.port || (url.protocol === "smtps:" ? 465 : 587)),
    secure: url.protocol === "smtps:",
    requireTLS: true,
    auth: url.username
      ? {
          user: decodeURIComponent(url.username),
          pass: decodeURIComponent(url.password),
        }
      : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    logger: false,
    debug: false,
  });
  const send: PortalMailer = async (message) => {
    try {
      const info = await transport.sendMail({
        from: { name: mailSafeName(message.brand.name), address: from },
        replyTo: message.brand.supportEmail,
        to: message.to,
        messageId: `<portal-${portalMailHash(message.id)}@${from.split("@")[1]}>`,
        ...portalMailContent(message),
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      if (
        !info.accepted?.some(
          (address) =>
            String(address).toLowerCase() === message.to.toLowerCase(),
        )
      )
        throw new PortalMailFailure("failed");
    } catch (error) {
      if (error instanceof PortalMailFailure) throw error;
      const failure = error as { responseCode?: number; command?: string };
      // A definite SMTP rejection is safe to retry; a broken connection after DATA
      // may already have been accepted and needs human reconciliation.
      if (
        failure.responseCode &&
        failure.responseCode >= 400 &&
        failure.responseCode < 600
      )
        throw new PortalMailFailure(
          failure.responseCode < 500 || failure.responseCode === 503
            ? "retry"
            : "failed",
        );
      throw new PortalMailFailure(
        ["CONN", "EHLO", "HELO", "STARTTLS", "AUTH"].includes(
          failure.command || "",
        )
          ? "retry"
          : "uncertain",
      );
    }
  };
  const dailyLimit = z.coerce
    .number()
    .int()
    .min(1)
    .max(10000)
    .parse(env.AMS_PORTAL_MAIL_DAILY_LIMIT || "1000");
  return { send, secrets, dailyLimit };
}

export function portalSignInLink(
  generated: string,
  origin: string,
  site: string,
  invitation?: string,
) {
  const source = new URL(generated).searchParams;
  if (
    source.get("mode") !== "signIn" ||
    !source.get("apiKey") ||
    !source.get("oobCode")
  )
    throw new Error("Invalid provider sign-in link.");
  const target = new URL(`/portal/${site}`, origin);
  for (const key of ["mode", "apiKey", "oobCode", "tenantId", "lang"]) {
    const value = source.get(key);
    if (value) target.searchParams.set(key, value);
  }
  if (invitation)
    target.hash = new URLSearchParams({ invite: invitation }).toString();
  return target.toString();
}
