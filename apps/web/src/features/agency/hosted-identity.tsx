"use client";
// Hosted sign-in (AMS_AUTH_MODE=firebase): email link → server session cookie, then
// create an agency or accept an invitation, then the existing workspace.
import type { PreviewApp } from "@/lib/server/preview-pages";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowLeft, ArrowRight, KeyRound, Link2Off, Loader2, LogOut, Mail, MailCheck, ShieldCheck } from "lucide-react";
import qrcode from "qrcode-generator";
import {
  completeSignIn,
  type SignInStep,
  type PhoneChallenge,
  startTextSignIn,
  firebaseClientConfigured,
  isSignInLink,
  rememberedEmail,
  sendSignInLink,
  signInErrorCode,
  signInErrorMessage,
  usingAuthEmulator,
} from "@/lib/firebase-client";
import { AgencySwitcher, AgencyWorkspace, FreeAgencyWorkspace } from "./workspace";
import type { SignInApp } from "@/lib/server/sign-in-apps";
import { appIcon } from "./app-icon";
import { ACTIVATION_POLL_LIMIT, ACTIVATION_POLL_MS } from "./free-workspace-model";
import { signInHelp, suggestedAgencyName, timeZoneOptions } from "./agency-setup-model";
import {
  appEntryFor, appEntryOtherEmail, bindAppEntryTenant, captureAppEntry, clearAppEntry, entryApp,
  markAppLanded, markSignInCompleted, recoverAppEntry, rememberEntrySignInEmail, shareAppEntry, shouldEnterApp,
  waitingEntryApp, type AppEntry,
} from "./app-entry";
import { announceTenantChanged, setWorkspaceTenant, TENANT_CHANGED_KEY } from "./workspace-tenant";
import { effectiveApps, type ConnectedApp } from "@/lib/connected-apps";
import { documentSmsSignin, internationalPhone, phoneSetupRequested, shownPhone } from "@/lib/auth-methods";
import { ACCESS_REFUSED_EVENT } from "./model";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { human } from "./model";
import {
  hostedSignOut,
  identityRequest,
  type IdentityMe,
} from "./identity-model";
import { clearJoinLink, hasJoinLink, takeJoinLink, type JoinLink } from "./join-link";
import {
  CONTINUE_ACCESS_KEY,
  capText,
  clearSetupSuggestion,
  takeSetupSuggestion,
  type SetupSuggestion,
} from "./setup-suggestion";
import "./workspace.css";
import "./themes/portal.css";
import "./themes/brand.css";
import "./hosted-identity.css";

type EntryBrand = Pick<ConnectedApp, "label" | "icon" | "logo"> & { id?: string };

function ProductName({ app, dark = false }: { app: EntryBrand & Partial<SignInApp>; dark?: boolean }) {
  const Icon = appIcon(app);
  return <strong className="auth-product-name" data-lettering={app.lettering}>
    <span className="auth-mark" aria-hidden="true"><Icon size={36} /></span>
    <span style={app.lettering && !dark && app.accent ? { color: app.accent } : undefined}>
      {app.brandName ?? app.label}
    </span>
  </strong>;
}

function OpenAmsLogo({ dark = false }: { dark?: boolean }) {
  return <img className="auth-brand-lockup" alt="OpenAMS" width={146} height={30}
    src={dark ? "/brand/openams-lockup-horizontal-inverse.svg" : "/brand/openams-lockup-horizontal.svg"} />;
}

function SignInProducts({ apps, dark = false }: { apps: SignInApp[]; dark?: boolean }) {
  const product = (app: SignInApp) => (
    <li key={app.id}>
      <ProductName app={app} dark={dark} />
      <span>{app.summary}</span>
    </li>
  );
  return <ul className="auth-products">
    <li><OpenAmsLogo dark={dark} /><span>Agency management system</span></li>
    {apps.map(product)}
  </ul>;
}

function SignInPath({ app }: { app: EntryBrand & Partial<SignInApp> }) {
  return <div className="auth-path">
    <ProductName app={app} />
  </div>;
}

/**
 * The frame of every sign-in and onboarding step: the night side with a sundown scene
 * (brand/scenes, copied to public/brand/scenes) and the step itself on the canvas. On a
 * phone the night side becomes a band across the top. Text never sits on the scene.
 */
function Card({
  title,
  lead,
  icon,
  scene = "door",
  welcomeApps,
  entry,
  children,
}: {
  title: string;
  lead?: ReactNode;
  /** A small icon above the title, for steps that ask the person to do something. */
  icon?: ReactNode;
  /** "lost": the desert without its door, for a link that no longer works. */
  scene?: "door" | "lost";
  welcomeApps?: SignInApp[];
  entry?: EntryBrand;
  children?: ReactNode;
}) {
  return (
    <div className="auth-shell" data-scene={scene} data-welcome={welcomeApps ? "" : undefined} data-entry={entry ? "" : undefined}>
      <aside className="auth-night">
        <img className="auth-logo" src="/brand/openams-lockup-horizontal-inverse.svg" alt="OpenAMS" width={136} height={28} />
        <div className="auth-pitch">
          {welcomeApps ? (
            <>
              <p className="auth-pitch-title">One workspace<br />for <em>your agency.</em></p>
              {entry ? null : welcomeApps.length ? <SignInProducts apps={welcomeApps} dark /> :
                <p>Keep clients, policies and renewals together in your open-source agency management system.</p>}
            </>
          ) : scene === "lost" ? (
            <>
              <p className="auth-pitch-title">The door&apos;s still open.</p>
              <p>Sign-in links close after they&apos;re used. A new one takes a moment.</p>
            </>
          ) : (
            <>
              <p className="auth-pitch-title">Agency management you own.</p>
              <p>Your book. Your data. Software your team actually likes using.</p>
            </>
          )}
        </div>
        <div className="auth-scene" aria-hidden="true" />
      </aside>
      <main className="auth-panel">
        <div className="auth-form">
          {entry && <SignInPath app={welcomeApps?.find(app => app.id === entry.id) ?? entry} />}
          {icon && (
            <div className="auth-icon" aria-hidden="true">
              {icon}
            </div>
          )}
          <h1>{title}</h1>
          {lead && <p className="auth-lead">{lead}</p>}
          {children}
        </div>
        {!entry && (
          <footer className="auth-foot">
            {welcomeApps?.length ? <SignInProducts apps={welcomeApps} /> : null}
            <span>OpenAMS · Open-source agency management</span>
          </footer>
        )}
      </main>
    </div>
  );
}

/** Shown while the signed-in check runs, so a returning member doesn't see the sign-in frame flash. */
function Opening() {
  return (
    <div className="auth-opening" role="status">
      <Loader2 className="agency-spin" aria-hidden="true" />
      <span>Opening your agency…</span>
    </div>
  );
}

