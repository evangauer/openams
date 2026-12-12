"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import type { ConnectedApp } from "@/lib/connected-apps";

/** What the workspace tells a person before an app's interest page learns who they are. */
export const interestShareNote = (label: string) =>
  `Shares your name, email, agency and role with ${label}.`;

/**
 * One message from an app's interest page (docs/connected-apps.md, "Showing interest"). The
 * page may ask for an assertion of who is interested, or to be closed; anything else, or
 * anything from another window or origin, is ignored.
 */
export async function receiveInterestMessage(event: MessageEvent, {
  source, app, origin, signal, close, request = fetch,
}: {
  source: Window | null | undefined;
  app: Pick<ConnectedApp, "id">;
  /** The interest page's origin. */
  origin: string;
  signal: AbortSignal;
  close: () => void;
  request?: typeof fetch;
}) {
  if (signal.aborted || !source || event.source !== source || event.origin !== origin) return;
  const data = event.data;
  if (!data || typeof data !== "object" || data.openams !== 1) return;
  if (data.type === "close") {
    close();
    return;
  }
  if (data.type !== "interest.request" || typeof data.requestId !== "string" ||
      !/^[\w-]{1,128}$/.test(data.requestId)) return;

  const requestId = data.requestId;
  let result: { token: string; expiresAt: string } | { error: string };
  try {
    const response = await request(`/api/apps/${app.id}/interest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
    });
    if (!response.ok) throw new Error("Interest denied");
    const { token, expiresAt } = await response.json() as { token: string; expiresAt: string };
    result = { token, expiresAt };
  } catch {
    result = { error: "Unable to share your details right now." };
  }
  if (!signal.aborted)
    source.postMessage({ openams: 1, type: "interest.response", requestId, ...result }, origin);
}

/**
 * An app's interest page in a pop-up over its preview. The person chose to open it from a
 * button that says what it shares; the page gets an assertion only when it asks for one.
 */
export function InterestDialog({ app, open, onClose }: {
  app: ConnectedApp;
  open: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const page = app.preview?.interest;
  const origin = page ? new URL(page.url).origin : "";
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);

  // Listen before the frame can ask for its first assertion.
  useLayoutEffect(() => {
    if (!open || !page) return;
    const controller = new AbortController();
    function receive(event: MessageEvent) {
      void receiveInterestMessage(event, {
        source: frame.current?.contentWindow, app, origin, signal: controller.signal,
        close: () => closeRef.current(),
      });
    }
    window.addEventListener("message", receive);
    return () => {
      controller.abort();
      window.removeEventListener("message", receive);
    };
  }, [open, page, app, origin]);

  if (!page) return null;
  const sendContext = () => {
    const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    frame.current?.contentWindow?.postMessage({ openams: 1, type: "context", theme }, origin);
  };
  return (
    <dialog ref={dialog} className="agency-interest" aria-labelledby="agency-interest-title"
      onClose={() => closeRef.current()}
      onClick={(event) => { if (event.target === dialog.current) closeRef.current(); }}>
      <div className="agency-interest-head">
        {app.logo && <img className="agency-interest-logo" src={app.logo} alt="" aria-hidden="true" width={28} height={28} />}
        <div>
          <h2 id="agency-interest-title">{app.label}</h2>
          <p>{interestShareNote(app.label)}</p>
        </div>
        <button type="button" className="agency-interest-close" onClick={() => closeRef.current()} aria-label="Close">
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <iframe ref={frame} className="agency-interest-frame" src={page.url} title={`${app.label}: ${page.label}`}
          referrerPolicy="no-referrer" onLoad={sendContext}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox" />
      )}
    </dialog>
  );
}
