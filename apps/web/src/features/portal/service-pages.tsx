"use client";
import type { PortalGrantRow, PortalStaffPage } from "@openams/contracts";
import { AccountPicker } from "./account-picker";
import { useState } from "react";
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
  UserRound,
} from "lucide-react";
import {
  api,
  accountName,
  date,
  download,
  kindLabels,
  statusLabel,
  statusLabels,
  type PortalRequest,
  type PortalSnapshot,
} from "./api";
import { isHeicName } from "../photo-types";
import { Drawer, Empty, SearchBox, Status } from "./primitives";
import { useKept } from "../agency/list-filters";
import { refusedBecause } from "./upload-status";

/** Requests from every client, a page at a time. */
export function RequestsPage({
  data,
  select,
}: {
  data: PortalSnapshot;
  select: (request: PortalRequest) => void;
}) {
  const [query, setQuery] = useKept("requests", "");
  const [filter, setFilter] = useKept("request status", "all");
  const [limit, setLimit] = useKept("requests shown", 20);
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
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Search this page of requests"
        />
        {/* Not tabs: the page has a row of those above this. */}
        <select
          aria-label="Request status"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setLimit(20);
          }}
        >
          {["all", ...Object.keys(statusLabels)].map((key) => {
            const count = data.requests.filter((r) => key === "all" || r.status === key).length;
            return (
              <option key={key} value={key}>
                {`${key === "all" ? "All on this page" : statusLabel(key, true)} (${count})`}
              </option>
            );
          })}
        </select>
      </div>
      <div className="cp-table-wrap">
        <table className="cp-table" data-narrow="stack">
          <thead>
            <tr>
              <th>Request</th>
              <th>Account</th>
              <th>Status</th>
              <th>Assigned to</th>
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
                    {kindLabels[r.kind]}&nbsp;· {r.clientName}
                  </small>
                </td>
                <td data-label="Account">{accountName(data, r.accountId)}</td>
                <td data-label="Status">
                  <Status status={r.status} team />
                </td>
                <td data-label="Assigned to">
                  {data.members.find((m) => m.id === r.ownerId)?.name ||
                    "Unassigned"}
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
/** Every account's files, newest first, with the choice of which its clients can open. */
export function DocumentsPage({
  data,
  changed,
  accountId,
  chooseAccount,
}: {
  data: PortalSnapshot;
  changed: (message: string) => Promise<void>;
  /** The account the listed files belong to; empty for every account. */
  accountId: string;
  chooseAccount: (accountId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [account, setAccount] = useState({ id: accountId, name: "" });
  const [category, setCategory] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const docs = data.documents.filter(
    (d) =>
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
  return (
    <>
      <div className="cp-access-bar">
        <div className="cp-access-filters cp-file-filters">
          <AccountPicker
            value={account.id}
            selectedName={account.name}
            onChange={(id, name) => {
              setAccount({ id, name });
              if (id === accountId) return;
              setCategory("");
              chooseAccount(id);
            }}
          />
          <label>
            File name
            <input
              type="search"
              value={query}
              placeholder="On this page"
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label>
            Type
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">All types</option>
              {Array.from(new Set(data.documents.map((d) => d.category))).map(
                (c) => (
                  <option key={c} value={c}>
                    {c.charAt(0).toUpperCase() + c.slice(1)}
                  </option>
                ),
              )}
            </select>
          </label>
        </div>
      </div>
      {error && (
        <p role="alert" className="cp-error">
          {error}
        </p>
      )}
      {Boolean(data.pendingUploads?.length) && (
        <section
          className="cp-upload-activity"
          aria-label="Sent by clients, not filed yet"
        >
          <h2>Sent by clients, not filed yet</h2>
          <p className="cp-help-text">
            A client’s file goes to their account once it passes a security
            check. These haven’t: the latest 50 from the past two weeks.
          </p>
          <div className="cp-table-wrap">
            <table className="cp-table" data-narrow="stack">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Account</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.pendingUploads!.map((row) => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    <td data-label="Account">
                      {accountName(data, row.accountId)}
                    </td>
                    <td data-label="Status">
                      {refusedBecause(row, "team") ||
                        {
                          uploading: "The client's upload did not finish",
                          queued: "Waiting for its security check",
                          processing: "Being checked",
                          rejected: "It did not pass the security check",
                          failed: "The security check could not be completed",
                          cancelled: "Upload cancelled",
                          recovering: "Removing incomplete upload",
                          published: "Available",
                        }[row.state]}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <p className="cp-help-text cp-help-lead">
        Clients see only the files you share. Unsharing a file also stops them
        downloading it.
      </p>
      <div className="cp-table-wrap">
        <table className="cp-table" data-narrow="stack">
          <thead>
            <tr>
              <th>Document</th>
              <th>Account</th>
              <th>Type</th>
              <th>Added</th>
              <th>Client visibility</th>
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
                              download(d.id, true, d.name, true),
                            )
                          }
                        >
                          Download as JPEG
                        </button>
                      )}
                    </div>
                  </div>
                </td>
                <td data-label="Account">{accountName(data, d.accountId)}</td>
                <td className="cp-capitalize" data-label="Type">
                  {d.category}
                </td>
                <td className="cp-nowrap" data-label="Added">
                  {date(d.createdAt)}
                </td>
                <td data-label="Client visibility">
                  <button
                    className={`cp-share-button ${d.shared ? "cp-shared" : ""}`}
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void run(d.id, async () => {
                        await api(`/api/agency/portal/documents/${d.id}/share`, {
                          shared: !d.shared,
                        });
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
                </td>
                <td>
                  <button
                    className="cp-icon-button"
                    disabled={Boolean(busy)}
                    aria-label={`Download ${d.name}`}
                    onClick={() =>
                      void run(d.id, () => download(d.id, true, d.name))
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
              query || category
                ? "No matching files on this page"
                : accountId
                  ? "No files on this account"
                  : "No files yet"
            }
          >
            {accountId
              ? "Add a file on the account, then share it with its clients here."
              : "Files on your accounts appear here, so you can choose which ones clients can open."}
          </Empty>
        )}
      </div>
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
              Contacts on the same account see its policies past draft, its
              shared files and each other’s messages. You can hide a policy
              under Policies & self-service.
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
          busy={busy}
          onClose={() => setOpen(false)}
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
          busy={busy}
          onClose={() => setRevoke(null)}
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
