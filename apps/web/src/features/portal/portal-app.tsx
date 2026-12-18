"use client";
// The client's portal. The agency's side lives inside the OpenAMS workspace (portal-team).
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  FileText,
  Home,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  RefreshCw,
  Shield,
  UserRound,
  X,
} from "lucide-react";
import {
  api,
  initials,
  PortalApiError,
  type NewRequest,
  type PortalRequest,
  type PortalSnapshot,
  type View,
} from "./api";
import { ClientOverview, AccountPage, PoliciesPage } from "./client-pages";
import { DocumentsPage, RequestsPage } from "./service-pages";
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
  { id: "documents", label: "Documents", icon: FileText },
  { id: "requests", label: "Requests", icon: MessageCircle },
  { id: "account", label: "Account", icon: UserRound },
] as const;
const titles: Record<View, string> = {
  overview: "",
  policies: "Your policies",
  documents: "Your documents",
  requests: "Your requests",
  account: "Your account",
};
const subtitles: Record<View, string> = {
  overview: "Your insurance, all in one place.",
  policies: "The details that matter. Always close at hand.",
  documents: "Policy documents and files shared with your agency.",
  requests: "A direct line to your agency, with a clear next step.",
  account: "Your information and the people looking after it.",
};
export function PortalApp({
  hosted = false,
  brand,
  sourceUrl,
}: {
  hosted?: boolean;
  brand?: PortalBrand;
  sourceUrl?: string;
}) {
  const [data, setData] = useState<PortalSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<View>("overview");
  const [menu, setMenu] = useState(false);
  const [composer, setComposer] = useState<NewRequest | null>(null);
  const [selected, setSelected] = useState<
    (PortalRequest & { attachmentDraft?: AttachmentDraft }) | null
  >(null);
  const [availableAccounts, setAvailableAccounts] = useState<
    { grantId: string; accountId: string; name: string }[]
  >([]);
  const [switching, setSwitching] = useState(false);
  const entry = useRef<Promise<void> | null>(null);
  const loadSequence = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const result = await api<PortalSnapshot>("/api/portal/snapshot");
      if (sequence !== loadSequence.current) return null;
      setData(result);
      setSignedOut(false);
      setError("");
      return result;
    } catch (e) {
      if (sequence !== loadSequence.current) return null;
      if (e instanceof PortalApiError && [401, 403, 404].includes(e.status)) {
        setSignedOut(true);
        setData(null);
        setSelected(null);
        setComposer(null);
        setAvailableAccounts([]);
        setNotice("");
        setError(e.status === 401 ? "" : e.message);
      } else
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
      if (!document.hidden) void refresh();
    };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(onFocus, 15000);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [Boolean(data), refresh]);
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
  async function signOut() {
    try {
      await api("/api/portal/logout", {});
      loadSequence.current++;
      setData(null);
      setSelected(null);
      setComposer(null);
      setAvailableAccounts([]);
      setNotice("");
      setSignedOut(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const navigate = (next: View) => {
    setView(next);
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
  const agency =
    identity?.shortName ||
    data?.agencyName.replace(/\s*·\s*Demo$/, "").trim() ||
    "";
  const mark = (
    <>
      {identity?.logo ? (
        <img src={identity.logo} width="40" height="40" alt="" />
      ) : (
        agency && <span className="cp-brand-monogram">{initials(agency)}</span>
      )}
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
          <div className="cp-brand cp-brand-agency">{mark}</div>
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
  const pending = data.requests.filter((r) => r.status === "waiting").length;
  return (
    <PortalAccent.Provider value={identity?.accent || "saffron"}>
      <div className="cp-app" data-accent={identity?.accent}>
        <a className="cp-skip" href="#portal-main">
          Skip to content
        </a>
        <button
          className="cp-mobile-toggle cp-icon-button"
          onClick={() => setMenu(!menu)}
          aria-expanded={menu}
          aria-controls="portal-nav"
          aria-label={menu ? "Close navigation" : "Open navigation"}
        >
          {menu ? <X /> : <Menu />}
        </button>
        {agency && (
          <div className="cp-mobile-brand">
            {identity?.logo ? (
              <img src={identity.logo} width="28" height="28" alt="" />
            ) : (
              <span className="cp-brand-monogram">{initials(agency)}</span>
            )}
            <strong>{agency}</strong>
          </div>
        )}
        {menu && (
          <button
            className="cp-nav-shade"
            aria-label="Close navigation"
            onClick={() => setMenu(false)}
          />
        )}
        <aside
          id="portal-nav"
          className={`cp-sidebar ${menu ? "cp-nav-open" : ""}`}
        >
          <a
            className="cp-brand cp-brand-agency"
            href={identity && hosted ? `/portal/${identity.site}` : "/portal"}
          >
            {mark}
          </a>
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
            {nav.map((item) => (
              <button
                key={item.id}
                aria-current={view === item.id ? "page" : undefined}
                onClick={() => navigate(item.id)}
              >
                <item.icon size={20} />
                <span>{item.label}</span>
                {item.id === "requests" && pending > 0 && <b>{pending}</b>}
              </button>
            ))}
          </nav>
          <div className="cp-sidebar-bottom">
            <span className="cp-avatar">{initials(person)}</span>
            <div>
              <strong>{person}</strong>
              <small>Account contact</small>
            </div>
            <button
              className="cp-icon-button"
              onClick={() => void signOut()}
              aria-label="Sign out"
            >
              <LogOut size={18} />
            </button>
          </div>
        </aside>
        <main id="portal-main" className="cp-main">
          <header className="cp-page-header">
            <div>
              <h1>
                {view === "overview"
                  ? `Hi ${person.split(" ")[0]}`
                  : titles[view]}
              </h1>
              <p>{subtitles[view]}</p>
            </div>
            <div className="cp-header-actions">
              <button
                className="cp-icon-button"
                aria-label="Refresh"
                onClick={() => void refresh()}
              >
                <RefreshCw size={17} />
              </button>
              <button
                className="cp-button cp-primary"
                onClick={() => create({ kind: "message" })}
                disabled={data.portal?.readOnly}
              >
                <Plus size={18} />
                New request
              </button>
            </div>
          </header>
          {error && (
            <div className="cp-error" role="alert">
              {error}
              <button onClick={() => void refresh()}>Try again</button>
            </div>
          )}
          {data.portal?.readOnly && (
            <div className="cp-callout" role="status">
              Your agency is temporarily unable to accept changes. You can still
              view and export your records. Contact your team for help.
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
            <ClientOverview data={data} actions={actions} />
          )}
          {view === "policies" && (
            <PoliciesPage data={data} actions={actions} />
          )}
          {view === "documents" && (
            <DocumentsPage data={data} team={false} changed={changed} />
          )}
          {view === "requests" && (
            <RequestsPage data={data} team={false} select={setSelected} />
          )}
          {view === "account" && <AccountPage data={data} create={create} />}
          <footer className="cp-footer">
            <Shield size={14} />
            <span>{identity ? identity.name : agency}</span>
            {links}
          </footer>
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
              setView("requests");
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
