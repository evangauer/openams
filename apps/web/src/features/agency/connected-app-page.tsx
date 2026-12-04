"use client";

import { useEffect, useRef } from "react";
import { sendListingContext } from "./listing-entry";
import type { ConnectedApp } from "@/lib/connected-apps";

export function ConnectedAppPage({
  app, onOpenAccount, onToast, handoffEmail, tenantId,
}: {
  app: ConnectedApp;
  handoffEmail?: string;
  tenantId?: string;
  onOpenAccount: (id: string) => void;
  onToast: (text: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const actions = useRef({ onOpenAccount, onToast });
  useEffect(() => { actions.current = { onOpenAccount, onToast }; }, [onOpenAccount, onToast]);

  useEffect(() => {
    const controller = new AbortController();
    async function receive(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || source !== event.source || event.origin !== app.origin) return;
      const data = event.data;
      if (!data || typeof data !== "object" || data.openams !== 1) return;
      if (data.type === "open" && data.target?.kind === "account" &&
          typeof data.target.id === "string" && /^[\w-]{1,160}$/.test(data.target.id))
        actions.current.onOpenAccount(data.target.id);
      if (data.type === "toast" && typeof data.text === "string" && data.text.length <= 200)
        actions.current.onToast(data.text);
      if (data.type !== "token.request" || typeof data.requestId !== "string" ||
          !/^[\w-]{1,128}$/.test(data.requestId)) return;

      const requestId = data.requestId;
      let result: { token: string; expiresAt: string } | { error: string };
      try {
        const response = await fetch(`/api/apps/${app.id}/token`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(tenantId ? { "X-OpenAMS-Workspace": tenantId } : {}) },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("App launch denied");
        const body = await response.json() as { token: string; expiresAt: string };
        result = { token: body.token, expiresAt: body.expiresAt };
      } catch {
        result = { error: "Unable to open this app." };
      }
      if (!controller.signal.aborted)
        source.postMessage({ openams: 1, type: "token.response", requestId, ...result }, app.origin);
    }
    window.addEventListener("message", receive);
    return () => {
      controller.abort();
      window.removeEventListener("message", receive);
    };
  }, [app.id, app.origin, tenantId]);

  return <iframe
    ref={frame}
    className="agency-connected-app-frame"
    title={app.label}
    src={app.url}
    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
    referrerPolicy="no-referrer"
    allow="clipboard-write"
    onLoad={() => {
      const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      const target = frame.current?.contentWindow;
      if (target) sendListingContext(target, app, theme, handoffEmail);
    }}
  />;
}