/** After a link is requested: what to do next, and a way to ask again. */
function CheckEmail({
  entry,
  welcomeApps,
  address,
  addPhone,
  onDifferentEmail,
}: {
  entry?: EntryBrand;
  welcomeApps?: SignInApp[];
  address: string;
  addPhone: boolean;
  onDifferentEmail: () => void;
}) {
  // Firebase limits how often one address can ask; waiting a little avoids that error.
  const [wait, setWait] = useState(30);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait((left) => left - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);
  return (
    <Card
      entry={entry}
      welcomeApps={welcomeApps}
      icon={!entry && <Mail size={22} />}
      title="Check your email"
      lead={
        <>
          We sent a sign-in link to <span className="auth-chip">{address}</span>.
        </>
      }
    >
      <ol className="auth-steps">
        <li>Open the sign-in email. It can take a minute to arrive.</li>
        <li>
          Open the link in this browser to continue. In another browser, confirm the same email address.
        </li>
      </ol>
      {usingAuthEmulator && (
        <p className="agency-hosted-note" role="note">
          Development: the Firebase Auth emulator does not send email. Copy the link from
          the emulator log.
        </p>
      )}
      <button
        className="agency-button"
        disabled={busy || wait > 0}
        onClick={async () => {
          setBusy(true);
          setStatus("");
          setError("");
          try {
            await sendSignInLink(address, addPhone);
            setStatus("Requested another link. Use the newest email.");
            setWait(30);
          } catch (failure) {
            setError(signInErrorMessage(failure));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Sending…" : wait > 0 ? `Send another link in ${wait}s` : "Send another link"}
      </button>
      {status && (
        <p className="auth-status" role="status">
          {status}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <button className="agency-button quiet" onClick={onDifferentEmail}>
        Use a different email
      </button>
      <small>Can&apos;t find it? Check your spam or junk folder.</small>
    </Card>
  );
}

/** A link that can't be used (expired, used, cut short): ask for a new one right here. */
function NewLink({ email: initial, reason }: { email: string; reason: string }) {
  const [email, setEmail] = useState(initial);
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const addPhone = useMemo(() => phoneSetupRequested(window.location.href), []);
  if (sent)
    return <CheckEmail address={sent} addPhone={addPhone} onDifferentEmail={() => setSent(null)} />;
  return (
    <Card
      scene="lost"
      icon={<Link2Off size={22} />}
      title="This link doesn't work anymore"
      lead={reason || "Sign-in links work once and expire after a while. A link can also break when it's copied."}
    >
      <form
        className="agency-hosted-form"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          const address = email.trim().toLowerCase();
          try {
            await sendSignInLink(address, addPhone);
            setSent(address);
          } catch (failure) {
            setError(signInErrorMessage(failure));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="agency-field">
          <span>Work email</span>
          <input
            type="email"
            name="email"
            autoComplete="email"
            required
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <button className="agency-button primary" disabled={busy}>
          {busy ? "Sending…" : "Email me a new link"}
          <ArrowRight size={15} />
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </Card>
  );
}
async function signOutAndReload() {
  clearJoinLink();
  clearAppEntry();
  await hostedSignOut();
  window.location.replace("/");
}
/** Where a finished sign-in goes: back to an invitation link waiting in this browser, or home. */
function afterSignIn() {
  if (window.location.pathname === "/sign-in/finish") markSignInCompleted();
  window.location.replace(hasJoinLink() ? "/join" : "/");
}

export function TextCodeForm({ start, onDone }: {
  start: (number: string, container: HTMLElement) => Promise<PhoneChallenge>;
  onDone: (step: SignInStep) => void;
}) {
  const [number, setNumber] = useState("");
  const [challenge, setChallenge] = useState<{ destination: string; verification: PhoneChallenge } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const captcha = useRef<HTMLDivElement>(null);
  return <>
    {challenge ? <>
      <p>Enter the code texted to <strong>{shownPhone(challenge.destination)}</strong>.</p>
      <CodeForm label="Text message code" submitLabel="Continue" busy={busy} error={error} onSubmit={async (code) => {
        setBusy(true); setError("");
        try { onDone(await challenge.verification.submit(code)); }
        catch (failure) { setError(signInErrorMessage(failure)); }
        finally { setBusy(false); }
      }} />
      <button className="agency-button" disabled={busy} onClick={() => { setChallenge(null); setError(""); }}>Send a new code</button>
    </> : <form className="agency-hosted-form" onSubmit={async (event) => {
      event.preventDefault();
      if (busy || !captcha.current) return;
      setBusy(true); setError("");
      try {
        const verification = await start(number, captcha.current);
        // Keep the submitted number with its code, independent of any later input events.
        setChallenge({ verification, destination: internationalPhone(number) });
      } catch (failure) { setError(signInErrorMessage(failure)); }
      finally { setBusy(false); }
    }}>
      <label className="agency-field"><span>Mobile number</span>
        <input type="tel" autoComplete="tel" required disabled={busy} maxLength={30} placeholder="(202) 555-0123" value={number} onChange={(event) => setNumber(event.target.value)} />
        <small>We use +1 for 10-digit numbers. For other countries, start with + and the country code.</small>
      </label>
      <label className="agency-hosted-note"><input type="checkbox" disabled={busy} required /> I agree to receive a sign-in code by text. Message and data rates may apply. Google processes this number for authentication and abuse prevention.</label>
      <button className="agency-button primary" disabled={busy}>{busy ? "Sending…" : "Text me a code"}</button>
      {error && <p role="alert">{error}</p>}
    </form>}
    <div ref={captcha} />
    <small>Use a number only you control. Remove it from text sign-in before giving it up.</small>
  </>;
}

export function SignInForm({
  suggestion,
  invited = false,
  entryApp: waitingApp,
  welcomeApps = [],
  signup,
}: {
  suggestion: SetupSuggestion | null;
  /** This deployment's sign-up mode (AMS_SIGNUP), for the line under the button. */
  signup?: IdentityMe["signup"];
  /** Opened from an invitation link: say so, and name nothing until sign-in. */
  invited?: boolean;
  /** The app an entry link will open after sign-in. */
  entryApp?: EntryBrand;
  welcomeApps?: SignInApp[];
}) {
  const [email, setEmail] = useState(suggestion?.email ?? "");
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [method, setMethod] = useState<"email" | "text" | "add-phone">("email");
  useEffect(() => setSmsEnabled(documentSmsSignin()), []);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (method === "text" && smsEnabled) return <Card title="Sign in by text" lead="Enter the mobile number linked to your account. If you haven't linked one yet, use an email link.">
    <TextCodeForm start={startTextSignIn} onDone={(next) => { if (next.kind === "done") afterSignIn(); }} />
    <div className="agency-auth-methods auth-sign-in-methods">
      <button className="agency-button" onClick={() => setMethod("email")}>Use an email link</button>
      <button className="agency-button" onClick={() => setMethod("add-phone")}>Add or change text sign-in</button>
    </div>
  </Card>;
  const ordinary = method === "email" && !invited;
  const entry = ordinary ? waitingApp : undefined;
  if (sent)
    return (
      <CheckEmail
        address={sent}
        entry={entry}
        welcomeApps={ordinary ? welcomeApps : undefined}
        addPhone={method === "add-phone"}
        onDifferentEmail={() => {
          setSent(null);
          setError("");
        }}
      />
    );
  const welcome = welcomeApps.find(app => app.id === entry?.id);
  return (
    <Card
      title={method === "add-phone" ? "Set up text sign-in" : invited ? "You've been invited to OpenAMS"
        : entry ? welcome?.title ?? `Sign in to continue to ${entry.label}` : "Sign in to your agency"}
      entry={entry}
      welcomeApps={ordinary ? welcomeApps : undefined}
      lead={method === "add-phone" ? "First, verify your email with a fresh link. Then add, change or remove the mobile number on that same account." : invited ? "Sign in with the email address your invitation was sent to. We'll email you a link that signs you in, then show the invitation." : entry ? welcome?.lead ?? `Use the email you use for ${entry.label} to sign in with OpenAMS.` : "Use your work email. No password needed."}
    >
      <form
        className="agency-hosted-form"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          const address = email.trim().toLowerCase();
          try {
            await sendSignInLink(address, method === "add-phone");
            rememberEntrySignInEmail(address);
            setSent(address);
          } catch (failure) {
            setError(signInErrorMessage(failure));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="agency-field">
          <span>Work email</span>
          <span className="auth-email">
            <Mail size={18} aria-hidden="true" />
            <input
              type="email"
              placeholder="name@agency.com"
              name="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </span>
        </label>
        <button className="agency-button primary" disabled={busy}>
          {busy ? "Sending…" : "Email me a sign-in link"}
          <ArrowRight size={15} />
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
      {smsEnabled && <div className="agency-auth-methods auth-sign-in-methods">
        <button className="agency-button" onClick={() => { setMethod("text"); setError(""); }}>Text my linked number</button>
        <button className="agency-button" onClick={() => { setMethod(method === "add-phone" ? "email" : "add-phone"); setError(""); }}>{method === "add-phone" ? "Use email sign-in" : "Add or change text sign-in"}</button>
      </div>}
      {!invited && <small>{entry && signup === "open" ? "New to OpenAMS? This link creates your account." : signInHelp(signup)}</small>}
    </Card>
  );
}

/** A scannable image of an otpauth:// URL (data URL; nothing leaves the browser). */
function qrImage(text: string) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createDataURL(5, 2);
}

/** The 6-digit code field shared by sign-in and setup. */
function CodeForm({
  label,
  submitLabel,
  onSubmit,
  error,
  busy,
}: {
  label: string;
  submitLabel: string;
  onSubmit: (code: string) => void;
  error: string;
  busy: boolean;
}) {
  const [code, setCode] = useState("");
  return (
    <form
      className="agency-hosted-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(code);
      }}
    >
      <label className="agency-field">
        <span>{label}</span>
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          autoFocus
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      <button className="agency-button primary" disabled={busy}>
        {busy ? "Checking…" : submitLabel}
        <ArrowRight size={15} />
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

/** The page an email link opens. */
export function FinishSignIn() {
  const [phase, setPhase] = useState<"checking" | "ask" | "working" | "invalid">(
    "checking",
  );
  const [step, setStep] = useState<Exclude<SignInStep, { kind: "done" }> | null>(null);
  const [email, setEmail] = useState("");
  // The address this attempt used, so a new link can be requested without retyping it.
  const [tried, setTried] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const advance = useCallback((next: SignInStep) => {
    // Replace, so the one-time link is not left in history.
    if (next.kind === "done") afterSignIn();
    else setStep(next);
  }, []);
  const finish = useCallback(async (address: string) => {
    const normalized = address.trim().toLowerCase();
    setPhase("working");
    setError("");
    setTried(normalized);
    try {
      advance(await completeSignIn(normalized, window.location.href));
    } catch (failure) {
      setError(signInErrorMessage(failure));
      // A used or expired link can't succeed with any address: offer a new link instead.
      const dead = ["auth/invalid-action-code", "auth/expired-action-code"].includes(
        signInErrorCode(failure) ?? "",
      );
      setPhase(dead ? "invalid" : "ask");
    }
  }, [advance]);
  const submitCode = useCallback(
    async (code: string) => {
      if (!step || (step.kind !== "code" && step.kind !== "enroll")) return;
      setBusy(true);
      setError("");
      try {
        advance(await step.submit(code));
      } catch (failure) {
        const retry = ["auth/invalid-verification-code", "auth/missing-code"].includes(
          String((failure as { code?: unknown } | null)?.code),
        );
        setError(signInErrorMessage(failure));
        // Anything but a wrong code ends this attempt: start again from a new link.
        if (!retry) {
          setStep(null);
          setPhase("invalid");
        }
      } finally {
        setBusy(false);
      }
    },
    [step, advance],
  );
  const qr = useMemo(() => (step?.kind === "enroll" ? qrImage(step.otpauthUrl) : null), [step]);
  // A link's code works once; never start a second attempt (Strict Mode re-runs effects).
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!firebaseClientConfigured() || !isSignInLink(window.location.href)) {
      setPhase("invalid");
      return;
    }
    // Only an email this browser requested completes automatically. Otherwise the
    // person confirms it, so a link sent to someone else can't sign them in.
    const remembered = rememberedEmail();
    if (remembered) void finish(remembered);
    else setPhase("ask");
  }, [finish]);
  if (step?.kind === "phone-setup") return <Card title="Your text sign-in" lead={step.phoneNumber ? `Your account is linked to ${shownPhone(step.phoneNumber)}. Verify a new number to replace it, or remove text sign-in below.` : "Your email is verified. Add a mobile number to sign in by email link or text on the same account."}>
    <TextCodeForm start={step.send} onDone={advance} />
    {step.hasAuthenticator && <>
      <p>An authenticator app is still linked to this account. Remove it to use just an email link or your linked text number. You'll sign in again after removing it.</p>
      <button className="agency-button" disabled={busy} onClick={async () => {
        setBusy(true); setError("");
        try { advance(await step.removeAuthenticator()); } catch (failure) { setError(signInErrorMessage(failure)); } finally { setBusy(false); }
      }}>Remove authenticator app</button>
    </>}
    <div className="agency-auth-methods">
      <button className="agency-button" disabled={busy} onClick={async () => {
        setBusy(true); setError("");
        try { advance(await step.skip()); } catch (failure) { setError(signInErrorMessage(failure)); } finally { setBusy(false); }
      }}>Continue without changes</button>
      {step.phoneNumber && <button className="agency-button" disabled={busy} onClick={async () => {
        setBusy(true); setError("");
        try { advance(await step.remove()); } catch (failure) { setError(signInErrorMessage(failure)); } finally { setBusy(false); }
      }}>Remove text sign-in</button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </Card>;
  if (step?.kind === "code")
    return (
      <Card
        icon={<KeyRound size={22} />}
        title="Enter your code"
        lead="Open your authenticator app and enter the 6-digit code for OpenAMS."
      >
        <CodeForm label="Code" submitLabel="Sign in" onSubmit={(code) => void submitCode(code)} error={error} busy={busy} />
      </Card>
    );
  if (step?.kind === "enroll")
    return (
      <Card
        icon={<ShieldCheck size={22} />}
        title="Set up two-step sign-in"
        lead="This agency requires a second step at sign-in. Scan the code with an authenticator app (for example Google Authenticator, Microsoft Authenticator or 1Password), then enter the 6-digit code it shows."
      >
        {qr && <img className="agency-mfa-qr" src={qr} alt="QR code for your authenticator app" width={200} height={200} />}
        <p className="agency-hosted-note">
          Can&apos;t scan it? Add an account by hand with this key:{" "}
          <code className="agency-mfa-key">{step.secretKey.replace(/(.{4})/g, "$1 ").trim()}</code>{" "}
          or <a href={step.otpauthUrl}>open it in an authenticator app on this device</a>.
        </p>
        <CodeForm label="Code from the app" submitLabel="Turn on and sign in" onSubmit={(code) => void submitCode(code)} error={error} busy={busy} />
        <small>
          <ShieldCheck size={13} aria-hidden="true" /> Keep the app on your phone. If you lose it, an
          administrator of your agency can reset it.
        </small>
      </Card>
    );
  if (step?.kind === "email-again") return <Card title="Authenticator removed" lead="Request a new email link to sign in. You can also use a text code if you've linked your mobile number.">
    <a className="agency-button primary" href="/">Return to sign-in <ArrowRight size={15} /></a>
  </Card>;
  if (step?.kind === "again")
    return (
      <Card
        title="Two-step sign-in is on"
        lead="Sign in once more: request a new link, then enter the code from your authenticator app."
      >
        <a className="agency-button primary" href="/">
          Request a new sign-in link
          <ArrowRight size={15} />
        </a>
      </Card>
    );
  if (phase === "invalid") return <NewLink email={tried} reason={error} />;
  if (phase === "checking" || phase === "working")
    return (
      <Card title="Signing you in…">
        <Loader2 className="agency-spin" aria-hidden="true" />
      </Card>
    );
  return (
    <Card
      icon={<MailCheck size={22} />}
      title="Confirm your email"
      lead="Enter the email address this sign-in link was sent to. If you didn't ask for a link, close this page."
    >
      <form
        className="agency-hosted-form"
        onSubmit={(event) => {
          event.preventDefault();
          void finish(email);
        }}
      >
        <label className="agency-field">
          <span>Email</span>
          <input
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <button className="agency-button primary">
          Finish signing in
          <ArrowRight size={15} />
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </Card>
  );
}

function timeZones(): string[] {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return ["UTC"];
  }
}
export async function createAgency(email: string, setup: {
  name: string; timeZone: string; displayName?: string; acceptTerms?: string;
}) {
  const { membership } = await identityRequest<{ membership: { tenantId: string } }>("agencies", setup);
  bindAppEntryTenant(email, membership.tenantId, true);
  return membership;
}

/** "Your name" holds what the API accepts as a display name. */
const YOUR_NAME_MAX = 100;

/**
 * What "Your name" starts with: the name this person already has in OpenAMS, else the one a
 * link suggested. A name the server made up from the email address (no name was given)
 * doesn't count as theirs.
 */
export function suggestedDisplayName(
  me: Pick<IdentityMe, "email" | "membership">,
  suggestion: Pick<SetupSuggestion, "displayName"> | null,
) {
  const current = me.membership?.name.trim() ?? "";
  const fromEmail = me.email.split("@")[0]?.slice(0, YOUR_NAME_MAX) || "Agency member";
  const name = current && current !== fromEmail ? current : suggestion?.displayName ?? "";
  return capText(name, YOUR_NAME_MAX);
}

/** "Your name" shows what the person typed, once they type; until then, the suggestion. */
export const yourNameValue = (typed: string | null, suggested: string) => typed ?? suggested;

/** Accept an invitation or set up an agency. */
export function JoinOrSetUp({
  me,
  reload,
  suggestion,
  welcomeApps,
  back,
  switcher,
  connectingApp,
}: {
  me: IdentityMe;
  welcomeApps?: SignInApp[];
  back?: () => void;
  switcher?: ReactNode;
  /** Opened from the choice of agency for an entry link: "Back" returns to that choice. */
  connectingApp?: boolean;
  reload: () => void;
  /** Values a link into the app suggested (setup-suggestion.ts). */
  suggestion: SetupSuggestion | null;
}) {
  const zones = useMemo(timeZones, []);
  const entry = appEntryFor(me.email);
  const creatingFirstAgency = me.setupAvailable && me.signup === "open" &&
    !me.pendingInvitations.length && !me.membership && !entry;
  const agencyAction = me.signup !== "open" ? "Set up agency"
    : me.membership || entry ? "Add agency" : "Create agency";
  // This inbox can neither join nor create an agency under this address.
  const inboxTaken = Boolean(me.mailboxInUse) && !me.pendingInvitations.length;
  const agencyNameHint = !me.pendingInvitations.length && entry && !entry.landedTenantId
    ? welcomeApps?.find(app => app.id === entry.appId)?.agencyNameHint ?? "Use your existing agency name."
    : undefined;
  const [name, setName] = useState(() => suggestedAgencyName(me, suggestion));
  // Null until the person edits "Your name"; their text is never replaced.
  const [typedName, setTypedName] = useState<string | null>(null);
  const displayName = yourNameValue(typedName, suggestedDisplayName(me, suggestion));
  const [agreed, setAgreed] = useState(false);
  const [timeZone, setTimeZone] = useState(
    () => suggestion?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );
  const zoneOptions = useMemo(() => timeZoneOptions(zones, timeZone), [zones, timeZone]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      reload();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "The request failed.",
      );
      setBusy(false);
    }
  }
  return (
    <Card
      welcomeApps={creatingFirstAgency && welcomeApps?.length ? welcomeApps : undefined}
      title={
        me.pendingInvitations.length
          ? "You have an invitation"
          : me.setupAvailable
            ? me.signup === "open"
              ? me.membership || entry ? "Add an agency" : "Create your agency"
              : "Set up your agency"
            : inboxTaken ? "This inbox already has an agency" : "Waiting for an invitation"
      }
      lead={
        me.pendingInvitations.length || me.setupAvailable ? (
          <>Signed in to OpenAMS as {me.email}.{agencyNameHint && ` ${agencyNameHint}`}</>
        ) : inboxTaken ? (
          <>
            It was created with another address for this inbox. Sign in with that address, or ask
            the agency&apos;s administrator to invite {me.email}.
          </>
        ) : (
          <>
            Signed in as {me.email}. Ask your agency&apos;s administrator to
            invite this address, then reload this page.
          </>
        )
      }
    >
      {switcher}
      {me.pendingInvitations.length > 0 && (
        <div className="agency-login-roles">
          <p className="agency-invite-note">
            Only join an agency you recognize. If you weren&apos;t expecting
            this, ask the person who invited you before you join.
          </p>
          {me.pendingInvitations.some((invitation) => !invitation.linkRequired) && (
            <label className="agency-field">
              <span>Your name</span>
              <input
                autoComplete="name"
                maxLength={100}
                value={displayName}
                placeholder={me.email.split("@")[0]}
                onChange={(event) => setTypedName(event.target.value)}
              />
            </label>
          )}
          {me.pendingInvitations.map((invitation) => (
            <div key={invitation.id} className="agency-invite">
              <p className="agency-invite-title">
                <strong>{invitation.agencyName}</strong> invited you as{" "}
                {human(invitation.role)}.
              </p>
              <p className="agency-invite-meta">
                Invited by {invitation.invitedByEmail ?? "an agency manager"}
                {invitation.agencyCreatedAt
                  ? ` · agency created ${new Date(invitation.agencyCreatedAt).toLocaleDateString()}`
                  : ""}
                {` · open until ${new Date(invitation.expiresAt).toLocaleDateString()}`}
              </p>
              {invitation.linkRequired ? (
                <p className="agency-invite-step">
                  <Mail size={15} aria-hidden="true" /> To join, open the link in
                  your invitation email on this device.
                </p>
              ) : (
                // Sent before invitation links existed: accepted here until it closes.
                <button
                  className="agency-button primary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await identityRequest("invitations/accept", {
                        invitationId: invitation.id,
                        ...(displayName.trim()
                          ? { displayName: displayName.trim() }
                          : {}),
                      });
                      announceTenantChanged();
                      resetWorkspaceHash();
                    })
                  }
                >
                  Join {invitation.agencyName} as {human(invitation.role)}
                  <ArrowRight size={15} />
                </button>
              )}
              <button
                className="agency-button quiet"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`Decline the invitation to ${invitation.agencyName}? You'd need a new invitation to join it later.`)) return;
                  void run(() =>
                    identityRequest("invitations/decline", { invitationId: invitation.id }),
                  );
                }}
              >
                Decline
              </button>
            </div>
          ))}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      {me.setupAvailable && (
      <form
        className="agency-hosted-form"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const membership = await createAgency(me.email, {
              name: name.trim(),
              timeZone,
              ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
              ...(me.terms && agreed ? { acceptTerms: me.terms.version } : {}),
            });
            clearSetupSuggestion();
            announceTenantChanged();
            resetWorkspaceHash();
            try {
              if (appEntryFor(me.email) || me.membership) window.sessionStorage.removeItem(CONTINUE_ACCESS_KEY);
              else window.sessionStorage.setItem(CONTINUE_ACCESS_KEY, membership.tenantId);
            } catch {
              // The Continue button is still there.
            }
          });
        }}
      >
        <label className="agency-field">
          <span>Your name</span>
          <input
            autoComplete="name"
            maxLength={100}
            value={displayName}
            placeholder={me.email.split("@")[0]}
            onChange={(event) => setTypedName(event.target.value)}
          />
        </label>
        <label className="agency-field">
          <span>Agency name</span>
          <input
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="agency-field">
          <span>Agency time zone</span>
          <select
            value={timeZone}
            onChange={(event) => setTimeZone(event.target.value)}
          >
            <optgroup label="United States">
              {zoneOptions.us.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </optgroup>
            <optgroup label="Other time zones">
              {zoneOptions.others.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </optgroup>
          </select>
          <small>Policy status and due dates follow this calendar.</small>
        </label>
        {me.terms && (
          <label className="agency-terms">
            <input type="checkbox" required checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
            <span>
              I agree to the{" "}
              <a href={me.terms.url} target="_blank" rel="noreferrer">
                terms
              </a>{" "}
              on behalf of this agency.
            </span>
          </label>
        )}
        <button
          className="agency-button primary"
          disabled={busy || !name.trim() || Boolean(me.terms && !agreed)}
        >
          {busy ? "Working…" : agencyAction}
          <ArrowRight size={15} />
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
      )}
      {!me.setupAvailable && !me.pendingInvitations.length && error && <p role="alert">{error}</p>}
      {inboxTaken ? <button className="agency-button primary" onClick={() => void signOutAndReload()}>
        Use a different email
        <ArrowRight size={15} />
      </button> : <div className="auth-secondary-actions">
        {back && <button className="agency-button quiet" disabled={busy} onClick={back}>
          <ArrowLeft size={15} aria-hidden="true" />
          {connectingApp ? "Back" : "Back to workspace"}
        </button>}
        <button
          className="agency-button quiet"
          onClick={() => void signOutAndReload()}
        >
          <LogOut size={15} aria-hidden="true" />
          Sign out
        </button>
      </div>}
    </Card>
  );
}

