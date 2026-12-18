"use client";
import { useEffect, useState } from "react";
import type { PortalStaffPage } from "@openams/contracts";
import { api } from "./api";

export function AccountPicker({
  value,
  onChange,
  required = false,
}: {
  value: string;
  onChange: (id: string) => void;
  required?: boolean;
}) {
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
    <div>
      <label>
        Find an account
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor("");
            setRows([]);
            setNext(null);
            onChange("");
          }}
        />
      </label>
      <label>
        Account
        <select
          name="accountId"
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">
            {required ? "Choose an account" : "All accounts"}
          </option>
          {rows.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
          {value && !rows.some((a) => a.id === value) && (
            <option value={value}>{value}</option>
          )}
        </select>
      </label>
      {next && (
        <button
          type="button"
          disabled={loading}
          onClick={() => setCursor(next)}
        >
          More accounts
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
