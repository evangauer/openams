"use client";
import { useEffect, useId, useState } from "react";
import type { PortalStaffPage } from "@openams/contracts";
import { api } from "./api";

type Account = Pick<PortalStaffPage["accounts"][number], "id" | "name">;
const byName = (a: Account, b: Account) => a.name.localeCompare(b.name);
const choices = (accounts: Account[]) =>
  accounts.map((a) => (
    <option key={a.id} value={a.id}>
      {a.name}
    </option>
  ));

/** One account out of any number: a search, and a list of what it found. */
export function AccountPicker({
  value,
  selectedName,
  onChange,
  onSearchChange,
  required = false,
  disabled = false,
  withAccess = [],
}: {
  value: string;
  selectedName?: string;
  onChange: (id: string, name: string) => void;
  onSearchChange?: (query: string) => void;
  required?: boolean;
  disabled?: boolean;
  /** Accounts whose clients can open the portal, listed first until someone searches. */
  withAccess?: Account[];
}) {
  const selectId = useId();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState("");
  const [rows, setRows] = useState<Account[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let current = true;
    setLoading(true);
    const timer = setTimeout(
      () => {
        const params = new URLSearchParams({ query });
        if (cursor) params.set("cursor", cursor);
        api<PortalStaffPage>(`/api/agency/portal/sections/accounts?${params}`)
          .then((page) => {
            if (!current) return;
            setRows((existing) =>
              [...(cursor ? existing : []), ...page.accounts].sort(byName),
            );
            setNext(page.nextCursor);
            setError("");
          })
          .catch((e) => {
            if (current) setError(e.message);
          })
          .finally(() => {
            if (current) setLoading(false);
          });
      },
      query ? 250 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, cursor]);
  const first = query ? [] : [...withAccess].sort(byName);
  const others = rows.filter((a) => !first.some((b) => b.id === a.id));
  return (
    <div className="cp-access-picker">
      <label>
        Find an account
        <input
          type="search"
          value={query}
          placeholder="Search by name"
          disabled={disabled}
          onChange={(e) => {
            setQuery(e.target.value);
            onSearchChange?.(e.target.value);
            setCursor("");
            setRows([]);
            setNext(null);
            onChange("", "");
          }}
        />
      </label>
      <div className="cp-access-account">
        <div>
          <label htmlFor={selectId}>Account</label>
          {next && (
            <button
              type="button"
              className="cp-text-button"
              disabled={loading}
              onClick={() => setCursor(next)}
            >
              More accounts
            </button>
          )}
        </div>
        <select
          id={selectId}
          name="accountId"
          required={required || !!query}
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value, e.target.selectedOptions[0].text)}
        >
          <option value="">
            {query && !loading && !rows.length
              ? "No matching accounts"
              : required || query
                ? "Choose an account"
                : "All accounts"}
          </option>
          {first.length ? (
            <>
              <optgroup label="With portal access">{choices(first)}</optgroup>
              {others.length > 0 && (
                <optgroup label="Accounts">{choices(others)}</optgroup>
              )}
            </>
          ) : (
            choices(others)
          )}
          {value &&
            selectedName &&
            ![...first, ...others].some((a) => a.id === value) && (
              <option value={value}>{selectedName}</option>
            )}
        </select>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
