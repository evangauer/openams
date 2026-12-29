"use client";
import type { PortalGrantRow, PortalStaffPage } from "@openams/contracts";
import { AccountPicker } from "./account-picker";
import { useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Clock3,
  Copy,
  Download,
  FileText,
  Link2,
  Plus,
  Send,
  Settings2,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import {
  api,
  accountName,
  date,
  download,
  kindLabels,
  sendClientFile,
  statusLabels,
  type PortalRequest,
  type PortalSnapshot,
} from "./api";
import { DOCUMENT_TYPES, isHeicName, useFileTypes } from "../photo-types";
import { Drawer, Empty, SearchBox, Status } from "./primitives";

export function RequestsPage({
  data,
  team,
  select,
}: {
  data: PortalSnapshot;
  team: boolean;
  select: (request: PortalRequest) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(20);
  const requests = data.requests.filter(
    (r) =>
      (filter === "all" || r.status === filter) &&
      `${r.title} ${kindLabels[r.kind]} ${accountName(data, r.accountId)} ${r.clientName}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  return (
    <>
      <div className="cp-toolbar">
        <div className="cp-tabs" aria-label="Request status">
          {[
            ["all", team ? "All on this page" : "All requests"],
            ...Object.entries(statusLabels),
          ].map(([key, label]) => (
            <button
              key={key}
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key);
                setLimit(20);
              }}
            >
              {team && key === "waiting" ? "Waiting on client" : label}
              <span>
                {
                  data.requests.filter((r) => key === "all" || r.status === key)
                    .length
                }
              </span>
            </button>
          ))}
        </div>
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder={
            team ? "Search this page of requests" : "Search requests"
          }
        />
      </div>
      <div className="cp-table-wrap">
        <table
          className={`cp-table ${team ? "" : "cp-phone-requests"}`}
          data-narrow={team ? "stack" : undefined}
        >
          <thead>
            <tr>
              <th>Request</th>
              {team && <th>Account</th>}
              <th>Status</th>
              <th>{team ? "Assigned to" : "With"}</th>
              <th>Updated</th>
              <th>
                <span className="cp-sr">Open</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {requests.slice(0, limit).map((r) => (
              <tr key={r.id}>
                <td>
                  <button className="cp-table-title" onClick={() => select(r)}>
                    {r.title}
                  </button>
                  <small>
                    {kindLabels[r.kind]}
                    {team && ` · ${r.clientName}`}
                  </small>
                </td>
                {team && (
                  <td data-label="Account">{accountName(data, r.accountId)}</td>
                )}
                <td data-label="Status">
                  <Status status={r.status} team={team} />
                </td>
                <td data-label={team ? "Assigned to" : "With"}>
                  {data.members.find((m) => m.id === r.ownerId)?.name ||
                    (team ? "Unassigned" : "Your agency team")}
                </td>
                <td className="cp-nowrap" data-label="Updated">
                  {date(r.updatedAt)}
                </td>
                <td>
                  <button
                    className="cp-icon-button"
                    aria-label={`Open ${r.title}`}
                    onClick={() => select(r)}
                  >
                    <ArrowRight size={17} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!requests.length && (
          <Empty
            title={
              query || filter !== "all"
                ? "No matching requests"
                : "Nothing waiting here"
            }
          >
            {query || filter !== "all"
              ? "Try a different search or status."
              : "New client requests and conversations will appear here."}
          </Empty>
        )}
      </div>
      {requests.length > limit && (
        <button
          className="cp-button cp-more"
          onClick={() => setLimit((x) => x + 20)}
        >
          Show more requests
        </button>
      )}
    </>
  );
}
export function DocumentsPage({
  data,
  team,
  changed,
}: {
  data: PortalSnapshot;
  team: boolean;
  changed: (message: string) => Promise<void>;
}) {
  const fileTypes = useFileTypes(DOCUMENT_TYPES);
  const [query, setQuery] = useState("");
  const [account, setAccount] = useState("");
  const [category, setCategory] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploadStatus, setUploadStatus] = useState("");
  const uploadId = useRef(crypto.randomUUID());
  const docs = data.documents.filter(
    (d) =>
      (!account || d.accountId === account) &&
      (!category || d.category === category) &&
      `${d.name} ${accountName(data, d.accountId)}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  async function run(id: string, fn: () => Promise<void>) {
    setError("");
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function upload() {
    if (!file) return;
    await run("upload", async () => {
      const outcome = await sendClientFile(
        uploadId.current,
        file,
        undefined,
        setUploadStatus,
      );
      setFile(null);
      uploadId.current = crypto.randomUUID();
      await changed(
        outcome === "checking"
          ? "File received. It will appear after the security scan completes."
          : "Your file was uploaded and is available to your agency.",
      );
    });
  }
  return (
    <>
      <div className="cp-toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder={
            team ? "Find a document on this page" : "Find a document"
          }
        />
        <div className="cp-filters">
          {team && (
            <select
              aria-label="Filter by account"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
            >
              <option value="">
                {team ? "All accounts on this page" : "All accounts"}
              </option>
              {data.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="Filter by document type"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">All document types</option>
            {Array.from(new Set(data.documents.map((d) => d.category))).map(
              (c) => (
                <option key={c} value={c}>
                  {c.charAt(0).toUpperCase() + c.slice(1)}
                </option>
              ),
            )}
          </select>
          {!team &&
            !data.portal?.readOnly &&
            (!data.portal || data.portal.uploads) && (
              <label className="cp-button cp-upload-label">
                <Upload size={16} />
                Choose a file
                <input
                  type="file"
                  disabled={busy === "upload"}
                  accept={fileTypes}
                  onChange={(e) => {
                    setFile(e.target.files?.[0] || null);
                    uploadId.current = crypto.randomUUID();
                    e.target.value = "";
                  }}
                />
              </label>
            )}
        </div>
      </div>
      {file && (
        <div className="cp-upload-ready">
          <FileText size={18} />
          <span>
            {file.name} · {(file.size / 1024).toFixed(0)} KB
          </span>
          <button
            className="cp-button cp-primary"
            disabled={Boolean(busy) || file.size > 20 * 1024 * 1024}
            onClick={() => void upload()}
          >
            {busy === "upload"
              ? uploadStatus || "Uploading…"
              : file.size > 20 * 1024 * 1024
                ? "Maximum 20 MB"
                : "Upload file"}
          </button>
          <button
            className="cp-icon-button"
            aria-label="Cancel upload"
            disabled={busy === "upload"}
            onClick={() => setFile(null)}
          >
            <X size={18} />
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="cp-error">
          {error}
        </p>
      )}
      {Boolean(data.pendingUploads?.length) && (
        <section className="cp-upload-activity" aria-label="Upload activity">
          <h2>Upload activity</h2>
          <p className="cp-help-text">
            Files become available after scanning. Refresh the portal to check
            progress. Showing the latest 50 uploads awaiting review or removal.
          </p>
          <div className="cp-table-wrap">
            <table
              className="cp-table"
              data-narrow={team ? "stack" : undefined}
            >
              <thead>
                <tr>
                  <th>File</th>
                  {team && <th>Account</th>}
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data
                  .pendingUploads!.filter(
                    (row) => !account || row.accountId === account,
                  )
                  .map((row) => (
                    <tr key={row.id}>
                      <td>{row.name}</td>
                      {team && (
                        <td data-label="Account">
                          {accountName(data, row.accountId)}
                        </td>
                      )}
                      <td data-label="Status">
                        {
                          {
                            uploading:
                              "Interrupted upload — select the file again",
                            queued: "Waiting for scan",
                            processing: "Scanning",
                            rejected: "File rejected — contact your agency",
                            failed: "Scan unavailable — contact your agency",
                            cancelled: "Upload cancelled",
                            recovering: "Removing incomplete upload",
                            published: "Available",
                          }[row.state]
                        }
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <div className="cp-table-wrap">
        <table
          className={`cp-table ${team ? "" : "cp-phone-documents"}`}
          data-narrow={team ? "stack" : undefined}
        >
          <thead>
            <tr>
              <th>Document</th>
              {team && <th>Account</th>}
              <th>Type</th>
              <th>Added</th>
              <th>{team ? "Client visibility" : "Size"}</th>
              <th>
                <span className="cp-sr">Download</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {docs.map((d) => (
              <tr key={d.id}>
                <td>
                  <div className="cp-file-name">
                    <FileText size={22} />
                    <div>
                      <strong>{d.name}</strong>
                      {isHeicName(d.name) && (
                        <button
                          className="cp-text-button cp-jpeg"
                          disabled={Boolean(busy)}
                          aria-label={`Download ${d.name} as JPEG`}
                          onClick={() =>
                            void run(d.id, () =>
                              download(d.id, team, d.name, true),
                            )
                          }
                        >
                          Download as JPEG
                        </button>
                      )}
                    </div>
                  </div>
                </td>
                {team && (
                  <td data-label="Account">{accountName(data, d.accountId)}</td>
                )}
                <td className="cp-capitalize" data-label="Type">
                  {d.category}
                </td>
                <td className="cp-nowrap" data-label="Added">
                  {date(d.createdAt)}
                </td>
                <td data-label={team ? "Client visibility" : "Size"}>
                  {team ? (
                    <button
                      className={`cp-share-button ${d.shared ? "cp-shared" : ""}`}
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void run(d.id, async () => {
                          await api(
                            `/api/agency/portal/documents/${d.id}/share`,
                            { shared: !d.shared },
                          );
                          await changed(
                            d.shared
                              ? "This file is now private to your team."
                              : "This file is now available to the client.",
                          );
                        })
                      }
                    >
                      {d.shared ? <Check size={14} /> : <Plus size={14} />}{" "}
                      {d.shared ? "Shared with client" : "Share with client"}
                    </button>
                  ) : (
                    `${Math.max(1, Math.round(d.bytes / 1024))} KB`
                  )}
                </td>
                <td>
                  <button
                    className="cp-icon-button"
                    disabled={Boolean(busy)}
                    aria-label={`Download ${d.name}`}
                    onClick={() =>
                      void run(d.id, () => download(d.id, team, d.name))
                    }
                  >
                    <Download size={18} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!docs.length && (
          <Empty
            title={
              query || category || account
                ? "No matching documents"
                : "Your documents will live here"
            }
          >
            Files your agency shares and files you upload will appear in this
            space.
          </Empty>
        )}
      </div>
      <p className="cp-help-text">
        {team
          ? "Only files explicitly shared here are visible to clients. Unsharing also removes download access."
          : data.portal && !data.portal.uploads
            ? "Need to send a file? Contact your agency for its secure upload instructions."
            : "PDF, images, text, CSV, email, Word, and Excel files · Up to 20 MB each"}
      </p>
    </>
  );
}
export function AccessPage({
  data,
  hosted,
  hasPreviousPage,
  openSettings,
  changed,
  lookup,
  search,
}: {
  data: PortalStaffPage;
  hosted: boolean;
  hasPreviousPage: boolean;
  openSettings: () => void;
  lookup: { email: string; accountId: string };
  search: (lookup: { email: string; accountId: string }) => void;
  changed: (message: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [query, setQuery] = useState(lookup.email);
  const [filterAccount, setFilterAccount] = useState(lookup.accountId);
  const [accountNameFilter, setAccountNameFilter] = useState("");
  const [accountSearch, setAccountSearch] = useState("");
  const [pickerKey, setPickerKey] = useState(0);
  const [inviteAccount, setInviteAccount] = useState("");
  const [reissue, setReissue] = useState<PortalGrantRow | null>(null);
  const [revoke, setRevoke] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<"manual" | "queued">("manual");
  const canManage = ["admin", "manager"].includes(data.actor?.role || "");
  // A hosted workspace has no portal metadata until its first brand save.
  const needsSetup = hosted && !data.portal?.brand.published;
  const canInvite = canManage && !needsSetup && !data.portal?.readOnly;
  const canSetUp = data.actor?.role === "admin" && !data.portal?.readOnly;
  async function invite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canInvite) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const result = await api<{
        token: string;
        url?: string;
        delivery?: "manual" | "queued";
      }>("/api/agency/portal/invitations", {
        accountId: reissue?.accountId ?? form.get("accountId"),
        ...(reissue ? { reissueGrantId: reissue.id } : {}),
        name: form.get("name"),
        email: form.get("email"),
      });
      setLink(
        result.url || `${window.location.origin}/portal#invite=${result.token}`,
      );
      setDelivery(result.delivery || "manual");
      await changed(
        result.delivery === "queued"
          ? "Invitation created and email queued. Check Email delivery for its status."
          : "Invitation created. Share the link directly with the invited contact.",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function confirmRevoke() {
    if (!revoke) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/agency/portal/invitations/${revoke}/revoke`, {});
      setRevoke(null);
      await changed("Access revoked. Existing client sessions have ended.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const grants = data.grants;
  // The lookup is what this page was loaded with; the fields may hold an unsent change.
  const filtered = Boolean(lookup.email || lookup.accountId);
  const paged = hasPreviousPage || Boolean(data.nextCursor);
  const neverInvited = !grants.length && !filtered && !paged;
  const lookupText = [
    lookup.email,
    lookup.accountId && "the selected account",
  ]
    .filter(Boolean)
    .join(" on ");
  function clearFilters() {
    setQuery("");
    setFilterAccount("");
    setAccountNameFilter("");
    setAccountSearch("");
    // The picker keeps its own search text, so start it over too.
    setPickerKey((key) => key + 1);
    if (filtered) search({ email: "", accountId: "" });
  }
  function startInvite() {
    setReissue(null);
    setInviteAccount(filterAccount);
    setOpen(true);
    setLink("");
    setError("");
    setCopied(false);
  }
  const clearButton = (
    <button type="button" className="cp-button" onClick={clearFilters}>
      Clear filters
    </button>
  );
  const inviteButton = !needsSetup && (
    <button
      type="button"
      className="cp-button cp-primary"
      disabled={!canInvite}
      title={
        canInvite
          ? undefined
          : canManage
            ? "New invitations are unavailable while your agency is read-only."
            : "An administrator or manager manages client access."
      }
      onClick={startInvite}
    >
      <Plus size={17} />
      Invite a client
    </button>
  );
  return (
    <>
      {needsSetup && (
        <div className={neverInvited ? "cp-access-empty" : "cp-access-setup"}>
          <span className="cp-big-icon">
            <Settings2 size={26} aria-hidden="true" />
          </span>
          <div>
            <h2>{data.portal ? "Your client portal is closed" : "Set up your client portal"}</h2>
            <p>
              {data.portal?.readOnly
                ? "You can review and revoke access while your agency is read-only."
                : !canSetUp
                  ? "An administrator must open the portal before you can invite clients."
                  : data.portal
                    ? "Review existing access before reopening the portal. Previous invitations and access may still be valid."
                    : "Choose your permanent portal address, add your agency details and open the portal before inviting clients."}
            </p>
          </div>
          {canSetUp && (
            <button type="button" className="cp-button cp-primary" onClick={openSettings}>
              Open portal settings <ArrowRight size={16} />
            </button>
          )}
        </div>
      )}
      {!neverInvited && (
        <div className="cp-access-bar">
          <form
            className="cp-access-filters"
            aria-label="Find client access"
            onSubmit={(e) => {
              e.preventDefault();
              search({ email: query.trim(), accountId: filterAccount });
            }}
          >
            <label>
              Contact email
              <input
                type="email"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Exact email address"
              />
            </label>
            <AccountPicker
              key={pickerKey}
              value={filterAccount}
              selectedName={accountNameFilter}
              onChange={(id, name) => {
                setFilterAccount(id);
                setAccountNameFilter(name);
              }}
              onSearchChange={setAccountSearch}
            />
            <span className="cp-access-actions">
              <button className="cp-button">Find access</button>
              {(query || accountSearch || filterAccount || filtered) &&
                !(filtered && !grants.length) &&
                clearButton}
            </span>
          </form>
          {inviteButton}
        </div>
      )}
      {error && !open && !revoke && (
        <p className="cp-error" role="alert">
          {error}
        </p>
      )}
      {grants.length > 0 ? (
        <div className="cp-table-wrap cp-access-table">
          <table className="cp-table" data-narrow="stack">
            <thead>
              <tr>
                <th>Client</th>
                <th>Account</th>
                <th>Access</th>
                <th>Expires</th>
                <th>
                  <span className="cp-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {grants.map((g) => (
                <tr key={g.id}>
                  <td>
                    <strong>{g.name}</strong>
                    <small>{g.email}</small>
                  </td>
                  <td data-label="Account">{accountName(data, g.accountId)}</td>
                  <td data-label="Access">
                    <Status status={g.state} />
                  </td>
                  <td className="cp-nowrap" data-label="Expires">
                    {date(
                      ["pending", "invite_expired"].includes(g.state)
                        ? g.inviteExpiresAt
                        : g.expiresAt,
                    )}
                  </td>
                  <td>
                    {canInvite &&
                      ["invite_expired", "grant_expired"].includes(g.state) && (
                        <button
                          className="cp-text-button"
                          onClick={() => {
                            setReissue(g);
                            setLink("");
                            setCopied(false);
                            setError("");
                            setOpen(true);
                          }}
                        >
                          Reissue invitation
                        </button>
                      )}
                    {!g.revokedAt && canManage && (
                      <button
                        className="cp-text-button cp-danger"
                        onClick={() => setRevoke(g.id)}
                      >
                        Revoke access
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : neverInvited && needsSetup ? null : (
        <div className="cp-access-empty">
          {neverInvited ? (
            <>
              <span className="cp-big-icon">
                <UserRound size={26} />
              </span>
              <h2>No clients invited yet</h2>
              <p>
                {canInvite
                  ? "Choose an account and invite your first contact. Track their invitation and manage access here."
                  : canManage
                    ? "New invitations are unavailable while your agency is read-only."
                    : "An administrator or manager can invite clients."}
              </p>
              {canInvite && inviteButton}
            </>
          ) : (
            <>
              <h2>
                {paged
                  ? "No matching contacts on this page"
                  : "No matching contacts"}
              </h2>
              <p>
                {filtered && (
                  <>
                    Looked for <strong>{lookupText}</strong>.{" "}
                  </>
                )}
                {data.nextCursor
                  ? "Check the next page for more invitations."
                  : hasPreviousPage
                    ? "Go back to review earlier results."
                    : lookup.email
                      ? "Email must match the full address exactly."
                      : "No one has been invited to this account."}
              </p>
              {filtered && clearButton}
            </>
          )}
        </div>
      )}
      <section
        className="cp-access-guide"
        aria-labelledby="client-access-guide"
      >
        <h2 id="client-access-guide">How client access works</h2>
        <dl>
          <div>
            <dt><UserRound size={16} />What clients see</dt>
            <dd>
              Contacts on the same account see all non-draft policies, shared
              files and each other’s client messages.
            </dd>
          </div>
          <div>
            <dt><Link2 size={16} />Invitation links</dt>
            <dd>
              Each link works once and expires in 24 hours.{" "}
              {hosted
                ? "Reinviting the same email replaces its access to that account."
                : "It opens only on this computer, while the local app is running."}
            </dd>
          </div>
          <div>
            <dt><Send size={16} />Sending invitations</dt>
            <dd>
              {hosted && !data.portal
                ? "Open your portal first. Creating a link requires a client account and a contact email."
                : data.portal?.mail
                  ? "Invitations enter the email queue. Check their status in Email delivery."
                  : "Copy the link and send it directly to the contact. No email goes out automatically."}
            </dd>
          </div>
          <div>
            <dt><Clock3 size={16} />Signing in</dt>
            <dd>
              {hosted
                ? "Clients verify their email. Access lasts one year. Each session lasts eight hours."
                : "Local access lasts 30 days. Each session lasts 12 hours."}
            </dd>
          </div>
        </dl>
      </section>
      {open && (
        <Drawer
          title={
            link
              ? "An invitation, ready to share"
              : reissue
                ? "Reissue invitation"
                : "Invite a client"
          }
          description="Each invitation opens one account and only its shared information."
          onClose={() => {
            if (!busy) setOpen(false);
          }}
        >
          {link ? (
            <div className="cp-drawer-body">
              <span className="cp-big-icon">
                <Link2 size={30} />
              </span>
              <p>
                {hosted
                  ? "Share this single-use link with the invited contact. They must verify the invited email address to accept it."
                  : "Copy this single-use link. It opens on this computer while the local app is running."}
              </p>
              <label>
                Invitation link
                <input
                  readOnly
                  value={link}
                  onFocus={(e) => e.target.select()}
                />
              </label>
              <button
                className="cp-button cp-primary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(link);
                    setCopied(true);
                  } catch {
                    setError("Select and copy the invitation link above.");
                  }
                }}
              >
                {copied ? <Check size={17} /> : <Copy size={17} />}{" "}
                {copied ? "Copied" : "Copy invitation link"}
              </button>
              {error && (
                <p className="cp-error" role="alert">
                  {error}
                </p>
              )}
              <p className="cp-muted">
                {delivery === "queued"
                  ? "An invitation email is queued. This does not yet confirm delivery. You may also share this link directly."
                  : "The link is shown only now. No invitation email has been sent."}
              </p>
            </div>
          ) : (
            <form className="cp-drawer-form" onSubmit={(e) => void invite(e)}>
              <div className="cp-drawer-body">
                {reissue ? (
                  <p>Account: {accountName(data, reissue.accountId)}</p>
                ) : (
                  <AccountPicker
                    required
                    value={inviteAccount}
                    selectedName={inviteAccount === filterAccount ? accountNameFilter : undefined}
                    onChange={setInviteAccount}
                  />
                )}
                <label>
                  Client name
                  <input
                    defaultValue={reissue?.name}
                    readOnly={Boolean(reissue)}
                    name="name"
                    required
                    maxLength={120}
                    autoComplete="name"
                  />
                </label>
                <label>
                  Email address
                  <input
                    defaultValue={reissue?.email}
                    readOnly={Boolean(reissue)}
                    name="email"
                    type="email"
                    required
                    maxLength={254}
                    autoComplete="email"
                  />
                </label>
                <div className="cp-callout">
                  <UserRound size={18} />
                  Check that every policy belongs to this client. All invited
                  contacts on this account can see all non-draft policies,
                  shared files and client conversations, including other contacts’ messages.
                </div>
                {error && (
                  <p className="cp-error" role="alert">
                    {error}
                  </p>
                )}
              </div>
              <footer>
                <button
                  className="cp-button"
                  type="button"
                  onClick={() => setOpen(false)}
                >
                  Cancel
                </button>
                <button className="cp-button cp-primary" disabled={busy || !canInvite}>
                  {busy ? "Creating…" : "Create invitation"}
                  <ArrowRight size={16} />
                </button>
              </footer>
            </form>
          )}
        </Drawer>
      )}
      {revoke && (
        <Drawer
          title="Revoke client access?"
          description="The invitation and all sessions for this contact will stop working immediately."
          onClose={() => {
            if (!busy) setRevoke(null);
          }}
        >
          <div className="cp-drawer-body">
            <p>
              The account’s documents and conversations will be retained. You
              can create a new invitation later.
            </p>
            {error && (
              <p className="cp-error" role="alert">
                {error}
              </p>
            )}
            <button
              className="cp-button cp-primary"
              disabled={busy}
              onClick={() => void confirmRevoke()}
            >
              {busy ? "Revoking…" : "Revoke access"}
            </button>
            <button className="cp-button" onClick={() => setRevoke(null)}>
              Keep access
            </button>
          </div>
        </Drawer>
      )}
    </>
  );
}