interface InvitationPreview {
  invitation: {
    agencyName: string;
    role: IdentityMe["pendingInvitations"][number]["role"];
    invitedByEmail: string | null;
    expiresAt: string;
  };
  alreadyMember: boolean;
}
type JoinState =
  | { kind: "loading" }
  | { kind: "no-link" }
  | { kind: "signed-out" }
  | { kind: "ready"; me: IdentityMe; link: JoinLink; preview: InvitationPreview }
  | { kind: "closed"; title: string; message: string; me: IdentityMe | null; wrongEmail?: boolean }
  | { kind: "declined" };

/** Why an invitation link can't be used, in words the invitee can act on. */
function closedInvitation(code: string, message: string): { title: string; message: string; wrongEmail?: boolean } {
  switch (code) {
    case "invitation_wrong_email":
      return {
        title: "This invitation is for a different email",
        message: "You're signed in with an address this invitation wasn't sent to. Sign out, then sign in with the address it was sent to.",
        wrongEmail: true,
      };
    case "invitation_expired":
      return { title: "This invitation has expired", message: "Ask the person who invited you to send a new one." };
    case "invitation_not_pending":
      return { title: "This invitation can't be used again", message: "It was already accepted, declined or revoked. If you still need access, ask for a new invitation." };
    case "invitation_withdrawn":
      return { title: "This invitation is no longer valid", message: "Ask the agency to invite you again." };
    case "not_found":
      return { title: "This invitation link doesn't work", message: "Open the link exactly as it arrived in your invitation email, or ask for a new invitation." };
    default:
      return { title: "This invitation couldn't be opened", message };
  }
}

