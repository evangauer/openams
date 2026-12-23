"use client";
import { useEffect, useRef, type ReactNode } from "react";

/**
 * Why a form was not saved. In a long form it can stand out of sight of the button that was
 * pressed, which stays in place, so it is brought into view. Otherwise nothing seems to happen.
 */
export function FormError({
  message,
  children,
}: {
  message: string;
  children?: ReactNode;
}) {
  const note = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (message) note.current?.scrollIntoView({ block: "nearest" });
  }, [message]);
  return message ? (
    <div className="agency-form-error" role="alert" ref={note}>
      {message}
      {children}
    </div>
  ) : null;
}
