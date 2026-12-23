"use client";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Search } from "lucide-react";
import { useContext, useRef, type ReactNode } from "react";
import { useTyped } from "@/components/ui/typed";
import { PortalAccent } from "./portal-theme";
import { statusLabels, type PortalRequest } from "./api";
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
  return (
    <label className="cp-search">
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
  children,
}: {
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const accent = useContext(PortalAccent);
  const returnFocus = useRef<HTMLElement | null>(null);
  const typed = useTyped(true);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="cp-overlay" />
        <Dialog.Content
          className="cp-drawer"
          data-accent={accent}
          {...typed.content}
          onOpenAutoFocus={() => {
            returnFocus.current =
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
          }}
          onCloseAutoFocus={(event) => {
            if (returnFocus.current?.isConnected) {
              event.preventDefault();
              returnFocus.current.focus();
            }
          }}
        >
          <header>
            <div>
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Description>{description}</Dialog.Description>
            </div>
            <Dialog.Close
              className="cp-icon-button"
              aria-label="Close panel"
              onClick={typed.ask}
            >
              <X size={20} />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
