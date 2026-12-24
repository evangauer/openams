import nodemailer from "nodemailer";
import { z } from "zod";

export const feedbackInput = z.object({
  recipient: z.email(),
  message: z.string().trim().min(3).max(32000),
}).strict();

export function productFeedbackFromEnv(env: NodeJS.ProcessEnv) {
  const destination = env.AMS_PRODUCT_FEEDBACK_TO?.trim();
  if (!destination) return undefined;
  const recipient = z.email().parse(destination);
  const url = env.AMS_SMTP_URL?.trim();
  const from = env.AMS_MAIL_FROM?.trim();
  if (!url || !/^smtps?:\/\//i.test(url) || !from || /[\r\n]/.test(from))
    throw new Error("Product feedback requires AMS_SMTP_URL and AMS_MAIL_FROM.");
  const transport = nodemailer.createTransport(url);
  return {
    recipient,
    async send(message: string) {
      const result = await transport.sendMail({
        from, to: recipient, subject: "OpenAMS product suggestion",
        text: message, disableFileAccess: true, disableUrlAccess: true,
      });
      if (!result.accepted.some((address) =>
        String(address).toLowerCase() === recipient.toLowerCase()))
        throw new Error("Mail acceptance unconfirmed.");
    },
  };
}
