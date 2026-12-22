"use client";

import { useState, type ReactNode } from "react";
import type { AmsRecord } from "./model";

export type Template = AmsRecord<"applicationtemplates">;
export function Original({ template }: { template: Template }) {
  return (
    <a
      className="sp-original"
      download
      href={`/api/agency/application-templates/${template.id}/content`}
    >
      Download blank PDF
    </a>
  );
}

// A commercial application can contain hundreds of widgets. Search by the
// original PDF name as well as the agency label, without mounting every editor.
export function ApplicationFields({
  fields,
  labels,
  show,
  children,
}: {
  fields: readonly { key: string; page?: number }[];
  labels: (index: number) => string;
  show?: (index: number) => boolean;
  children: (index: number) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState("");
  const [count, setCount] = useState(16);
  const pages = [...new Set(fields.flatMap((f) => f.page ?? []))].sort(
    (a, b) => a - b,
  );
  const term = query.trim().toLocaleLowerCase();
  const indices = fields
    .map((_, i) => i)
    .filter((i) => {
      const f = fields[i];
      return (
        (!show || show(i)) &&
        (!page || String(f.page) === page) &&
        (!term ||
          [f.key, labels(i)].join(" ").toLocaleLowerCase().includes(term))
      );
    });
  return (
    <>
      <div className="af-find">
        <label className="agency-field">
          <span>Find a field</span>
          <input
            type="search"
            placeholder="Name or PDF key"
            value={query}
            onChange={(e) => {
              setCount(16);
              setQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
        </label>
        {pages.length > 0 && (
          <label className="agency-field">
            <span>Printed page</span>
            <select
              value={page}
              onChange={(e) => {
                setCount(16);
                setPage(e.target.value);
              }}
            >
              <option value="">All pages</option>
              {pages.map((p) => (
                <option key={p} value={p}>
                  Page {p}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {indices.slice(0, count).map((i) => (
        <div className="af-row" key={i}>
          {children(i)}
        </div>
      ))}
      {!indices.length && (
        <p className="op-hint">No matching fields. Check your filters.</p>
      )}
      {indices.length > count && (
        <button
          type="button"
          className="agency-button"
          onClick={() => setCount((n) => n + 16)}
        >
          Show more fields · {indices.length - count} left
        </button>
      )}
    </>
  );
}