/**
 * The invitation link's page (/join#i=…&t=…). Before sign-in it names nothing. After
 * sign-in the server checks the link and the address; this page only ever offers to
 * join that one agency, or decline. It never offers to create an agency.
 */
export function HostedJoin() {
  const [state, setState] = useState<JoinState>({ kind: "loading" });
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const link = takeJoinLink();
    if (!link) {
      setState({ kind: "no-link" });
      return;
    }
    (async () => {
      let me: IdentityMe;
      try {
        me = await identityRequest<IdentityMe>("me");
      } catch (failure) {
        if ((failure as { status?: number }).status === 401) setState({ kind: "signed-out" });
        else setState({ kind: "closed", ...closedInvitation("", (failure as Error).message || "Unable to reach OpenAMS."), me: null });
        return;
      }
      try {
        const preview = await identityRequest<InvitationPreview>("invitations/preview", link);
        setState({ kind: "ready", me, link, preview });
      } catch (failure) {
        const code = (failure as { code?: string }).code ?? "";
        // Keep the link only while signing in with another address could still use it.
        if (code !== "invitation_wrong_email" && code !== "rate_limited") clearJoinLink();
        setState({ kind: "closed", ...closedInvitation(code, (failure as Error).message), me });
      }
    })();
  }, []);
  if (!firebaseClientConfigured())
    return (
      <Card
        title="Sign-in isn't configured"
        lead="This deployment is missing its Firebase web configuration. See .env.example."
      />
    );
  if (state.kind === "loading") return <Opening />;
  if (state.kind === "signed-out") return <SignInForm suggestion={null} invited />;
  if (state.kind === "no-link")
    return (
      <Card
        scene="lost"
        title="Open your invitation link"
        lead="This page needs the full link from your invitation email. Open it again from the email, or ask for a new invitation."
      >
        <a className="agency-button primary" href="/">
          Go to sign-in <ArrowRight size={15} />
        </a>
      </Card>
    );
  if (state.kind === "declined")
    return (
      <Card title="Invitation declined" lead="You won't be added to that agency. You can close this page.">
        <a className="agency-button" href="/">
          Continue <ArrowRight size={15} />
        </a>
      </Card>
    );
  if (state.kind === "closed")
    return (
      <Card
        scene="lost"
        title={state.title}
        lead={
          <>
            {state.message}
            {state.me ? <> Signed in as {state.me.email}.</> : null}
          </>
        }
      >
        {state.me && !state.wrongEmail && state.me.membership && (
          <a className="agency-button primary" href="/">
            Open {state.me.membership.agencyName} <ArrowRight size={15} />
          </a>
        )}
        {state.me && (
          <button
            className={`agency-button ${state.wrongEmail ? "primary" : "quiet"}`}
            onClick={() => {
              // Signing in again with the right address still needs the link.
              if (!state.wrongEmail) clearJoinLink();
              void hostedSignOut().then(() => window.location.replace(state.wrongEmail ? "/join" : "/"));
            }}
          >
            <LogOut size={15} />
            Sign out
          </button>
        )}
      </Card>
    );
  const { me, link, preview } = state;
  const { invitation } = preview;
  async function act(path: "invitations/accept" | "invitations/decline", body: object) {
    setBusy(true);
    setError("");
    try {
      await identityRequest(path, body);
      clearJoinLink();
      if (path === "invitations/accept") {
        announceTenantChanged();
        window.location.replace("/");
      }
      else setState({ kind: "declined" });
    } catch (failure) {
      const code = (failure as { code?: string }).code ?? "";
      if (code.startsWith("invitation_") || code === "not_found") {
        clearJoinLink();
        setState({ kind: "closed", ...closedInvitation(code, (failure as Error).message), me });
        return;
      }
      setError(failure instanceof Error ? failure.message : "The request failed.");
      setBusy(false);
    }
  }
  if (preview.alreadyMember)
    return (
      <Card
        title="You already belong to this agency"
        lead={`Sign in as ${me.email} to open ${invitation.agencyName}.`}
      >
        <a className="agency-button primary" href="/" onClick={() => clearJoinLink()}>
          Return to workspace <ArrowRight size={15} />
        </a>
        <button className="agency-button quiet" onClick={() => void signOutAndReload()}>
          <LogOut size={15} />
          Sign out
        </button>
      </Card>
    );
  return (
    <Card
      icon={<MailCheck size={22} />}
      title={`Join ${invitation.agencyName}`}
      lead={<>Signed in as {me.email}.</>}
    >
      <div className="agency-login-roles">
        <p className="agency-invite-note">
          Only join an agency you recognize. If you weren&apos;t expecting this,
          ask the person who invited you before you join.
        </p>
        <p className="agency-invite-meta">
          Invited by {invitation.invitedByEmail ?? "an agency manager"} as{" "}
          {human(invitation.role)} · open until{" "}
          {new Date(invitation.expiresAt).toLocaleDateString()}
        </p>
        <form
          className="agency-hosted-form"
          onSubmit={(event) => {
            event.preventDefault();
            void act("invitations/accept", {
              ...link,
              ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
            });
          }}
        >
          <label className="agency-field">
            <span>Your name</span>
            <input
              autoComplete="name"
              maxLength={100}
              value={displayName}
              placeholder={me.email.split("@")[0]}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>
          <button className="agency-button primary" disabled={busy}>
            {busy ? "Joining…" : `Join ${invitation.agencyName} as ${human(invitation.role)}`}
            <ArrowRight size={15} />
          </button>
          {error && <p role="alert">{error}</p>}
        </form>
        <button
          className="agency-button"
          disabled={busy}
          onClick={() => {
            if (!window.confirm(`Decline the invitation to ${invitation.agencyName}? You'd need a new invitation to join it later.`)) return;
            void act("invitations/decline", link);
          }}
        >
          Decline invitation
        </button>
      </div>
    </Card>
  );
}

