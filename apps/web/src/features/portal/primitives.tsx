"use client";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Search } from "lucide-react";
import { useContext, useRef, type ReactNode } from "react";
import { useBackCloses } from "@/components/ui/back";
import { useReturnFocus } from "@/components/ui/focus";
import { useTyped } from "@/components/ui/typed";
import { PortalAccent } from "./portal-theme";
import { statusLabels, type PortalRequest } from "./api";
/** Policy statuses that read better in other words. */
const policyLabels: Record<string, string> = { nonrenewed: "Not renewed" };
export function Status({
  status,
  team = false,
}: {
  status: PortalRequest["status"] | string;
  team?: boolean;
}) {
  return (
    <span className={`cp-status cp-status-${status}`}>
      {(team && status === "waiting"
        ? "Waiting on client"
        : statusLabels[status as keyof typeof statusLabels]) ||
        policyLabels[status] ||
        status.charAt(0).toUpperCase() + status.slice(1).replaceAll("_", " ")}
    </span>
  );
}
export function Empty({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="cp-empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}
export function SearchBox({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  const inWorkspace = useContext(PortalAccent) === "workspace";
  return (
    <label className={inWorkspace ? "agency-search" : "cp-search"}>
      <Search size={17} />
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
export function Drawer({
  title,
  description,
  onClose,
  busy = false,
  carried,
  children,
}: {
  title: string;
  description: ReactNode;
  onClose: () => void;
  /** While it sends something, which only its answer ends. */
  busy?: boolean;
  /** It opens with text someone typed in the panel before it. */
  carried?: boolean;
  children: ReactNode;
}) {
  const accent = useContext(PortalAccent);
  const focus = useReturnFocus();
  const typed = useTyped(true, { busy, carried });
  const closeButton = useRef<HTMLButtonElement>(null);
  // The staff's. In the client's own portal Back leaves the page, as on any site.
  useBackCloses(() => closeButton.current?.click(), accent === "workspace");
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="cp-overlay" />
        <Dialog.Content
          className="cp-drawer"
          data-accent={accent}
          {...typed.content}
          {...focus}
        >
          <header>
            <div>
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Description>{description}</Dialog.Description>
            </div>
            <Dialog.Close
              ref={closeButton}
              className="cp-icon-button"
              aria-label="Close panel"
              onClick={typed.leave}
            >
              <X size={20} />
            </Dialog.Close>
          </header>
          {children}
          {typed.question}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
