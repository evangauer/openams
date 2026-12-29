import type { PortalRequest, PortalSnapshot } from "@openams/contracts";
import { workspaceHeaders } from "../agency/workspace-tenant";
export type {
  PortalRequest,
  PortalSnapshot,
  PortalPolicy,
  PortalDocument,
  PortalAccount,
  PortalUpload,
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
/**
 * Staff requests name the agency their tab displays, like the rest of the workspace, so
 * a tab left open across an agency switch is refused instead of reaching the other
 * agency's portal. A client's requests never carry it.
 */
const staffHeaders = (url: string, headers?: HeadersInit) =>
  url.startsWith("/api/agency/") ? workspaceHeaders(headers) : headers;
export async function api<T>(url: string, input?: unknown): Promise<T> {
  const res = await fetch(portalUrl(url), {
    method: input === undefined ? "GET" : "POST",
    headers: staffHeaders(
      url,
      input === undefined ? undefined : { "Content-Type": "application/json" },
    ),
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
export async function download(
  id: string,
  team: boolean,
  name: string,
  asJpeg = false,
) {
  return downloadFile(
    `/api/${team ? "agency" : "portal"}/documents/${id}/content${asJpeg ? "?as=jpeg" : ""}`,
    asJpeg ? name.replace(/\.hei[cf]$/i, "") + ".jpg" : name,
  );
}
/** Where a file sent with a reply is filed on the account, by what the request is about. */
const attachmentCategory: Partial<Record<PortalRequest["kind"], string>> = {
  certificate: "certificate",
  id_card: "policy",
  billing: "billing",
  claim: "claims",
};
/**
 * Files a staff member's attachment to the request's account. The upload ID makes a
 * retry return the same document instead of filing a second copy.
 */
export async function attachFile(
  request: PortalRequest,
  uploadId: string,
  file: File,
) {
  const query = new URLSearchParams({
    commandId: uploadId,
    category: attachmentCategory[request.kind] ?? "correspondence",
    description: `Sent with a reply to the client portal request "${request.title}".`,
    ...(request.policyId ? { policyId: request.policyId } : {}),
  });
  const res = await fetch(
    `/api/agency/accounts/${request.accountId}/documents?${query}`,
    {
      method: "POST",
      headers: workspaceHeaders({
        "Content-Type": "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name),
      }),
      body: file,
    },
  );
  const result = await res.json().catch(() => ({}));
  const document = (
    result.records as { id: string; kind: string }[] | undefined
  )?.find((record) => record.kind === "documents");
  if (!res.ok || !document)
    throw new Error(result.message || `${file.name} could not be attached.`);
  return document.id;
}
const unconfirmedUpload =
  "Upload unconfirmed. Check your connection and try sending the same file again.";

/** A retry can return the scan's final state if the first acknowledgment was lost. */
export function clientUploadOutcome(
  status: number,
  result: {
    id?: string;
    message?: string;
    upload?: { id?: string; state?: string };
  } | null,
  uploadId: string,
): "sent" | "checking" {
  if (status === 200 && result?.id) return "sent";
  if (status === 202 && result?.upload?.id === uploadId) {
    switch (result.upload.state) {
      case "published":
        return "sent";
      case "queued":
      case "processing":
        return "checking";
      case "rejected":
        throw new Error(
          "This file could not be accepted. Choose a different file or contact your agency.",
        );
      case "failed":
      case "cancelled":
      case "recovering":
        throw new Error(
          "This upload could not be completed. Remove the file and attach it again to start a new upload.",
        );
    }
  }
  throw new PortalApiError(result?.message || unconfirmedUpload, status);
}

/**
 * Sends a client's file to their agency; into a conversation when one is named. The
 * upload ID makes trying again safe. "checking": a published portal scans the file
 * before anyone can open it.
 */
export function sendClientFile(
  uploadId: string,
  file: File,
  requestId?: string,
  onProgress?: (label: string) => void,
): Promise<"sent" | "checking"> {
  const query = new URLSearchParams({
    id: uploadId,
    ...(requestId ? { request: requestId } : {}),
  });
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let timer: number;
    const watchForStall = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => xhr.abort(), delay);
    };
    xhr.upload.onprogress = ({ loaded, total, lengthComputable }) => {
      watchForStall(30_000);
      if (lengthComputable && total > 0)
        onProgress?.(`Uploading ${Math.floor((loaded / total) * 100)}%`);
    };
    xhr.upload.onload = () => {
      onProgress?.("Confirming upload…");
      watchForStall(60_000);
    };
    xhr.onerror = xhr.onabort = () => reject(new Error(unconfirmedUpload));
    xhr.onload = () => {
      try {
        resolve(clientUploadOutcome(xhr.status, xhr.response, uploadId));
      } catch (error) {
        reject(error);
      }
    };
    xhr.onloadend = () => window.clearTimeout(timer);
    xhr.open("POST", portalUrl(`/api/portal/documents?${query}`));
    xhr.responseType = "json";
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    onProgress?.("Uploading 0%");
    xhr.send(file);
    watchForStall(30_000);
  });
}
/** Auto ID cards for one policy, drawn fresh from the agency's record. */
export async function downloadIdCards(policyId: string, name: string) {
  return downloadFile(`/api/portal/id-cards/${policyId}`, name);
}
/** What the client would download, for staff to check before offering it. */
export async function downloadIdCardPreview(policyId: string, name: string) {
  return downloadFile(`/api/agency/portal/id-cards/${policyId}/preview`, name);
}
export async function downloadAccount() {
  return downloadFile("/api/portal/export", "client-portal-export.json");
}
async function downloadFile(path: string, name: string) {
  const res = await fetch(portalUrl(path), { headers: staffHeaders(path) });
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
  | "overview"
  | "policies"
  | "documents"
  | "requests"
  | "account";
export type NewRequest = { kind: RequestKind; policyId?: string; subject?: string };
export type PortalActions = {
  navigate: (view: View) => void;
  create: (input: NewRequest) => void;
  select: (request: PortalRequest) => void;
  /** Reloads the portal, then shows a confirmation. */
  changed: (message: string) => Promise<void>;
};
export const accountName = (data: PortalSnapshot, id: string) =>
  data.accounts.find((a) => a.id === id)?.name || "Account";
