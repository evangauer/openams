"use client";
// Which of an account's files its clients can open in their portal, and changing that.
import { useEffect, useState } from "react";
import { Check, Plus } from "lucide-react";
import { request, type AgencySession, type AmsRecord } from "./model";

/** Undefined until it is known, and for an agency or a person without the portal. */
export function useSharedFiles(
  account: AmsRecord<"accounts">,
  /** How many files the account has: a client may have sent, and so shared, a new one. */
  count: number,
  session: AgencySession,
) {
  const on =
    Boolean(session.portalEnabled) &&
    session.writableKinds.includes("documents") &&
    account.data.status !== "archived";
  const [shared, setShared] = useState<ReadonlySet<string>>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!on) return;
    const leaving = new AbortController();
    request<{ shared: string[] }>(`portal/accounts/${account.id}/shared`, {
      signal: leaving.signal,
    }).then(
      (result) => {
        setShared(new Set(result.shared));
        setFailed(false);
      },
      () => {
        if (!leaving.signal.aborted) setFailed(true);
      },
    );
    return () => leaving.abort();
  }, [on, account.id, count]);
  return {
    shared,
    failed,
    changed: (id: string, share: boolean) =>
      setShared((before) => {
        const now = new Set(before);
        if (share) now.add(id);
        else now.delete(id);
        return now;
      }),
  };
}

export function ShareFile({
  file,
  shared,
  changed,
}: {
  file: AmsRecord<"documents">;
  shared: boolean;
  changed: (id: string, share: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request(`portal/documents/${file.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shared: !shared }),
      });
      changed(file.id, !shared);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "That didn’t work. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="account-share"
        data-shared={shared || undefined}
        // Still in reach while it saves, so the keyboard keeps its place.
        aria-disabled={busy}
        title={shared ? "Stop sharing it" : undefined}
        onClick={() => void change()}
      >
        {shared ? (
          <Check size={13} aria-hidden="true" />
        ) : (
          <Plus size={13} aria-hidden="true" />
        )}
        {shared ? "Shared with client" : "Share with client"}
        <span className="sr-only">: {file.data.name}</span>
      </button>
      {error && (
        <small role="alert" className="account-share-error">
          {error}
        </small>
      )}
    </>
  );
}
