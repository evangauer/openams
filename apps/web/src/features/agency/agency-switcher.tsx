"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, Loader2, MailOpen, Plus } from "lucide-react";
import { useBackCloses } from "@/components/ui/back";
import type { IdentityMe } from "./identity-model";
import { agencyInitials, agencyTone, menuFocusIndex, menuTypeaheadIndex } from "./agency-switcher-model";

type Agency = { officeLabel?: string; tenantId: string; agencyName: string };

/** An agency's initials on its own color (agency-switcher-model.ts). */
export function AgencyAvatar({ agency }: { agency: Agency }) {
  return (
    <span className="agency-switcher-avatar" data-tone={agencyTone(agency.tenantId)} aria-hidden="true">
      {agencyInitials(agency.agencyName)}
    </span>
  );
}

/** How long typed letters keep adding up before type-ahead starts over. */
const TYPEAHEAD_MS = 700;

/**
 * The agency in use, and a menu to switch to another one (menu button pattern): each of the
 * person's agencies, then adding one or opening invitations when those are offered. The
 * menu overlays what follows it, so opening it moves nothing.
 */
export function AgencySwitcher({
  me, switchTenant, addAgency, showInvitations,
}: {
  me: IdentityMe;
  switchTenant: (tenantId: string) => Promise<void>;
  addAgency?: () => void;
  showInvitations?: () => void;
}) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [focusOnOpen, setFocusOnOpen] = useState<"checked" | "last">("checked");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const menuId = useId();

  const entries: Agency[] = me.memberships ?? (me.membership ? [me.membership] : []);
  const selected = me.membership?.tenantId ?? "";
  const current = entries.find(({ tenantId }) => tenantId === selected) ?? me.membership ?? null;
  // An agency that isn't among the memberships (its access just changed) still shows as current.
  const agencies = current && !entries.some(({ tenantId }) => tenantId === selected) ? [current, ...entries] : entries;
  const searchable = agencies.length > 1;
  const noun = agencies.some(a => a.officeLabel) ? "offices" : "agencies";
  const shared = agencies.length > 0 && agencies.every(a => a.agencyName === current?.agencyName && a.officeLabel);
  const filtered = agencies.filter(a => [a.agencyName, a.officeLabel].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const name = current?.officeLabel || current?.agencyName || "Select an agency";

  const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>("[role^='menuitem']") ?? []);
  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  };

  useBackCloses(() => close(true), open);
  useEffect(() => {
    if (!open) { setQuery(""); return; }
    const list = items();
    const checked = list.findIndex((item) => item.getAttribute("aria-checked") === "true");
    if (search.current && focusOnOpen !== "last") search.current.focus();
    else list[focusOnOpen === "last" ? list.length - 1 : Math.max(checked, 0)]?.focus();
    // A press anywhere else closes the menu (mouse, pen or touch, the phone drawer included).
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, focusOnOpen]);

  async function choose(tenantId: string) {
    close(true);
    if (tenantId === selected) return;
    setError("");
    setBusy(true);
    try {
      await switchTenant(tenantId);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not switch agencies.");
    } finally {
      setBusy(false);
    }
  }

  function act(action: () => void) {
    close(false);
    action();
  }

  function onButtonKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (busy || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
    setFocusOnOpen(event.key === "ArrowUp" ? "last" : "checked");
    setOpen(true);
  }

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      // Closes the menu only, not the phone drawer it sits in.
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    // An input method uses these keys to pick what it is composing.
    if (event.nativeEvent.isComposing) return;
    const typing = event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (search.current && event.target === search.current) {
      if (event.key === "Enter") {
        event.preventDefault();
        // Enter takes the first match. With nothing typed there is no match to take, so it
        // keeps the current agency instead of switching to whichever is listed first.
        const match = query.trim() ? filtered[0]?.tenantId : selected;
        if (match) void choose(match);
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    } else if (search.current) {
      // The search field sits above the first item: arrows past either end return to it,
      // and typing on an item continues the search.
      const past = event.key === "ArrowUp" ? index === 0 : event.key === "ArrowDown" && index === list.length - 1;
      if (past || typing || event.key === "Backspace") {
        event.preventDefault();
        if (typing) setQuery((text) => text + event.key);
        else if (event.key === "Backspace") setQuery((text) => Array.from(text).slice(0, -1).join(""));
        search.current.focus();
        return;
      }
    }
    const next = menuFocusIndex(event.key, index, list.length);
    if (next !== null) {
      event.preventDefault();
      list[next]?.focus();
      return;
    }
    if (typing) {
      const now = Date.now();
      const text = (now - typed.current.at < TYPEAHEAD_MS ? typed.current.text : "") + event.key;
      typed.current = { text, at: now };
      const match = menuTypeaheadIndex(list.map((item) => item.querySelector(".agency-switcher-item-name")?.textContent?.trim() ?? ""), text,
        text.length > 1 ? index - 1 : index);
      if (match !== null) list[match]?.focus();
    }
  }

  return (
    <div className="agency-switcher" ref={root}>
      <button ref={button} type="button" className="agency-switcher-trigger"
        aria-label={`Switch agency: ${name}`} aria-haspopup="menu" aria-expanded={open} aria-controls={menuId}
        // While switching, the trigger keeps keyboard focus (aria-disabled, not disabled).
        aria-busy={busy || undefined} aria-disabled={busy || undefined}
        disabled={!agencies.length && !addAgency && !showInvitations}
        onClick={() => {
          if (busy) return;
          if (open) return close(true);
          setFocusOnOpen("checked");
          setOpen(true);
        }}
        onKeyDown={onButtonKey}>
        {current ? <AgencyAvatar agency={current} /> : <span className="agency-switcher-avatar" aria-hidden="true">?</span>}
        <span className="agency-switcher-name" data-office={current?.officeLabel ? "" : undefined} title={name}>{name}</span>
        {busy
          ? <Loader2 className="agency-switcher-chevron agency-spin" size={16} aria-hidden="true" />
          : <ChevronDown className="agency-switcher-chevron" size={16} aria-hidden="true" />}
      </button>
      <div ref={menu} id={menuId} className="agency-switcher-menu" role="menu" aria-label="Agencies"
        hidden={!open} onKeyDown={onMenuKey}>
        {searchable && <input ref={search} className="office-search" type="search"
          aria-label={`Search ${noun}`} placeholder={`Search ${noun}`} value={query} onChange={e => setQuery(e.target.value)} />}
        {shared && <strong className="office-heading">{current?.agencyName}</strong>}
        {searchable && !filtered.length && <span role="status">No {noun} found</span>}
        {filtered.map((agency) => {
          const label = agency.officeLabel ? shared ? agency.officeLabel : `${agency.officeLabel} · ${agency.agencyName}` : agency.agencyName;
          const checked = agency.tenantId === selected;
          return (
            <button key={agency.tenantId} type="button" role="menuitemradio" aria-checked={checked} tabIndex={-1}
              className="agency-switcher-item" onClick={() => void choose(agency.tenantId)}>
              <AgencyAvatar agency={agency} />
              <span className="agency-switcher-item-name" title={label}>{label}</span>
              {checked && <Check className="agency-switcher-check" size={16} aria-hidden="true" />}
            </button>
          );
        })}
        {(addAgency || showInvitations) && <div role="separator" className="agency-switcher-separator" />}
        {addAgency && (
          <button type="button" role="menuitem" tabIndex={-1} className="agency-switcher-item agency-switcher-action"
            onClick={() => act(addAgency)}>
            <span className="agency-switcher-action-icon" aria-hidden="true"><Plus size={16} /></span>
            <span className="agency-switcher-item-name">Add an agency</span>
          </button>
        )}
        {showInvitations && (
          <button type="button" role="menuitem" tabIndex={-1} className="agency-switcher-item agency-switcher-action"
            onClick={() => act(showInvitations)}>
            <span className="agency-switcher-action-icon" aria-hidden="true"><MailOpen size={16} /></span>
            <span className="agency-switcher-item-name">Agency invitations</span>
          </button>
        )}
      </div>
      {error && <p className="agency-switcher-error" role="alert">{error}</p>}
    </div>
  );
}
