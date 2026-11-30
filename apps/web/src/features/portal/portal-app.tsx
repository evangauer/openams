"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  FileText,
  Home,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  RefreshCw,
  Shield,
  Users,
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
import { DocumentsPage, RequestsPage, AccessPage } from "./service-pages";
import { RequestComposer, RequestConversation } from "./request-panels";
import "./portal.css";

const clientNav = [
  { id: "overview", label: "Overview", icon: Home },
  { id: "policies", label: "Policies", icon: Shield },
  { id: "documents", label: "Documents", icon: FileText },
  { id: "requests", label: "Requests", icon: MessageCircle },
  { id: "account", label: "Account", icon: UserRound },
] as const;
const teamNav = [
  { id: "requests", label: "Service inbox", icon: MessageCircle },
  { id: "documents", label: "Shared documents", icon: FileText },
  { id: "access", label: "Client access", icon: Users },
] as const;
export function PortalApp({
  team = false,
  phonePreview = false,
}: {
  team?: boolean;
  phonePreview?: boolean;
}) {
  const [data, setData] = useState<PortalSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<View>(team ? "requests" : "overview");
  const [menu, setMenu] = useState(false);
  const [composer, setComposer] = useState<NewRequest | null>(null);
  const [selected, setSelected] = useState<PortalRequest | null>(null);
  const base = `/api/${team ? "agency/portal" : "portal"}`;
  const entry = useRef<Promise<void> | null>(null);
  const loadSequence = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const result = await api<PortalSnapshot>(`${base}/snapshot`);
      if (sequence !== loadSequence.current) return null;
      setData(result);
      setSignedOut(false);
      setError("");
      return result;
    } catch (e) {
      if (sequence !== loadSequence.current) return null;
      if (e instanceof PortalApiError && e.status === 401) {
        setSignedOut(true);
        setData(null);
        setSelected(null);
        setComposer(null);
      } else
        setError(e instanceof Error ? e.message : "Unable to load the portal.");
      return null;
    } finally {
      setLoading(false);
    }
  }, [base]);
  useEffect(() => {
    let active = true;
    async function start() {
      if (!entry.current)
        entry.current = (async () => {
          const token = team
            ? null
            : new URLSearchParams(window.location.hash.slice(1)).get("invite");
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
  }, [team, refresh]);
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
      await api(
        team ? "/api/agency/local-session" : "/api/portal/demo",
        team ? { role: "admin", mode: "demo" } : {},
      );
      await refresh();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not open the local session.",
      );
      setLoading(false);
    }
  }
  async function signOut() {
    try {
      if (team) {
        window.location.href = "/";
        return;
      }
      await api("/api/portal/logout", {});
      loadSequence.current++;
      setData(null);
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
  const actions = { navigate, create: setComposer, select: setSelected };
  const changed = async (message: string) => {
    await refresh();
    setNotice(message);
  };
  if (!data)
    return (
      <main className="cp-login">
        <div className="cp-login-box">
          <div className="cp-brand">
            <img src="/brand/openams-mark.svg" width="36" height="36" alt="" />
            <strong>OpenAMS</strong>
          </div>
          <h1>
            {team
              ? "A little closer to your clients."
              : "Your insurance. One simple place."}
          </h1>
          <p>
            {team
              ? "Manage requests, share documents, and keep your clients in the loop."
              : "View your policies, find your documents, and get help from the people who know your account."}
          </p>
          {error && (
            <p className="cp-error" role="alert">
              {error}
            </p>
          )}
          {loading ? (
            <p role="status">Opening your workspace…</p>
          ) : (
            <>
              <button
                className="cp-button cp-primary"
                onClick={() => void enter()}
              >
                {team
                  ? "Open local team workspace"
                  : "Explore the client portal"}
                <ArrowUpRight size={18} />
              </button>
              <small>
                {signedOut && !team && !phonePreview
                  ? "Have an invitation? Open the link your agency shared with you. "
                  : ""}
                {phonePreview ? "Private" : "Local"} preview with fictional records.
              </small>
              {!phonePreview && (
                <a href={team ? "/portal" : "/portal/team"}>
                  {team
                    ? "Explore the client experience"
                    : "Open the agency workspace"}
                  <ArrowUpRight size={15} />
                </a>
              )}
            </>
          )}
        </div>
      </main>
    );
  const person = data.client?.name || data.actor?.name || "Your account";
  const pending = data.requests.filter((r) =>
    team ? r.status !== "completed" : r.status === "waiting",
  ).length;
  const title =
    view === "overview"
      ? `Hi ${person.split(" ")[0]}`
      : view === "requests"
        ? team
          ? "Client service"
          : "Your requests"
        : view === "access"
          ? "Client access"
          : view === "documents"
            ? team
              ? "Shared documents"
              : "Your documents"
            : view === "account"
              ? "Your account"
              : "Your policies";
  const subtitles: Record<View, string> = {
    overview: "Your insurance, all in one place.",
    policies: "The details that matter. Always close at hand.",
    documents: team
      ? "Choose exactly which files clients can see."
      : "Policy documents and files shared with your agency.",
    requests: team
      ? "Keep every request moving, and every client in the loop."
      : "A direct line to your agency, with a clear next step.",
    account: "Your information and the people looking after it.",
    access: "Invite clients to their own account. Stay in control of access.",
  };
  return (
    <div className="cp-app">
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
        <a className="cp-brand" href={team ? "/portal/team" : "/portal"}>
          <img src="/brand/openams-mark.svg" width="36" height="36" alt="" />
          <strong>OpenAMS</strong>
        </a>
        <div className="cp-agency">
          <Building2 size={21} />
          <div>
            <strong>{data.agencyName.replace(/\s*·\s*Demo$/, "")}</strong>
            <span>{team ? "Agency workspace" : "Client portal"}</span>
          </div>
        </div>
        <nav aria-label="Portal navigation">
          {(team ? teamNav : clientNav).map((item) => (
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
        {team && (
          <a className="cp-back" href="/">
            <ArrowLeft size={16} />
            Back to OpenAMS
          </a>
        )}
        <div className="cp-sidebar-bottom">
          <span className="cp-avatar">{initials(person)}</span>
          <div>
            <strong>{person}</strong>
            <small>{team ? "Agency team" : "Account contact"}</small>
          </div>
          <button
            className="cp-icon-button"
            onClick={() => void signOut()}
            aria-label={team ? "Return to OpenAMS" : "Sign out"}
          >
            <LogOut size={18} />
          </button>
        </div>
      </aside>
      <main id="portal-main" className="cp-main">
        <div className="cp-environment">
          <span>{phonePreview ? "Private" : "Local"} preview · Fictional agency</span>
          {!phonePreview && (
            <a href={team ? "/portal" : "/portal/team"}>
              {team ? "Client view" : "Team workspace"}
              <ArrowUpRight size={13} />
            </a>
          )}
        </div>
        <header className="cp-page-header">
          <div>
            <h1>{title}</h1>
            <p>{subtitles[view]}</p>
          </div>
          <div className="cp-header-actions">
            <button
              className="cp-icon-button"
              aria-label="Refresh workspace"
              onClick={() => void refresh()}
            >
              <RefreshCw size={17} />
            </button>
            {!team && (
              <button
                className="cp-button cp-primary"
                onClick={() => setComposer({ kind: "message" })}
              >
                <Plus size={18} />
                New request
              </button>
            )}
          </div>
        </header>
        {error && (
          <div className="cp-error" role="alert">
            {error}
            <button onClick={() => void refresh()}>Try again</button>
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
          <PoliciesPage data={data} create={setComposer} />
        )}
        {view === "documents" && (
          <DocumentsPage data={data} team={team} changed={changed} />
        )}
        {view === "requests" && (
          <RequestsPage data={data} team={team} select={setSelected} />
        )}
        {view === "account" && <AccountPage data={data} create={setComposer} />}
        {view === "access" && <AccessPage data={data} changed={changed} />}
        <footer className="cp-footer">
          <Shield size={14} />
          <span>Connected to {data.agencyName} through OpenAMS.</span>
        </footer>
      </main>
      {composer && (
        <RequestComposer
          input={composer}
          policies={data.policies}
          onClose={() => setComposer(null)}
          onSaved={async (request) => {
            setComposer(null);
            await changed(
              "Your request is with your agency. You can follow its progress here.",
            );
            setView("requests");
            setSelected(request);
          }}
        />
      )}
      {selected && (
        <RequestConversation
          key={selected.id}
          request={data.requests.find((r) => r.id === selected.id) || selected}
          data={data}
          team={team}
          onClose={() => setSelected(null)}
          onSaved={async () => {
            setSelected(null);
            await changed("Your update has been saved.");
          }}
        />
      )}
    </div>
  );
}
