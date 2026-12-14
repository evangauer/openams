"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { appHandoffFor, clearAppHandoff, sendAppContext } from "./app-entry";
import type { ConnectedApp } from "@/lib/connected-apps";

type AppActions = {
  onOpenAccount: (id: string) => void;
  onToast: (text: string) => void;
  onSignInRequired?: (href: string) => void;
};

export async function receiveConnectedAppMessage(event: MessageEvent, {
  source, app, actions, signal, handoffEmail, tenantId,
}: {
  source: Window | null | undefined;
  app: Pick<ConnectedApp, "id" | "origin" | "entryLinks">;
  actions: AppActions;
  signal: AbortSignal;
  handoffEmail?: string;
  tenantId?: string;
}) {
  if (signal.aborted || !source || event.source !== source || event.origin !== app.origin) return;
  const data = event.data;
  if (!data || typeof data !== "object" || data.openams !== 1) return;
  if (data.type === "handoff.done" && handoffEmail && tenantId && appHandoffFor(app, handoffEmail, tenantId)) {
    clearAppHandoff(handoffEmail, tenantId);
    return;
  }
  if (data.type === "open" && data.target?.kind === "account" &&
      typeof data.target.id === "string" && /^[\w-]{1,160}$/.test(data.target.id))
    actions.onOpenAccount(data.target.id);
  if (data.type === "toast" && typeof data.text === "string" && data.text.length <= 200)
    actions.onToast(data.text);
  if (data.type !== "token.request" || typeof data.requestId !== "string" ||
      !/^[\w-]{1,128}$/.test(data.requestId)) return;

  const requestId = data.requestId;
  let result: { token: string; expiresAt: string; handoff?: string } | { error: string };
  try {
    const response = await fetch(`/api/apps/${app.id}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(tenantId ? { "X-OpenAMS-Workspace": tenantId } : {}) },
      signal,
    });
    // Only a lost session warrants another sign-in. Never turn a permission
    // denial or a workspace change into a request to authenticate again.
    if (response.status === 401 && !signal.aborted && actions.onSignInRequired) {
      const hint = tenantId && /^[\w-]{1,128}$/.test(tenantId) ? "#tenant=" + tenantId : "";
      actions.onSignInRequired(app.entryLinks ? "/?entry=" + encodeURIComponent(app.id) + hint : "/");
      return;
    }
    if (!response.ok) throw new Error("App launch denied");
    const { token, expiresAt } = await response.json() as { token: string; expiresAt: string };
    const handoff = appHandoffFor(app, handoffEmail, tenantId);
    result = { token, expiresAt, ...(handoff ? { handoff } : {}) };
  } catch {
    result = { error: "Unable to open this app." };
  }
  if (!signal.aborted)
    source.postMessage({ openams: 1, type: "token.response", requestId, ...result }, app.origin);
}

export function ConnectedAppPage({
  app, onOpenAccount, onToast, handoffEmail, tenantId,
}: {
  app: ConnectedApp;
  handoffEmail?: string;
  tenantId?: string;
} & AppActions) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [signInHref, setSignInHref] = useState<string | null>(null);
  const actions = useRef({ onOpenAccount, onToast });
  const { id, origin, entryLinks } = app;
  useEffect(() => { actions.current = { onOpenAccount, onToast }; }, [onOpenAccount, onToast]);

  const sendContext = useCallback(() => {
    const target = frame.current?.contentWindow;
    const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    if (target) sendAppContext(target, { id, origin, entryLinks }, theme, handoffEmail, tenantId);
  }, [id, origin, entryLinks, handoffEmail, tenantId]);

  useEffect(() => {
    const observer = new MutationObserver(sendContext);
    observer.observe(document.documentElement, {
      attributeFilter: ["data-scheme", "data-theme"],
    });
    return () => observer.disconnect();
  }, [sendContext]);

  // Listen as soon as the frame mounts, before it can request its first token.
  useLayoutEffect(() => {
    const controller = new AbortController();
    function receive(event: MessageEvent) {
      void receiveConnectedAppMessage(event, {
        source: frame.current?.contentWindow, app: { id, origin, entryLinks },
        actions: { ...actions.current, onSignInRequired: setSignInHref },
        signal: controller.signal, handoffEmail, tenantId,
      });
    }
    window.addEventListener("message", receive);
    return () => {
      controller.abort();
      window.removeEventListener("message", receive);
    };
  }, [id, origin, entryLinks, handoffEmail, tenantId]);

  if (signInHref) return (
    <section className="agency-connected-app-sign-in" role="alert">
      <h1>Your session ended</h1>
      <p>Sign in again to return to {app.label}.</p>
      <a className="agency-button" href={signInHref}>Sign in again</a>
    </section>
  );

  return <iframe
    ref={frame}
    className="agency-connected-app-frame"
    title={app.label}
    src={app.url}
    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
    referrerPolicy="no-referrer"
    allow="clipboard-write"
    onLoad={sendContext}
  />;
}