const ACCESS_RETURN_PARAMS = ["access", "billing"];

function OfficeReview({ me, offer, terms, reload, skip }: {
  me: IdentityMe;
  offer: NonNullable<IdentityMe["officeOffer"]>;
  terms: NonNullable<IdentityMe["terms"]>;
  reload: () => void;
  skip: () => void;
}) {
  const { offices } = offer;
  const [ids, setIds] = useState(() => offices.map(o => o.id));
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shared = offices.every(o => o.name === offices[0].name);
  const count = `${ids.length} ${ids.length === 1 ? "office" : "offices"}`;
  async function accept() {
    if (!agreed || !ids.length || busy) return;
    setBusy(true);
    setError("");
    try {
      const { membership } = await identityRequest<{ membership: { tenantId: string } }>("offices", {
        offer: offer.offer, ids, acceptTerms: terms.version,
      });
      if (appEntryFor(me.email)?.appId === offices[0].appId)
        bindAppEntryTenant(me.email, membership.tenantId, true);
      announceTenantChanged();
      resetWorkspaceHash();
      reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Reload to check your offices.");
      setBusy(false);
    }
  }

  return <Card title={shared ? offices[0].name : "Review your offices"}
    lead={<>Signed in as {me.email}. Select the offices you manage. Each has its own workspace.</>}>
    <fieldset className="office-list" disabled={busy}>
      <legend>Offices · {ids.length} of {offices.length} selected</legend>
      {offices.map(o => {
        const location = [o.city, o.street].filter(Boolean).join(", ");
        const duplicate = offices.some(other => other.id !== o.id && other.city === o.city && other.street === o.street);
        return <label key={o.id}>
          <input type="checkbox" checked={ids.includes(o.id)} onChange={event => {
            setAgreed(false);
            setIds(event.target.checked ? [...ids, o.id] : ids.filter(id => id !== o.id));
          }} />
          {[!shared && o.name, location, (!location || duplicate) && o.id].filter(Boolean).join(" · ")}
        </label>;
      })}
    </fieldset>
    <label className="agency-terms">
      <input type="checkbox" checked={agreed} disabled={busy || !ids.length} onChange={e => setAgreed(e.target.checked)} />
      <span>I agree to the <a href={terms.url} target="_blank" rel="noreferrer">terms</a> for {count}.</span>
    </label>
    <button type="button" className="agency-button primary" disabled={busy || !ids.length || !agreed}
      onClick={() => void accept()}>{busy ? "Opening…" : `Manage ${count}`}</button>
    {error && <>
      <p role="alert">{error}</p>
      <button type="button" className="agency-button quiet" disabled={busy} onClick={reload}>Reload offices</button>
    </>}
    <button type="button" className="agency-button quiet" disabled={busy} onClick={skip}>Skip for now</button>
  </Card>;
}

