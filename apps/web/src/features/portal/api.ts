import type { PortalRequest, PortalSnapshot } from "@openams/contracts";
export type {
  PortalRequest,
  PortalSnapshot,
  PortalPolicy,
  PortalDocument,
  PortalAccount,
} from "@openams/contracts";
export const kindLabels = {
  certificate: "Certificate",
  change: "Policy change",
  id_card: "ID card",
  claim: "Claim notice",
  billing: "Billing question",
  profile: "Account update",
  quote: "New coverage",
  message: "Message",
};
export const statusLabels = {
  open: "Received",
  in_progress: "In progress",
  waiting: "Needs your reply",
  completed: "Completed",
};
/** Staff read "waiting" from their side of the conversation. */
export const statusLabel = (status: string, team: boolean) =>
  team && status === "waiting"
    ? "Waiting on client"
    : statusLabels[status as keyof typeof statusLabels];
/** A status change in the conversation, in the reader's words rather than the stored one. */
export const eventText = (body: string, team: boolean) => {
  const status = /^Status changed to (open|in progress|waiting|completed)\.$/
    .exec(body)?.[1]
    .replace(" ", "_");
  return status ? `Status: ${statusLabel(status, team)}` : body;
};
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((x) => x[0])
    .join("");
export const date = (value: string) =>
  new Date(
    value.length === 10 ? `${value}T12:00:00` : value,
  ).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
export const money = (cents: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(cents / 100);
export class PortalApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function api<T>(url: string, input?: unknown): Promise<T> {
  const res = await fetch(portalUrl(url), {
    method: input === undefined ? "GET" : "POST",
    headers:
      input === undefined ? undefined : { "Content-Type": "application/json" },
    body: input === undefined ? undefined : JSON.stringify(input),
    cache: "no-store",
  });
  const data = await res.json();
  if (!res.ok)
    throw new PortalApiError(
      data.message || "The request could not be completed.",
      res.status,
    );
  return data as T;
}
export async function download(id: string, team: boolean, name: string) {
  return downloadFile(
    `/api/${team ? "agency" : "portal"}/documents/${id}/content`,
    name,
  );
}
export async function downloadAccount() {
  return downloadFile("/api/portal/export", "client-portal-export.json");
}
async function downloadFile(path: string, name: string) {
  const res = await fetch(portalUrl(path));
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.message || "This file is no longer available.");
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** The API resolves this public address before checking its session's tenant. */
export function portalUrl(url: string) {
  const site =
    typeof window === "undefined"
      ? null
      : /^\/portal\/([a-z][a-z0-9-]{2,39})$/.exec(
          window.location.pathname,
        )?.[1];
  return site && site !== "team" && url.startsWith("/api/portal/")
    ? url.replace("/api/portal/", `/api/portal/${site}/`)
    : url;
}
export type RequestKind = keyof typeof kindLabels;
export type View =
  "overview" | "policies" | "documents" | "requests" | "account";
export type NewRequest = { kind: RequestKind; policyId?: string };
export type PortalActions = {
  navigate: (view: View) => void;
  create: (input: NewRequest) => void;
  select: (request: PortalRequest) => void;
  /** Reloads the portal, then shows a confirmation. */
  changed: (message: string) => Promise<void>;
};
export const accountName = (data: PortalSnapshot, id: string) =>
  data.accounts.find((a) => a.id === id)?.name || "Account";
