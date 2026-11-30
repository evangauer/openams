"use client";
// The agency's side of the client portal, shown as a tool inside the OpenAMS workspace:
// the service inbox, what clients can see and do for themselves, and who has access.
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { PageHeader } from "@/features/agency/page-header";
import { api, type PortalRequest, type PortalSnapshot } from "./api";
import { AccessPage, DocumentsPage, RequestsPage } from "./service-pages";
import { RequestConversation } from "./request-panels";
import { BrandSettings } from "./brand-settings";
import { DeliveryPage } from "./delivery-page";
import { SelfServicePage } from "./self-service";
import { PortalAccent } from "./portal-theme";
import "./portal.css";

const sections = {
  inbox: "Service inbox",
  documents: "Shared documents",
  selfservice: "Self-service",
  access: "Client access",
  settings: "Portal settings",
  delivery: "Email delivery",
} as const;
type Section = keyof typeof sections;

export function PortalTeam({
  route,
  navigate,
  hosted,
}: {
  /** The part of the address after "portal/", for example "documents". */
  route: string;
  navigate: (view: string) => void;
  hosted: boolean;
}) {
  const [data, setData] = useState<PortalSnapshot | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<PortalRequest | null>(null);
  const loadSequence = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const result = await api<PortalSnapshot>("/api/agency/portal/snapshot");
      if (sequence !== loadSequence.current) return;
      setData(result);
      setError("");
    } catch (e) {
      if (sequence !== loadSequence.current) return;
      setError(
        e instanceof Error ? e.message : "The client portal could not load.",
      );
    }
  }, []);
  useEffect(() => {
    void refresh();
    const onFocus = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(onFocus, 15000);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [refresh]);
  const available = (Object.keys(sections) as Section[]).filter(
    (key) =>
      (key !== "settings" || (hosted && data?.actor?.role === "admin")) &&
      (key !== "delivery" || Boolean(data?.portal?.mail)),
  );
  const section: Section = available.includes(route as Section)
    ? (route as Section)
    : "inbox";
  const open = (next: Section) => {
    setNotice("");
    navigate(next === "inbox" ? "portal" : `portal/${next}`);
    void refresh();
  };
  const changed = async (message: string) => {
    await refresh();
    setNotice(message);
  };
  const waiting = data
    ? data.requests.filter((r) => r.status !== "completed").length
    : 0;
  const clientAddress = data?.portal?.url ?? (hosted ? "" : "/portal");
  return (
    <PortalAccent.Provider value="workspace">
      <PageHeader
        eyebrow="Client portal"
        title={sections[section]}
        description={
          {
            inbox: "Keep every request moving, and every client in the loop.",
            documents: "Choose exactly which files clients can see.",
            selfservice:
              "Decide what clients can get on their own, without waiting on a request.",
            access:
              "Invite clients to their own account. Stay in control of access.",
            settings: "Make the client experience your own.",
            delivery: "Know which notifications need attention.",
          }[section]
        }
      >
        {clientAddress && (
          <a
            className="agency-button"
            href={clientAddress}
            target="_blank"
            rel="noreferrer"
          >
            Open the client's view
            <ArrowUpRight size={16} />
          </a>
        )}
      </PageHeader>
      <nav className="agency-tabs" aria-label="Client portal sections">
        {available.map((key) => (
          <button
            key={key}
            type="button"
            aria-current={section === key ? "page" : undefined}
            onClick={() => open(key)}
          >
            {sections[key]}
            {key === "inbox" && waiting > 0 && <span>{waiting}</span>}
          </button>
        ))}
      </nav>
      <div className="cp-embedded" data-accent="workspace">
        {error && (
          <div className="cp-error" role="alert">
            {error}
            <button onClick={() => void refresh()}>Try again</button>
          </div>
        )}
        {data?.portal?.readOnly && (
          <div className="cp-callout" role="status">
            Your agency is temporarily unable to accept changes. You can still
            view and export your records.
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
        {!data ? (
          !error && <p role="status">Opening the client portal…</p>
        ) : section === "inbox" ? (
          <RequestsPage data={data} team select={setSelected} />
        ) : section === "documents" ? (
          <DocumentsPage data={data} team changed={changed} />
        ) : section === "selfservice" ? (
          <SelfServicePage data={data} changed={changed} />
        ) : section === "access" ? (
          <AccessPage data={data} changed={changed} />
        ) : section === "settings" ? (
          <BrandSettings changed={changed} />
        ) : (
          <DeliveryPage data={data} />
        )}
      </div>
      {data && selected && (
        <RequestConversation
          key={selected.id}
          request={data.requests.find((r) => r.id === selected.id) || selected}
          data={data}
          team
          onClose={() => setSelected(null)}
          onSaved={async () => {
            setSelected(null);
            await changed("Your update has been saved.");
          }}
        />
      )}
    </PortalAccent.Provider>
  );
}