function resetWorkspaceHash() {
  const url = new URL(window.location.href);
  url.hash = "";
  // A return from the access page (started, canceled, …) belongs to the agency that left.
  for (const param of ACCESS_RETURN_PARAMS) url.searchParams.delete(param);
  window.history.replaceState(window.history.state, "", url);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

function previewDemoUrl() {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_DEMO_URL ?? "");
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function resolvedApps(me: IdentityMe, apps: ConnectedApp[]) {
  return effectiveApps(apps, me.access).filter((app) => me.membership?.active && app.roles.includes(me.membership.role));
}

/** The apps the member can open in the active agency right now, as the workspace shows them. */
function openableApps(me: IdentityMe, apps: ConnectedApp[]) {
  const state = me.access?.state;
  if (state === "suspended") return [];
  const resolved = resolvedApps(me, apps);
  return state === "pending"
    ? resolved.filter(({ id, openWhilePending }) => openWhilePending && me.freeAppIds?.includes(id))
    : resolved;
}

/** Opens the app a waiting entry link names, once, in the agency it belongs to. */
export function enterApp(me: IdentityMe, apps: ConnectedApp[]) {
  const tenantId = me.membership?.tenantId;
  const entry = appEntryFor(me.email);
  if (!tenantId || !entry || !shouldEnterApp(me.email, tenantId) || needsAgencyChoice(me, entry)) return;
  const app = entryApp(openableApps(me, apps), entry.appId);
  if (!app) return;
  const hintedTenantId = hintedEntryTenant(me, entry);
  if (hintedTenantId && hintedTenantId !== tenantId) return;
  window.history.replaceState(window.history.state, "", `#app/${app.id}`);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  markAppLanded(me.email, tenantId);
}

export function needsAgencyChoice(me: IdentityMe, entry: AppEntry | null) {
  if (!entry || entry.targetTenantId || (!entry.handoff && entry.landedTenantId) || !(me.membership || me.memberships?.length)) return false;
  if (entry.handoff) return true;
  if (hintedEntryTenant(me, entry)) return false;
  return Boolean(entry.agencyName && entry.agencyName.trim().toLowerCase() !== me.membership?.agencyName.trim().toLowerCase());
}

function entryMemberships(me: IdentityMe) {
  return me.memberships ?? (me.membership?.active ? [me.membership] : []);
}

/** The agency an entry link names as already linked, when it is one of this user's agencies. */
export function hintedEntryTenant(me: IdentityMe, entry: AppEntry | null) {
  if (!entry?.tenantHint || entry.targetTenantId) return;
  if (!entry.handoff && entry.landedTenantId) return;
  const tenantId = entry.tenantHint;
  return entryMemberships(me).some((membership) => membership.tenantId === tenantId) ? tenantId : undefined;
}

/** Makes the agency active (when it isn't) and, for an entry link, binds its handoff there. */
async function activateTenant(tenantId: string, activeTenantId: string | undefined, entryEmail?: string, signal?: AbortSignal) {
  const changed = tenantId !== activeTenantId;
  if (changed) {
    await identityRequest("active-tenant", { tenantId }, signal);
    announceTenantChanged();
    resetWorkspaceHash();
  }
  if (entryEmail) bindAppEntryTenant(entryEmail, tenantId, true);
  return changed;
}

/**
 * An entry link that names one of the user's agencies goes there without asking, as choosing
 * that agency would. Returns the identity to continue with; on failure, the choice remains.
 */
export async function followEntryHint(me: IdentityMe, signal: AbortSignal) {
  const tenantId = hintedEntryTenant(me, appEntryFor(me.email));
  if (!tenantId) return me;
  let changed: boolean;
  try {
    changed = await activateTenant(tenantId, me.membership?.active ? me.membership.tenantId : undefined, appEntryFor(me.email)?.handoff ? me.email : undefined, signal);
  } catch (failure) {
    if (signal.aborted) throw failure;
    return me;
  }
  return changed ? loadIdentity(signal) : me;
}

/** An entry link with a handoff: choose (or create) the agency the app's record belongs to. */
export function AgencyChoice({ me, appLabel, agencyName, tenantHint, onCreate, onLink, onDismiss }: {
  me: IdentityMe;
  /** The app the link opens (its registered label). */
  appLabel: string;
  agencyName?: string;
  /** The agency the app says it is already linked to. */
  tenantHint?: string;
  onCreate: () => void;
  onLink: (tenantId: string) => Promise<void>;
  onDismiss: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const memberships = entryMemberships(me);
  return (
    <Card title={`Connect ${agencyName || appLabel}`}
      lead={memberships.length ? `Choose the agency to use with ${appLabel}.` : undefined}>
      {memberships.length > 0 && <div className="agency-hosted-form">
        <h2>Your agencies</h2>
        {memberships.map(({ tenantId, agencyName: name, role }) => {
          const linked = tenantId === tenantHint;
          // Linking an agency takes an administrator; one already linked can be opened by anyone in it.
          const unavailable = role !== "admin" && !linked;
          const note = linked ? `Already linked to ${appLabel}.` :
            unavailable ? "Only an administrator of this agency can link it." : "";
          return <Fragment key={tenantId}>
            <button
              className="agency-button"
              disabled={busy || unavailable}
              aria-describedby={note ? `entry-agency-${tenantId}` : undefined}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await onLink(tenantId);
                } catch (failure) {
                  setError(failure instanceof Error ? failure.message : `Could not connect ${appLabel}.`);
                  setBusy(false);
                }
              }}
            >{name}</button>
            {note && <small className="agency-hosted-choice-note" id={`entry-agency-${tenantId}`}>{note}</small>}
          </Fragment>;
        })}
      </div>}
      {me.setupAvailable && <button className="agency-button" disabled={busy} onClick={onCreate}>
        {`${memberships.length ? "Or create" : "Create"} "${agencyName || "new agency"}"`} <ArrowRight size={15} />
      </button>}
      {error && <p role="alert">{error}</p>}
      <button className="agency-button quiet" disabled={busy} onClick={onDismiss}>Cancel</button>
    </Card>
  );
}

/** An entry link sent to one email, opened while signed in with another: it can't be used as this user. */
export function EntryOtherEmail({ linkEmail, email, onSignOut, onStay }: {
  linkEmail: string;
  email: string;
  onSignOut: () => Promise<void>;
  onStay: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Card title="This link is for another email"
      lead={`It was sent to ${linkEmail}. You're signed in as ${email}.`}>
      <button className="agency-button primary" disabled={busy} onClick={() => { setBusy(true); void onSignOut(); }}>
        <LogOut size={15} /> Sign out and continue as {linkEmail}
      </button>
      <button className="agency-button quiet" disabled={busy} onClick={onStay}>Stay signed in as {email}</button>
    </Card>
  );
}

