import { z } from "zod";
import {
  createMailboxClient,
  MailboxProviderError,
  type MailboxProvider,
} from "./mailbox-providers.js";

/**
 * accepted: the provider took the message for delivery. refused: it answered that
 * it did not. unknown: no usable answer, so the message may or may not have gone.
 * Only "refused" makes it safe to send again without a person checking.
 */
export type SendResult =
  | { outcome: "accepted"; messageId: string | null }
  | { outcome: "refused"; code: string; message: string }
  | { outcome: "unknown" };
export interface MailSendClient {
  identity(): Promise<{ address: string; remoteId: string }>;
  send(message: Buffer): Promise<SendResult>;
}
/** Largest complete message each provider takes in one request. */
export const SEND_LIMIT: Record<MailboxProvider, number> = {
  gmail: 20 * 1024 * 1024,
  // Microsoft Graph limits a request to 4 MB, and the message travels as base64.
  microsoft365: 3_000_000,
};
const googleUser = z.object({
  sub: z.string().min(1).max(255),
  email: z.string().email().max(320),
  email_verified: z.literal(true),
});
const refused = (code: string, message: string): SendResult => ({
  outcome: "refused",
  code,
  message,
});
const target = {
  gmail:
    "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media",
  microsoft365: "https://graph.microsoft.com/v1.0/me/sendMail",
};

export function createMailSendClient(
  provider: MailboxProvider,
  accessToken: string,
  options: { fetcher?: typeof fetch; signal?: AbortSignal } = {},
): MailSendClient {
  const fetcher = options.fetcher ?? fetch;
  // Shares the reader's token checks. For Microsoft it also reads the profile.
  const mailbox = createMailboxClient(provider, accessToken, options);
  const init = (timeout: number) => ({
    redirect: "error" as const,
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout)])
      : AbortSignal.timeout(timeout),
  });
  return {
    async identity() {
      if (provider === "microsoft365") return mailbox.identity();
      // The send permission cannot read a Gmail profile; ask Google's sign-in service.
      try {
        const response = await fetcher(
          "https://openidconnect.googleapis.com/v1/userinfo",
          {
            headers: { Authorization: `Bearer ${accessToken}` },
            ...init(15_000),
          },
        );
        if (!response.ok) throw new Error();
        const user = googleUser.parse(await response.json());
        return { address: user.email, remoteId: user.sub };
      } catch {
        throw new MailboxProviderError(
          "mailbox_identity_unavailable",
          "Google did not confirm which mailbox was authorized. Connect it again.",
        );
      }
    },
    async send(message) {
      let response: Response;
      try {
        response = await fetcher(target[provider], {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type":
              provider === "gmail" ? "message/rfc822" : "text/plain",
          },
          body:
            provider === "gmail"
              ? new Uint8Array(message)
              : message.toString("base64"),
          ...init(30_000),
        });
      } catch {
        // The request may have arrived before the connection failed.
        return { outcome: "unknown" };
      }
      if (response.ok) {
        if (provider === "microsoft365") return { outcome: "accepted", messageId: null };
        const id = z
          .object({ id: z.string().min(1).max(2048) })
          .safeParse(await response.json().catch(() => null));
        return { outcome: "accepted", messageId: id.success ? id.data.id : null };
      }
      // Provider bodies are never logged or shown: they can repeat message content.
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || response.status === 403)
        return refused(
          "mailbox_reconnect_required",
          "Your mailbox provider refused to send this. It was not sent. Reconnect your mailbox, or ask its administrator whether sending is allowed.",
        );
      if (response.status === 429)
        return refused(
          "mailbox_throttled",
          "Your mailbox provider is limiting how much you can send right now. This was not sent. Try again later.",
        );
      if (response.status === 413)
        return refused(
          "email_too_large",
          "Your mailbox provider refused this email because it is too large. It was not sent.",
        );
      if (response.status === 400 || response.status === 404)
        return refused(
          "email_refused",
          "Your mailbox provider refused this email. It was not sent. Check the recipients and attachments.",
        );
      return { outcome: "unknown" };
    },
  };
}
