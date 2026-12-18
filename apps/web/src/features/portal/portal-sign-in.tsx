"use client";
import { useEffect, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import type { PortalBrand } from "@openams/contracts";
import {
  completeSignIn,
  isSignInLink,
  sendPortalSignInLink,
  signInErrorMessage,
  type SignInStep,
} from "@/lib/firebase-client";

export function PortalSignIn({
  brand,
  onDone,
}: {
  brand: PortalBrand;
  onDone: () => Promise<unknown>;
}) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [finishing, setFinishing] = useState(false);
  const [step, setStep] = useState<SignInStep | null>(null);
  const [code, setCode] = useState("");
  const href = useRef("");
  const invitation = useRef<string | undefined>(undefined);
  const key = `portal.signIn.${brand.site}`;
  useEffect(() => {
    if (href.current) return;
    href.current = window.location.href;
    const value = new URLSearchParams(window.location.hash.slice(1)).get(
      "invite",
    );
    invitation.current =
      value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
    setFinishing(isSignInLink(href.current));
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "{}") as {
        email?: string;
        invitation?: string;
      };
      setEmail(saved.email || "");
      invitation.current ||= saved.invitation;
      if (invitation.current)
        sessionStorage.setItem(
          key,
          JSON.stringify({ ...saved, invitation: invitation.current }),
        );
    } catch {
      /* Cross-device links ask for the email again. */
    }
    // Codes and invitations are needed only in memory during the current sign-in.
    window.history.replaceState(null, "", `/portal/${brand.site}`);
  }, [brand.site, key]);
  async function accept(next: SignInStep) {
    if (next.kind === "done") {
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* optional storage */
      }
      invitation.current = undefined;
      await onDone();
    } else if (next.kind === "again" || next.kind === "email-again") {
      setFinishing(false);
      setStep(null);
      setError("Request a fresh email link to finish signing in.");
    } else {
      setStep(next);
      setCode("");
    }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (step?.kind === "code" || step?.kind === "enroll")
        await accept(await step.submit(code));
      else if (finishing)
        await accept(
          await completeSignIn(email, href.current, {
            endpoint: `/api/portal/${brand.site}/session`,
            invitation: invitation.current,
            issuer: brand.name,
          }),
        );
      else {
        await sendPortalSignInLink(email, brand.site, invitation.current);
        try {
          sessionStorage.setItem(
            key,
            JSON.stringify({ email, invitation: invitation.current }),
          );
        } catch {
          /* optional storage */
        }
        setSent(true);
      }
    } catch (e) {
      setError(signInErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const qr =
    step?.kind === "enroll"
      ? (() => {
          const image = qrcode(0, "M");
          image.addData(step.otpauthUrl);
          image.make();
          return image.createDataURL(4, 4);
        })()
      : null;
  return (
    <form className="cp-sign-in-form" onSubmit={(event) => void submit(event)}>
      {step?.kind === "enroll" && (
        <div className="cp-mfa-setup">
          <p>
            Add this account to your authenticator app, then enter its six-digit
            code.
          </p>
          {qr && (
            <img
              src={qr}
              width={192}
              height={192}
              alt="Authenticator setup QR code"
            />
          )}
          <code>{step.secretKey}</code>
          <a href={step.otpauthUrl}>Open your authenticator app</a>
        </div>
      )}
      {step?.kind === "code" || step?.kind === "enroll" ? (
        <label>
          Authenticator code
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,8}"
            required
          />
        </label>
      ) : (
        <label>
          Email address
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            maxLength={254}
            required
          />
        </label>
      )}
      {error && (
        <p className="cp-error" role="alert">
          {error}
        </p>
      )}
      {sent && (
        <p className="cp-notice" role="status">
          If you have access, check your inbox for a sign-in link. For your first
          sign-in, request the link from your current invitation.
        </p>
      )}
      <button className="cp-button cp-primary" disabled={busy}>
        {busy
          ? "One moment…"
          : finishing || step
            ? "Continue securely"
            : sent
              ? "Send another link"
              : "Email me a sign-in link"}
      </button>
      <small>
        Use the email address your agency invited. A sign-in link alone does not
        grant access to an account.
      </small>
    </form>
  );
}