async function loadIdentity(signal: AbortSignal) {
  try {
    return await identityRequest<IdentityMe>("me", undefined, signal);
  } catch (failure) {
    // The proxy clears a cookie whose membership was lost; retry with the persisted selection.
    if ((failure as { code?: string }).code !== "tenant_not_allowed") throw failure;
    return identityRequest<IdentityMe>("me", undefined, signal);
  }
}

/** Root of the hosted app: decides between sign-in, joining or setup, and the workspace. */
const NO_CONNECTED_APPS: ConnectedApp[] = [];

export function HostedAgency({ connectedApps = NO_CONNECTED_APPS, welcomeApps, signup, tourUrl }: {
  welcomeApps?: SignInApp[];
  tourUrl?: string;
  connectedApps?: PreviewApp[];
  /** This deployment's sign-up mode (AMS_SIGNUP), known before anyone signs in. */
  signup?: IdentityMe["signup"];
} = {}) {
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "signed-out" }
    | { kind: "error"; message: string }
    | { kind: "me"; me: IdentityMe }
  >({ kind: "loading" });
  const [suggestion, setSuggestion] = useState<SetupSuggestion | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [skippedOffer, setSkippedOffer] = useState("");
  const [activating, setActivating] = useState<"waiting" | "timed_out" | null>(null);
  const loading = useRef<AbortController | null>(null);
  const load = useCallback(() => {
    loading.current?.abort();
    const controller = new AbortController();
    loading.current = controller;
    setState({ kind: "loading" });
    setShowSetup(false);
    setWorkspaceReady(false);
    setWorkspaceTenant(null);
    void loadIdentity(controller.signal)
      .then(async (loaded) => {
        // A revoked office can leave a stale saved selection. Persist a valid
        // replacement before mounting anything that reads or writes records.
        const replacement = loaded.memberships?.find(m => m.officeLabel);
        if (!loaded.membership && replacement && !loaded.officeOffer && !loaded.officesUnavailable) {
          await activateTenant(replacement.tenantId, undefined, undefined, controller.signal);
          // A pending activation belonged to the office that was removed.
          setActivating(null);
          loaded = await loadIdentity(controller.signal);
        }
        await recoverAppEntry(loaded.email);
        if (controller.signal.aborted) return;
        const me = await followEntryHint(loaded, controller.signal);
        if (controller.signal.aborted) return;
        if (me !== loaded) setActivating(null);
        enterApp(me, connectedApps);
        setWorkspaceTenant(me.membership?.tenantId ?? null);
        setState({ kind: "me", me });
      })
      .catch((failure: { status?: number; message?: string }) => {
        if (controller.signal.aborted) return;
        setState(failure.status === 401
          ? { kind: "signed-out" }
          : { kind: "error", message: failure.message || "Unable to reach OpenAMS." });
      });
  }, [connectedApps]);
  useEffect(() => {
    captureAppEntry(connectedApps);
    setSuggestion(takeSetupSuggestion());
    const stopSharing = shareAppEntry();
    load();
    const followSelection = (event: StorageEvent) => {
      if (event.key !== TENANT_CHANGED_KEY) return;
      resetWorkspaceHash();
      setActivating(null);
      load();
    };
    window.addEventListener("storage", followSelection);
    return () => {
      loading.current?.abort();
      stopSharing?.();
      window.removeEventListener("storage", followSelection);
    };
  }, [load, connectedApps]);
  const markWorkspaceReady = useCallback(() => setWorkspaceReady(true), []);
  const me = state.kind === "me" ? state.me : null;
  const activeTenantId = me?.membership?.active ? me.membership.tenantId : undefined;
  const accessState = me?.access?.state;
  const hasExternalAccess = Boolean(accessState);
  useEffect(() => {
    if (!activeTenantId || !hasExternalAccess) return;
    const url = new URL(window.location.href);
    const started = ACCESS_RETURN_PARAMS.filter((param) => url.searchParams.get(param) === "started");
    if (!started.length) return;
    if (accessState === "active") {
      for (const param of started) url.searchParams.delete(param);
      window.history.replaceState(window.history.state, "", url);
      setActivating(null);
      return;
    }
    const controller = new AbortController();
    let timer: number;
    let attempts = 0;
    setActivating("waiting");
    async function poll() {
      attempts++;
      try {
        const latest = await identityRequest<IdentityMe>("me", undefined, controller.signal);
        if (controller.signal.aborted) return;
        if (!latest.membership?.active || latest.membership.tenantId !== activeTenantId) {
          load();
          return;
        }
        if (latest.access?.state === "active") {
          setState({ kind: "me", me: latest });
          return;
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if ((failure as { status?: number }).status === 401) { load(); return; }
      }
      if (attempts < ACTIVATION_POLL_LIMIT) timer = window.setTimeout(poll, ACTIVATION_POLL_MS);
      else setActivating("timed_out");
    }
    timer = window.setTimeout(poll, ACTIVATION_POLL_MS);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [accessState, activeTenantId, hasExternalAccess, load]);

  async function switchTenant(tenantId: string, entryEmail?: string) {
    if (await activateTenant(tenantId, activeTenantId, entryEmail)) setActivating(null);
    load();
  }

  if (!firebaseClientConfigured())
    return (
      <Card title="Sign-in isn't configured"
        lead="This deployment is missing its Firebase web configuration. See .env.example." />
    );
  if (state.kind === "loading") return <Opening />;
  if (state.kind === "signed-out")
    return <SignInForm suggestion={suggestion} entryApp={waitingEntryApp(connectedApps)} welcomeApps={welcomeApps} signup={signup} />;
  if (state.kind === "error")
    return (
      <Card title="Agency management" lead={state.message}>
        <button className="agency-button" onClick={load}>Try again</button>
      </Card>
    );
  const identity = state.me;
  const membership = identity.membership;
  const otherEmail = appEntryOtherEmail(identity.email);
  if (otherEmail)
    return <EntryOtherEmail linkEmail={otherEmail} email={identity.email}
      onSignOut={async () => {
        // The link stays in this tab for the sign-in that follows.
        clearJoinLink();
        await hostedSignOut();
        window.location.replace("/");
      }}
      onStay={() => {
        clearAppEntry();
        clearSetupSuggestion();
        setSuggestion(null);
        load();
      }} />;
  if (identity.terms && identity.officeOffer && identity.officeOffer.offer !== skippedOffer)
    return <OfficeReview key={identity.officeOffer.offer} me={identity} offer={identity.officeOffer}
      terms={identity.terms} reload={load} skip={() => {
        setSkippedOffer(identity.officeOffer!.offer);
        // The offer held back replacing a stale selection (see load); skipping it doesn't.
        const replacement = !membership && identity.memberships?.find(m => m.officeLabel);
        if (!replacement) return;
        setState({ kind: "loading" });
        void switchTenant(replacement.tenantId).catch(load);
      }} />;
  const entry = appEntryFor(identity.email);
  const connectingLabel = entryApp(connectedApps, entry?.appId)?.label;
  const connectingApp = Boolean(connectingLabel) && needsAgencyChoice(identity, entry);
  if (connectingApp && connectingLabel && !showSetup)
    return <AgencyChoice me={identity} appLabel={connectingLabel} agencyName={entry?.agencyName} tenantHint={entry?.tenantHint}
      onCreate={() => setShowSetup(true)}
      onLink={(tenantId) => switchTenant(tenantId, identity.email)}
      onDismiss={() => {
        clearAppEntry();
        clearSetupSuggestion();
        setSuggestion(null);
        load();
      }} />;
  const switcher = <AgencySwitcher key={membership?.tenantId} me={identity} switchTenant={switchTenant}
    addAgency={identity.signup === "open" && identity.setupAvailable ? () => setShowSetup(true) : undefined}
    showInvitations={identity.pendingInvitations.length ? () => setShowSetup(true) : undefined} />;
  if (identity.officesUnavailable && !membership)
    return <Card title="We couldn’t verify your offices" lead="Try again or choose another agency you have access to.">
      <AgencySwitcher me={identity} switchTenant={switchTenant} />
      <button className="agency-button primary" onClick={() => load()}>Try again</button>
    </Card>;
  if (showSetup || !membership)
    return <JoinOrSetUp me={identity} reload={() => { setSuggestion(takeSetupSuggestion()); load(); }}
      welcomeApps={welcomeApps}
      suggestion={connectingApp || entry?.handoff ? entry : suggestion} connectingApp={connectingApp}
      back={membership || connectingApp ? () => setShowSetup(false) : undefined}
      switcher={!membership && identity.memberships?.length ? switcher : undefined} />;
  if (!membership.active)
    return (
      <Card title="Your access is paused"
        lead={`An administrator of ${membership.agencyName} has deactivated your membership. Ask them to reactivate it.`}>
        {switcher}
        <button className="agency-button" onClick={() => void signOutAndReload()}><LogOut size={15} /> Sign out</button>
      </Card>
    );
  const access = identity.access ?? null;
  const admin = membership.role === "admin";
  const apps = resolvedApps(identity, connectedApps);
  const freeApps = apps.filter(({ id, openWhilePending }) => openWhilePending && identity.freeAppIds?.includes(id));
  const banner = activating && (
    <div className="agency-access-banner" role="status">
      {activating === "waiting" ? "Activating OpenAMS…" : "Activation is still pending. Refresh to check again."}
      {activating === "timed_out" && <button className="agency-access-link" onClick={() => window.location.reload()}>Refresh</button>}
    </div>
  );
  // Only a first, direct signup continues immediately to the external access page.
  if (access?.state === "pending" && admin && !entry && !activating && continueAccessFor(membership.tenantId))
    return <AccessGate tenantId={membership.tenantId} agencyName={membership.agencyName} access={access}
      admin switcher={switcher} banner={banner} autoContinue />;
  if (access?.state === "pending" && freeApps.length)
    return <FreeAgencyWorkspace key={membership.tenantId} me={identity} membership={membership} apps={freeApps}
      lockedApps={connectedApps.filter((app) => app.preview && !freeApps.some(({ id }) => id === app.id))}
      switcher={switcher} activate={admin ? () => openAccessLink(true) : undefined} signOut={signOutAndReload}
      banner={banner} demoUrl={previewDemoUrl()} tourUrl={tourUrl} />;
  if (access?.state === "pending" || access?.state === "suspended")
    return <AccessGate tenantId={membership.tenantId} agencyName={membership.agencyName} access={access} admin={admin} switcher={switcher}
      banner={banner} autoContinue={!entry && !activating} />;
  const showNotice = !activating && access && (access.state === "read_only" || access.message);
  return (
    <>
      {banner}
      {showNotice && <AccessNotice access={access} admin={admin} ready={workspaceReady} />}
      <AgencyWorkspace
        key={membership.tenantId}
        local={false}
        connectedApps={apps}
        previewApps={connectedApps.filter(app => app.preview && (app.preview.action || app.preview.interest)
          && app.roles.includes(membership.role) && !apps.some(allowed => allowed.id === app.id))}
        hosted={{
          signOut: signOutAndReload,
          onReady: markWorkspaceReady,
          agencySwitcher: switcher,
          officeLabel: membership.officeLabel,
          handoffEmail: identity.email,
          ...(access && admin ? { manageAccount: openAccessLink } : {}),
        }}
      />
    </>
  );
}

/** Follows the signed link to the outside system's page (external access control). */
async function openAccessLink(fromPreview = false) {
  const { url } = await identityRequest<{ url: string }>("access-link", {});
  if (!/^https:\/\//.test(url)) throw new Error("The account page isn't configured.");
  const destination = new URL(url);
  if (fromPreview) destination.searchParams.set("review", "1");
  window.location.assign(destination.href);
}

export function continueAccessFor(tenantId: string) {
  try {
    return typeof window !== "undefined" && window.sessionStorage.getItem(CONTINUE_ACCESS_KEY) === tenantId;
  } catch {
    return false;
  }
}

function AccessButton({ label, continueOnce }: { label: string; continueOnce?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = useCallback(() => {
    setBusy(true);
    setError("");
    openAccessLink().catch((failure: unknown) => {
      setError(failure instanceof Error ? failure.message : "That didn't work. Try again.");
      setBusy(false);
    });
  }, []);
  // Right after creating the agency, follow the link without another click. Once only:
  // coming back from that page, or reloading, shows the button instead.
  useEffect(() => {
    if (!continueOnce) return;
    try {
      if (window.sessionStorage.getItem(CONTINUE_ACCESS_KEY) !== continueOnce) return;
      window.sessionStorage.removeItem(CONTINUE_ACCESS_KEY);
    } catch {
      return;
    }
    open();
  }, [continueOnce, open]);
  return (
    <>
      <button
        className="agency-button primary"
        disabled={busy}
        onClick={open}
      >
        {busy ? "Opening…" : label}
        <ArrowRight size={15} />
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

/** A pending or suspended agency: nothing but the way to (re)activate it. */
function AccessGate({
  tenantId,
  agencyName,
  access,
  admin,
  switcher,
  banner,
  autoContinue,
}: {
  tenantId: string;
  agencyName: string;
  switcher: ReactNode;
  banner: ReactNode;
  autoContinue: boolean;
  access: NonNullable<IdentityMe["access"]>;
  admin: boolean;
}) {
  const pending = access.state === "pending";
  return (
    <Card
      title={pending ? `Activate ${agencyName}` : `${agencyName} is paused`}
      lead={
        access.message ??
        (pending
          ? "One more step before your team can start working here."
          : "Access to this agency is paused. Your records are safe.")
      }
    >
      {banner}
      {switcher}
      {admin ? (
        <AccessButton label={pending ? "Continue" : "Restore access"} continueOnce={pending && autoContinue ? tenantId : undefined} />
      ) : (
        <p className="agency-invite-note">Ask your agency&apos;s administrator to finish this step.</p>
      )}
      <button className="agency-button quiet" onClick={() => void signOutAndReload()}>
        <LogOut size={15} />
        Sign out
      </button>
    </Card>
  );
}

/**
 * Read-only state or a message from the outside system: a banner across the top, plus a
 * dialog when the agency opens read-only (once per session) and whenever a change is
 * refused because of the agency's access.
 */
function AccessNotice({
  access,
  admin,
  ready,
}: {
  access: NonNullable<IdentityMe["access"]>;
  admin: boolean;
  /** The workspace has loaded; the first-visit dialog waits for it rather than covering the spinner. */
  ready: boolean;
}) {
  const readOnly = access.state === "read_only";
  const text =
    access.message ?? "This agency is read-only: you can view and export everything, but changes are paused.";
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (readOnly && ready) {
      try {
        if (!window.sessionStorage.getItem("openams.accessNoticeSeen")) {
          window.sessionStorage.setItem("openams.accessNoticeSeen", "1");
          setOpen(true);
        }
      } catch {
        setOpen(true);
      }
    }
  }, [readOnly, ready]);
  useEffect(() => {
    const refused = () => setOpen(true);
    window.addEventListener(ACCESS_REFUSED_EVENT, refused);
    return () => window.removeEventListener(ACCESS_REFUSED_EVENT, refused);
  }, []);
  return (
    <>
      <div className={`agency-access-banner${readOnly ? " lapsed" : ""}`} role="status">
        <span>{text}</span>
        {admin && (
          <button className="agency-access-link" onClick={() => void openAccessLink()}>
            {readOnly ? "Restore access" : "Manage"}
          </button>
        )}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="agency-dialog agency-access-dialog">
          <DialogHeader>
            <DialogTitle>{readOnly ? "This agency is read-only" : "This change isn't available"}</DialogTitle>
            <DialogDescription>{text}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <p className="agency-access-dialog-note">
              {admin
                ? "Your records are safe. You can keep viewing and exporting them while you restore access."
                : "Your records are safe. Ask your agency's administrator to restore access; you can keep viewing and exporting them meanwhile."}
            </p>
          </DialogBody>
          <DialogFooter>
            <button className="agency-button quiet" onClick={() => setOpen(false)}>Keep viewing</button>
            {admin && <AccessButton label="Restore access" />}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
