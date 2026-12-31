"use client";
// The agency's side of the client portal, shown as a tool inside the OpenAMS workspace:
// the service inbox, what clients can see and do for themselves, and who has access.
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import type { PortalStaffPage } from "@openams/contracts";
import type { CertificateStart } from "@/features/agency/certificate-model";
import { backOr } from "@/components/ui/back";
import { PageHeader } from "@/features/agency/page-header";
import { api, PortalApiError, type PortalRequest } from "./api";
import { requestedHolder } from "./certificate-request";
import { AccessPage, DocumentsPage, RequestsPage } from "./service-pages";
import { RequestConversation } from "./request-panels";
import { BrandSettings } from "./brand-settings";
import { NotificationSettings } from "./notification-settings";
import { DeliveryPage } from "./delivery-page";
import { SelfServicePage } from "./self-service";
import { PortalAccent } from "./portal-theme";
import "./portal.css";

const sections = {
  inbox: "Service inbox",
  documents: "Shared documents",
  selfservice: "Policies & self-service",
  access: "Client access",
  settings: "Portal settings",
  delivery: "Email delivery",
} as const;
type Section = keyof typeof sections;

export function PortalTeam({
  route,
  requestId,
  navigate,
  certificate,
  hosted,
  role,
}: {
  /** The part of the address after "portal/", for example "documents". */
  route: string;
  requestId?: string;
  navigate: (view: string) => void;
  /** Starts a certificate, for staff who can make one. */
  certificate?: (start: CertificateStart) => void;
  hosted: boolean;
  role: string;
}) {
  const section: Section =
    Object.hasOwn(sections, route) &&
    (route !== "settings" || (hosted && role === "admin"))
      ? (route as Section)
      : "inbox";
  const [data, setData] = useState<PortalStaffPage | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [lookup, setLookup] = useState({ email: "", accountId: "" });
  const cursor = cursors.at(-1) ?? "";
  const pageKey = JSON.stringify([section, cursor, lookup]);
  const [loadedKey, setLoadedKey] = useState("");
  const loading = loadedKey !== pageKey;
  // Choosing another account keeps the list in place while it loads, so the account
  // search stays open and focused. Turning a page starts over from the top.
  const [keep, setKeep] = useState(false);
  const away = loading && !(keep && data);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<Pick<PortalRequest, "id"> | null>(requestId ? { id: requestId } : null);
  const [detail, setDetail] = useState<PortalStaffPage | null>(null);
  const selectedId = selected?.id;
  const loadSequence = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const query = new URLSearchParams();
      if (selectedId) query.set("requestId", selectedId);
      if (cursor) query.set("cursor", cursor);
      if (lookup.email) query.set("email", lookup.email);
      if (lookup.accountId) query.set("accountId", lookup.accountId);
      const result = await api<PortalStaffPage>(
        `/api/agency/portal/sections/${section}?${query}`,
      );
      if (sequence !== loadSequence.current) return;
      if (selectedId) {
        if (result.requests[0]?.id !== selectedId) {
          setSelected(null);
          setNotice("This request is no longer available.");
        } else setDetail(result);
      } else {
        setData(result);
        setLoadedKey(pageKey);
      }
      setError("");
    } catch (e) {
      if (sequence !== loadSequence.current) return;
      if (e instanceof PortalApiError && [401, 403, 404].includes(e.status)) {
        setDetail(null);
        setData(null);
        setLoadedKey("");
        setSelected(null);
        if (selectedId) setNotice("This request is no longer available.");
      }
      setError(
        e instanceof Error ? e.message : "The client portal could not load.",
      );
    }
  }, [cursor, lookup, section, pageKey, selectedId]);
  useEffect(() => {
    setDetail(null);
    void refresh();
    const onFocus = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener("focus", onFocus);
    const timer =
      section === "inbox" ? window.setInterval(onFocus, 15000) : undefined;
    return () => {
      loadSequence.current++;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [refresh, section]);
  const available = (Object.keys(sections) as Section[]).filter(
    (key) =>
      (key !== "access" || ["admin", "manager"].includes(role)) &&
      (key !== "settings" || (hosted && role === "admin")) &&
      (key !== "delivery" || Boolean(data?.portal?.mail)),
  );
  const open = (next: Section) => {
    setNotice("");
    navigate(next === "inbox" ? "portal" : `portal/${next}`);
  };
  const changed = async (message: string) => {
    await refresh();
    setNotice(message);
  };
  const clientAddress = hosted
    ? data?.portal?.brand.published && data.portal.url
    : "/portal";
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
              "Choose what each account's clients see, and what they can get on their own.",
            access: "Manage invitations and see who can open each account.",
            settings: "Manage team notifications and how clients see your agency.",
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
            Open client portal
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
          </button>
        ))}
      </nav>
      <div className="cp-embedded" data-accent="workspace">
        {error && !(selected && detail) && (
          <div className="cp-error" role="alert">
            {error}
            <button onClick={() => void refresh()}>Try again</button>
          </div>
        )}
        {data?.portal?.readOnly && (
          <div className="cp-callout" role="status">
            Your agency is read-only. Administrators and managers can still
            revoke client access.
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
        {!selected && away && !error && (
          <p role="status">Opening the client portal…</p>
        )}
        <div hidden={away} aria-busy={loading || undefined}>
          {section === "inbox" && cursor.startsWith("legacy:") && (
            <p>
              Earlier requests, ordered by recent activity within this page.
            </p>
          )}
          {!data ? null : section === "inbox" ? (
            <RequestsPage data={data} select={setSelected} />
          ) : section === "documents" ? (
            <DocumentsPage
              data={data}
              changed={changed}
              accountId={lookup.accountId}
              chooseAccount={(accountId) => {
                setKeep(true);
                setCursors([]);
                setLookup({ email: "", accountId });
              }}
            />
          ) : section === "selfservice" ? (
            <SelfServicePage key={loadedKey} data={data} changed={changed} />
          ) : section === "access" ? (
            <AccessPage
              data={data}
              hosted={hosted}
              hasPreviousPage={cursors.length > 0}
              openSettings={() => open("settings")}
              changed={changed}
              lookup={lookup}
              search={(next) => {
                setCursors([]);
                setLookup(next);
              }}
            />
          ) : section === "settings" ? (
            <>
              {data.notifications && (
                <NotificationSettings options={data.notifications} changed={changed} />
              )}
              <BrandSettings changed={changed} />
            </>
          ) : (
            <DeliveryPage data={data} />
          )}
          {data && (data.nextCursor || cursors.length > 0) && (
            <nav aria-label="Result pages" className="cp-toolbar cp-pager">
              <button
                className="cp-button"
                disabled={loading || !cursors.length}
                onClick={() => {
                  setKeep(false);
                  setCursors((c) => c.slice(0, -1));
                }}
              >
                Previous page
              </button>
              <button
                className="cp-button"
                disabled={loading || !data.nextCursor}
                onClick={() => {
                  setKeep(false);
                  setCursors((c) => [...c, data.nextCursor!]);
                }}
              >
                Next page
              </button>
            </nav>
          )}
        </div>
      </div>
      {selected && !detail && !error && (
        <p role="status">Opening the request…</p>
      )}
      {selected && detail?.requests[0]?.id === selected.id && (
        <RequestConversation
          key={selected.id}
          request={detail.requests[0]}
          data={detail}
          refresh={refresh}
          refreshError={error}
          team
          routeRenewal={() => navigate("renewals/intake/portal/" + selected.id)}
          makeCertificate={
            certificate && detail.requests[0].kind === "certificate"
              ? () => {
                  const { id, accountId, policyId, messages } = detail.requests[0];
                  const asked = messages[0]?.body ?? "";
                  certificate({
                    portalRequestId: id,
                    accountId,
                    asked,
                    initial: {
                      ...requestedHolder(asked),
                      policyIds: policyId ? [policyId] : [],
                    },
                  });
                }
              : undefined
          }
          onClose={() => requestId ? backOr("#portal") : setSelected(null)}
          onSaved={async () => {
            if (requestId) return backOr("#portal");
            setSelected(null);
            setNotice("Your update has been saved.");
          }}
        />
      )}
    </PortalAccent.Provider>
  );
}
