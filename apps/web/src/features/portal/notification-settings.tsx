"use client";
import { useState } from "react";
import { Bell } from "lucide-react";
import type {
  PortalNotificationOptions,
  PortalNotificationSettings,
} from "@openams/contracts";
import { api, PortalApiError } from "./api";
import { Drawer } from "./primitives";

type Props = {
  options: PortalNotificationOptions;
  changed: (message: string) => Promise<void>;
};

export function NotificationSettings({ options, changed }: Props) {
  const [open, setOpen] = useState(false);
  const { members, settings, mailEnabled, readOnly } = options;
  const ids = settings.unassignedMemberIds;
  const recipients =
    ids === null ? members : members.filter((m) => ids.includes(m.id));
  const summary =
    ids === null
      ? `All eligible team members (${members.length})`
      : recipients.length > 2
        ? `${recipients.length} selected team members`
        : recipients.map((m) => m.name || m.email).join(", ");
  return (
    <section className="cp-notifications" aria-label="New request emails">
      <Bell size={20} aria-hidden />
      <div>
        <h2>New request emails</h2>
        {summary && <p>{summary}</p>}
        {!mailEnabled && (
          <p>
            Portal email is off.
            {!readOnly && " You can set recipients in advance."}
          </p>
        )}
        {recipients.length === 0 ? (
          <p className="cp-danger" role="alert">
            No eligible recipients. Check the Service inbox until you choose
            someone.
          </p>
        ) : recipients.length > 100 ? (
          <p className="cp-danger" role="alert">
            Choose up to 100 people to receive these emails.
          </p>
        ) : ids && recipients.length < ids.length ? (
          <p className="cp-danger" role="alert">
            Some selected people are no longer eligible.
          </p>
        ) : null}
      </div>
      <button type="button" className="cp-button" onClick={() => setOpen(true)}>
        {readOnly ? "View recipients" : "Choose recipients"}
      </button>
      {open && (
        <RecipientPicker
          options={options}
          changed={changed}
          close={() => setOpen(false)}
        />
      )}
    </section>
  );
}

function RecipientPicker({
  options,
  changed,
  close,
}: Props & { close: () => void }) {
  const { members, mailEnabled, readOnly } = options;
  // Keep the version the admin actually opened, even after a background refresh.
  const [initial] = useState(options.settings);
  const [all, setAll] = useState(initial.unassignedMemberIds === null);
  const [ids, setIds] = useState(initial.unassignedMemberIds ?? []);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const search = query.trim().toLowerCase();
  const visible = members.filter((m) =>
    `${m.name} ${m.email}`.toLowerCase().includes(search),
  );
  const selectedIds = new Set(ids);
  const selected = members
    .filter((m) => selectedIds.has(m.id))
    .map((m) => m.id);
  const count = all ? members.length : selected.length;
  const invalid = count < 1 || count > 100;
  const stale =
    error instanceof PortalApiError && [409, 422].includes(error.status);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (readOnly || busy || invalid || stale) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/agency/portal/notifications", {
        version: initial.version,
        unassignedMemberIds: all ? null : selected,
      } satisfies PortalNotificationSettings);
      close();
      await changed("Notification recipients saved.");
    } catch (e) {
      setError(e as Error);
      setBusy(false);
    }
  }
  return (
    <Drawer
      title="New request emails"
      description="Choose who gets email for unassigned requests and files that pass their security check."
      onClose={close}
      busy={busy}
    >
      <form className="cp-drawer-form" onSubmit={save}>
        <div className="cp-drawer-body">
          <fieldset className="cp-choices" disabled={readOnly || busy}>
            <legend>Send to</legend>
            <label>
              <input
                type="radio"
                name="recipients"
                checked={all}
                onChange={() => setAll(true)}
              />
              <span>
                <strong>All eligible team members</strong>
                <small>
                  Includes new admins, managers and members as they join.
                </small>
              </span>
            </label>
            <label>
              <input
                type="radio"
                name="recipients"
                checked={!all}
                onChange={() => setAll(false)}
              />
              <span>
                <strong>Selected team members</strong>
                <small>Only the people you choose below.</small>
              </span>
            </label>
          </fieldset>
          <fieldset className="cp-choices cp-recipients" disabled={busy}>
            <legend aria-live="polite">
              {all
                ? `Eligible team members (${count})`
                : `${count} of ${members.length} selected`}
            </legend>
            {(members.length > 8 || query) && (
              <input
                aria-label="Find a team member"
                type="search"
                placeholder="Search by name or email"
                value={query}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.preventDefault();
                }}
                onChange={(event) => setQuery(event.target.value)}
              />
            )}
            {visible.map((m) => (
              <label key={m.id}>
                <input
                  type="checkbox"
                  checked={all || selectedIds.has(m.id)}
                  disabled={all || readOnly}
                  onChange={(event) =>
                    setIds(
                      event.target.checked
                        ? [...ids, m.id]
                        : ids.filter((id) => id !== m.id),
                    )
                  }
                />
                <span>
                  <strong>{m.name}</strong>
                  <small>{m.email}</small>
                </span>
                <small className="cp-capitalize">{m.role}</small>
              </label>
            ))}
            {!visible.length && (
              <p className="cp-muted">No matching team members.</p>
            )}
          </fieldset>
          <p className="cp-help-text">
            When a request has an active owner, only they get follow-up emails.
            Everyone with access can still use the Service inbox.
          </p>
          {!mailEnabled && (
            <p className="cp-callout">
              Portal email is off.
              {!readOnly && " Saving this list won’t turn it on."}
            </p>
          )}
        </div>
        {error && (
          <div className="cp-error" role="alert">
            {error.message}
            {stale && (
              <button
                type="button"
                onClick={() => {
                  close();
                  void changed("");
                }}
              >
                Reload recipients
              </button>
            )}
          </div>
        )}
        <footer className="cp-recipient-actions">
          {invalid && (
            <span className="cp-muted" role="status">
              {count > 100
                ? "Choose up to 100 people."
                : "Choose at least one person."}
            </span>
          )}
          <button
            type="button"
            className="cp-button"
            onClick={close}
            disabled={busy}
          >
            {readOnly ? "Close" : "Cancel"}
          </button>
          {!readOnly && (
            <button
              className="cp-button cp-primary"
              disabled={busy || invalid || stale}
            >
              {busy ? "Saving…" : "Save recipients"}
            </button>
          )}
        </footer>
      </form>
    </Drawer>
  );
}
