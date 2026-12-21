"use client";
import { useState } from "react";

const STEP = 200;
/** Draws a long table a stretch at a time. Counts still come from every row. */
export function useRowWindow<T>(rows: T[]) {
  const [size, setSize] = useState(STEP);
  return {
    shown: rows.length > size ? rows.slice(0, size) : rows,
    more: rows.length > size && (
      <button
        type="button"
        className="agency-button agency-history-more"
        onClick={() => setSize((n) => n + STEP)}
      >
        Show {Math.min(STEP, rows.length - size)} more ·{" "}
        {(rows.length - size).toLocaleString("en-US")} not shown
      </button>
    ),
  };
}
