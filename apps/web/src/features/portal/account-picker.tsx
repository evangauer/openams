"use client";
import { useEffect, useId, useState } from "react";
import type { PortalStaffPage } from "@openams/contracts";
import { api } from "./api";

export function AccountPicker({
  value,
  selectedName,
  onChange,
  onSearchChange,
  required = false,
}: {
  value: string;
  selectedName?: string;
  onChange: (id: string, name: string) => void;
  onSearchChange?: (query: string) => void;
  required?: boolean;
}) {
  const selectId = useId();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState("");
  const [rows, setRows] = useState<PortalStaffPage["accounts"]>([]);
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
              cursor ? [...existing, ...page.accounts] : page.accounts,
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
  return (
    <div className="cp-access-picker">
      <label>
        Find an account
        <input
          type="search"
          value={query}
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
          {rows.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
          {value && selectedName && !rows.some((a) => a.id === value) && (
            <option value={value}>{selectedName}</option>
          )}
        </select>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
