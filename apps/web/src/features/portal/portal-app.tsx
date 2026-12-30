"use client";
// The client's portal. The agency's side lives inside the OpenAMS workspace (portal-team).
import { useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowRight,
  CalendarDays,
  FileBadge,
  FileText,
  Home,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  Shield,
  UserRound,
  X,
} from "lucide-react";
import { useKeptFocus } from "@/components/ui/focus";
import { useKeyboardSpace } from "@/components/ui/keyboard";
import { leavePage, typing } from "@/components/ui/typed";
import {
  agencyOf,
  api,
  date,
  day,
  initials,
  PortalApiError,
  type NewRequest,
  type PortalRequest,
  type PortalSnapshot,
  type View,
} from "./api";
import {
  AccountPage,
  ClientOverview,
  ClientRequests,
  PoliciesPage,
} from "./client-pages";
import { nextTermEnd } from "./client-policies";
import { CertificatesPage } from "./certificates-page";
import { DocumentsPage } from "./documents-page";
import {
  RequestComposer,
  RequestConversation,
  type AttachmentDraft,
} from "./request-panels";
import type { PortalBrand } from "@openams/contracts";
import { PortalSignIn } from "./portal-sign-in";
import { PortalAccent } from "./portal-theme";
import "./portal.css";

const nav = [
  { id: "overview", label: "Overview", icon: Home },
  { id: "policies", label: "Policies", icon: Shield },
  { id: "certificates", label: "Certificates", icon: FileBadge },
  { id: "documents", label: "Documents", icon: FileText },
  { id: "requests", label: "Requests", icon: MessageCircle },
  { id: "account", label: "Account", icon: UserRound },
] as const;
const titles: Record<View, string> = {
  overview: "",
  policies: "Your policies",
  certificates: "Your certificates",
  documents: "Your documents",
  requests: "Your requests",
  account: "Your account",
};
const subtitles: Record<View, string> = {
  overview: "Your insurance, all in one place.",
  policies: "See what each policy covers and when its term ends.",
  certificates:
    "Proof of insurance you can send again or make out to someone new.",
  documents: "Policy documents and files shared with your agency.",
  requests: "Everything you have asked your agency for, and where it stands.",
  account: "Your information and who can see it.",
};
/** The page the address names, as in "/portal#documents". */
const pageInAddress = () =>
  nav.find(({ id }) => id === window.location.hash.slice(1))?.id;
const addressOf = (view: View) =>
  view === "overview" ? window.location.pathname : `#${view}`;
/** Certificates have a page once the client has one, or can make one out. */
const hasCertificates = (data: PortalSnapshot) =>
  Boolean(data.certificates?.length || data.issuedCertificates?.length);

export function PortalApp({
  hosted = false,
  brand,
  sourceUrl,
}: {
  hosted?: boolean;
  brand?: PortalBrand;
  sourceUrl?: string;
}) {
  useKeptFocus();
  useKeyboardSpace();
  const [data, setData] = useState<PortalSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<View>("overview");
  const [policyEnd, setPolicyEnd] = useState("");
  const [menu, setMenu] = useState(false);
  const [composer, setComposer] = useState<NewRequest | null>(null);
  const [selected, setSelected] = useState<
    (PortalRequest & { attachmentDraft?: AttachmentDraft }) | null
  >(null);
  const [availableAccounts, setAvailableAccounts] = useState<
    { grantId: string; accountId: string; name: string }[]
  >([]);
  const [switching, setSwitching] = useState(false);
  const [app, setApp] = useState<HTMLDivElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const lastPageControl = useRef<HTMLElement | null>(null);
  const requestOpen = Boolean(composer || selected);
  useEffect(() => {
    if (policyEnd) heading.current?.focus({ preventScroll: true });
  }, [policyEnd]);
  // A policy panel can be replaced by a request. Its button is then gone
  // when the request closes, so return to the row that opened the policy.
  useEffect(() => {
    if (!requestOpen && document.activeElement === document.body)
      lastPageControl.current?.focus();
  }, [requestOpen]);
  const entry = useRef<Promise<void> | null>(null);
  const loadSequence = useRef(0);
  const signedIn = useRef(false);
  /** Quietly: a failure says nothing, as what is on screen still stands. */
  const refresh = useCallback(async (quietly = false) => {
    const sequence = ++loadSequence.current;
    try {
      const result = await api<PortalSnapshot>("/api/portal/snapshot");
      if (sequence !== loadSequence.current) return null;
      setData(result);
      signedIn.current = true;
      setSignedOut(false);
      setError("");
      return result;
    } catch (e) {
      if (sequence !== loadSequence.current) return null;
      if (e instanceof PortalApiError && [401, 403, 404].includes(e.status)) {
        // What someone is typing stays on screen. Sending it says why it can't go.
        if (quietly && typing()) return null;
        setSignedOut(true);
        setData(null);
        setSelected(null);
        setComposer(null);
        setPolicyEnd("");
        setAvailableAccounts([]);
        setNotice("");
        setError(
          e.status !== 401
            ? e.message
            : signedIn.current
              ? "You were signed out after a while, to keep your information safe. Sign in again to carry on."
              : "",
        );
      } else if (!quietly)
        setError(e instanceof Error ? e.message : "Unable to load the portal.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    let active = true;
    async function start() {
      if (
        hosted &&
        (window.location.hash.includes("invite=") ||
          new URLSearchParams(window.location.search).has("oobCode"))
      ) {
        setLoading(false);
        setSignedOut(true);
        return;
      }
      if (!entry.current)
        entry.current = (async () => {
          const token = new URLSearchParams(window.location.hash.slice(1)).get(
            "invite",
          );
          if (token) {
            window.history.replaceState(null, "", window.location.pathname);
            await api("/api/portal/session", { token });
          }
        })();
      try {
        await entry.current;
        if (active) await refresh();
      } catch (e) {
        if (active) {
          setError(
            e instanceof Error ? e.message : "Invitation could not be opened.",
          );
          setSignedOut(true);
          setLoading(false);
        }
      }
    }
    void start();
    return () => {
      active = false;
    };
  }, [hosted, refresh]);
  // Reloading, and coming back from a file a phone opened here, keep the page.
  useEffect(() => setView(pageInAddress() ?? "overview"), []);
  useEffect(() => {
    const onHash = () => {
      const { hash } = window.location;
      // An invitation opened in a tab that already shows the portal changes only the
      // part after "#", which browsers do not reload on their own.
      if (hash.includes("invite=")) return window.location.reload();
      const page = hash ? pageInAddress() : "overview";
      // Some links name a place on the page, such as the one that skips to the content.
      if (!page) return;
      leavePage(
        () => {
          setView(page);
          setPolicyEnd("");
          setMenu(false);
          setSelected(null);
          setComposer(null);
        },
        () => window.history.pushState(null, "", addressOf(view)),
      );
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [view]);
  useEffect(() => {
    if (!hosted || !data) return;
    let active = true;
    api<{ accounts: typeof availableAccounts }>("/api/portal/accounts")
      .then((result) => {
        if (active) setAvailableAccounts(result.accounts);
      })
      .catch(() => {
        /* The main refresh reports session failures. */
      });
    return () => {
      active = false;
    };
  }, [hosted, Boolean(data)]);
  useEffect(() => {
    if (!data) return;
    const onFocus = () => {
      if (!document.hidden) void refresh(true);
    };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(onFocus, 15000);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [Boolean(data), refresh]);
  useEffect(() => {
    if (!menu) return;
    // Wide enough for the sidebar: the menu would only cover it.
    const wide = window.matchMedia("(min-width: 901px)");
    const close = () => setMenu(false);
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, [menu]);
  async function enter() {
    setLoading(true);
    setError("");
    try {
      await api("/api/portal/demo", {});
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open the portal.");
      setLoading(false);
    }
  }
  // Signing out closes the portal in every tab, whatever is being typed there.
  const tabs = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    tabs.current = new BroadcastChannel(
      `portal.signed-out:${window.location.pathname}`,
    );
    tabs.current.onmessage = forget;
    return () => tabs.current?.close();
  }, []);
  function forget() {
    loadSequence.current++;
    signedIn.current = false;
    setData(null);
    setMenu(false);
    window.history.replaceState(null, "", window.location.pathname);
    setView("overview");
    setPolicyEnd("");
    setSelected(null);
    setComposer(null);
    setAvailableAccounts([]);
    setNotice("");
    setError("");
    setSignedOut(true);
  }
  async function signOut() {
    try {
      await api("/api/portal/logout", {});
      tabs.current?.postMessage(null);
      forget();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  /** Shows a page and puts it in the address, so the browser's Back works in here. */
  const open = (next: View) => {
    if (next !== view) window.history.pushState(null, "", addressOf(next));
    setView(next);
    window.scrollTo({ top: 0 });
  };
  const navigate = (next: View, end = "") => {
    setPolicyEnd(end);
    open(next);
    setMenu(false);
    setNotice("");
    void refresh();
  };
  const create = (request: NewRequest) => {
    if (data?.portal?.readOnly) {
      setNotice(
        "Your agency is temporarily unable to accept changes. Contact your team for help.",
      );
      return;
    }
    setComposer(request);
  };
  const changed = async (message: string) => {
    setNotice(message);
    await refresh();
  };
  const actions = { navigate, create, select: setSelected, changed };
  const identity = data?.portal?.brand || brand;
  // Clients see their agency: its name and mark, never the software's.
  const agency = identity?.shortName || agencyOf(data?.agencyName ?? "");
  const logo = (size: number) =>
    identity?.logo ? (
      <img src={identity.logo} width={size} height={size} alt="" />
    ) : (
      agency && <span className="cp-brand-monogram">{initials(agency)}</span>
    );
  const mark = (
    <>
      {logo(40)}
      <span className="cp-brand-name">
        <strong>{agency || "Client portal"}</strong>
        {agency && <small>Client portal</small>}
      </span>
    </>
  );
  const links = identity && (
    <>
      <a href={`mailto:${identity.supportEmail}`}>Contact your team</a>
      <a href={identity.privacyUrl}>Privacy</a>
      <a href={identity.termsUrl}>Terms</a>
      {sourceUrl && (
        <a href={sourceUrl} rel="noreferrer">
          Software source
        </a>
      )}
    </>
  );
  if (!data)
    return (
      <main className="cp-login" data-accent={identity?.accent}>
        <div className="cp-login-box">
          <div className="cp-brand">{mark}</div>
          <h1>Your insurance. One simple place.</h1>
          <p>
            View your policies, find your documents, and get help from the
            people who know your account.
          </p>
          {error && (
            <p className="cp-error" role="alert">
              {error}
            </p>
          )}
          {loading ? (
            <p role="status">Opening your portal…</p>
          ) : hosted ? (
            brand ? (
              <PortalSignIn brand={brand} onDone={refresh} />
            ) : (
              <p>
                Open the portal address or invitation shared by your insurance
                team.
              </p>
            )
          ) : (
            <>
              <button
                className="cp-button cp-primary"
                onClick={() => void enter()}
              >
                Open your portal
                <ArrowRight size={18} />
              </button>
              {signedOut && (
                <small>
                  Have an invitation? Open the link your agency shared with you.
                </small>
              )}
            </>
          )}
          {links && <div className="cp-login-links">{links}</div>}
        </div>
      </main>
    );
  const person = data.client?.name || "Your account";
  const nextEnd = view === "overview" && nextTermEnd(data.policies);
  const pending = data.requests.filter((r) => r.status === "waiting").length;
  const home = identity && hosted ? `/portal/${identity.site}` : "/portal";
  const navigation = (
    <>
      {availableAccounts.length > 1 && (
        <label className="cp-account-picker">
          Your account
          <select
            disabled={switching}
            value={
              availableAccounts.find(
                (a) => a.accountId === data.accounts[0]?.id,
              )?.grantId || ""
            }
            onChange={(e) => {
              const grantId = e.target.value;
              setSwitching(true);
              setPolicyEnd("");
              setSelected(null);
              setComposer(null);
              void api("/api/portal/account", { grantId })
                .then(() => refresh())
                .catch((err: Error) => setError(err.message))
                .finally(() => setSwitching(false));
            }}
          >
            {availableAccounts.map((a) => (
              <option key={a.grantId} value={a.grantId}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <nav aria-label="Portal navigation">
        {nav
          .filter(
            ({ id }) =>
              id !== "certificates" || view === id || hasCertificates(data),
          )
          .map((item) => (
            <button
              key={item.id}
              aria-current={view === item.id ? "page" : undefined}
              onClick={() => navigate(item.id)}
            >
              <item.icon size={20} />
              <span>{item.label}</span>
              {item.id === "requests" && pending > 0 && (
                <b aria-label={`${pending} waiting for your reply`}>
                  {pending}
                </b>
              )}
            </button>
          ))}
      </nav>
      <div className="cp-sidebar-bottom">
        <span className="cp-avatar">{initials(person)}</span>
        <div>
          <strong>{person}</strong>
          <small>{data.accounts[0]?.name}</small>
        </div>
        <button
          className="cp-icon-button"
          onClick={() => void signOut()}
          aria-label="Sign out"
        >
          <LogOut size={18} />
        </button>
      </div>
    </>
  );
  return (
    <PortalAccent.Provider value={identity?.accent || "saffron"}>
      <div className="cp-app" data-accent={identity?.accent} ref={setApp}>
        <a className="cp-skip" href="#portal-main">
          Skip to content
        </a>
        {/* On a phone or tablet: the menu, the agency and the way to ask it for something. */}
        <header className="cp-topbar">
          <Dialog.Root open={menu} onOpenChange={setMenu}>
            <Dialog.Trigger
              className="cp-icon-button"
              aria-label="Open navigation"
            >
              <Menu size={22} />
            </Dialog.Trigger>
            <Dialog.Portal container={app}>
              <Dialog.Overlay className="cp-overlay" />
              <Dialog.Content
                className="cp-nav-drawer"
                aria-describedby={undefined}
              >
                <Dialog.Title className="cp-sr">Navigation</Dialog.Title>
                <div className="cp-nav-drawer-head">
                  <a className="cp-brand" href={home}>
                    {mark}
                  </a>
                  <Dialog.Close
                    className="cp-icon-button"
                    aria-label="Close navigation"
                  >
                    <X size={20} />
                  </Dialog.Close>
                </div>
                {navigation}
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
          <a className="cp-topbar-brand" href={home}>
            {logo(32)}
            <strong>{agency || "Client portal"}</strong>
          </a>
          <button
            className="cp-button cp-primary"
            aria-label="New request"
            onClick={() => create({ kind: "message" })}
            disabled={data.portal?.readOnly}
          >
            <Plus size={18} />
            <span>
              <span className="cp-topbar-more">New </span>request
            </span>
          </button>
        </header>
        <aside className="cp-sidebar">
          <a className="cp-brand" href={home}>
            {mark}
          </a>
          {navigation}
        </aside>
        <main
          id="portal-main"
          className="cp-main"
          onFocus={(event) => {
            if (event.currentTarget.contains(event.target))
              lastPageControl.current = event.target;
          }}
        >
          <div className="cp-content">
            <header className="cp-page-header">
              <div>
                <h1 ref={heading} tabIndex={-1}>
                  {view === "overview"
                    ? `Hi ${person.split(" ")[0]}`
                    : titles[view]}
                </h1>
                {nextEnd ? (
                  <button
                    className="cp-text-button cp-next-end"
                    onClick={() => navigate("policies", date(nextEnd.end))}
                  >
                    <CalendarDays size={17} />
                    <span>
                      {nextEnd.count === 1
                        ? "1 policy term ends"
                        : `${nextEnd.count} policy terms end`}{" "}
                      {day(nextEnd.end)}
                    </span>
                    <ArrowRight size={16} />
                  </button>
                ) : (
                  <p>{subtitles[view]}</p>
                )}
              </div>
              <button
                className="cp-button cp-primary"
                onClick={() => create({ kind: "message" })}
                disabled={data.portal?.readOnly}
              >
                <Plus size={18} />
                New request
              </button>
            </header>
            {error && (
              <div className="cp-error" role="alert">
                {error}
                <button onClick={() => void refresh()}>Try again</button>
              </div>
            )}
            {data.portal?.readOnly && (
              <div className="cp-callout cp-callout-page" role="status">
                Your agency is temporarily unable to accept changes. You can
                still view and export your records. Contact your team for help.
              </div>
            )}
            {notice && (
              <div className="cp-notice" role="status">
                {notice}
                <button
                  className="cp-icon-button"
                  aria-label="Dismiss notice"
                  onClick={() => setNotice("")}
                >
                  <X size={16} />
                </button>
              </div>
            )}
            {view === "overview" && (
              <ClientOverview
                key={data.accounts[0]?.id}
                data={data}
                brand={identity}
                actions={actions}
              />
            )}
            {view === "policies" && (
              <PoliciesPage
                key={`${data.accounts[0]?.id}:${policyEnd}`}
                data={data}
                actions={actions}
                initialEnd={policyEnd}
              />
            )}
            {view === "certificates" && (
              <CertificatesPage data={data} actions={actions} />
            )}
            {view === "documents" && (
              <DocumentsPage data={data} changed={changed} />
            )}
            {view === "requests" && (
              <ClientRequests
                key={data.accounts[0]?.id}
                data={data}
                actions={actions}
              />
            )}
            {view === "account" && <AccountPage data={data} create={create} />}
            <footer className="cp-footer">
              <span>{identity ? identity.name : agency}</span>
              {links}
            </footer>
          </div>
        </main>
        {composer && (
          <RequestComposer
            input={composer}
            policies={data.policies}
            canAttach={!data.portal || data.portal.uploads}
            checked={Boolean(data.portal)}
            onClose={() => setComposer(null)}
            onSaved={(request, notice, attachmentDraft) => {
              setComposer(null);
              void changed(
                notice ||
                  "Your request is with your agency. You can follow its progress here.",
              );
              open("requests");
              setSelected({ ...request, attachmentDraft });
            }}
          />
        )}
        {selected && (
          <RequestConversation
            key={selected.id}
            request={
              data.requests.find((r) => r.id === selected.id) || selected
            }
            data={data}
            team={false}
            attachmentDraft={selected.attachmentDraft}
            onClose={() => setSelected(null)}
            refresh={refresh}
            onSaved={(notice) => {
              setSelected(null);
              void changed(notice || "Your update has been saved.");
            }}
          />
        )}
      </div>
    </PortalAccent.Provider>
  );
}
