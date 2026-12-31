"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useBackCloses } from "./back";
import { useTyped } from "./typed";

const cx = (...names: Array<string | false | null | undefined>) =>
  names.filter(Boolean).join(" ");

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

/** Drawn inside the window, so all of this lasts exactly as long as it is open. */
function WindowClose({
  leave,
  shown,
}: {
  leave: ReturnType<typeof useTyped>["leave"];
  shown: boolean;
}) {
  const button = React.useRef<HTMLButtonElement>(null);
  // Back is a press on the close button, so it asks about unsaved text too. A window
  // that has none, such as one with a save still unconfirmed, stays open.
  useBackCloses(() => button.current?.click());
  // The keyboard goes back to where it was. Radix does that only for its own triggers.
  const [from] = React.useState(() => document.activeElement as HTMLElement);
  React.useEffect(
    () => () => {
      setTimeout(() => {
        if (document.activeElement === document.body)
          from.focus({ preventScroll: true });
      });
    },
    [from],
  );
  if (!shown) return null;
  return (
    <DialogPrimitive.Close
      ref={button}
      className="ui-dialog-close"
      aria-label="Close"
      onClick={leave}
    >
      <X size={16} />
    </DialogPrimitive.Close>
  );
}

export function DialogContent({
  className,
  children,
  showClose = true,
  guard = true,
  carried = false,
  ...props
}: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  showClose?: boolean;
  /** Off for a dialog that asks in its own words, or whose text is only a search. */
  guard?: boolean;
  /** Unsaved values brought over from a different form. */
  carried?: boolean;
}) {
  const typed = useTyped(guard, { carried });
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="ui-dialog-overlay" />
      <DialogPrimitive.Content
        className={cx("ui-dialog-content", className)}
        {...typed.content}
        {...props}
      >
        {children}
        <WindowClose leave={typed.leave} shown={showClose} />
        {typed.question}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cx("ui-dialog-header", className)} {...props} />;
}

export function DialogTitle({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cx("ui-dialog-title", className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cx("ui-dialog-description", className)}
      {...props}
    />
  );
}

export function DialogBody({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return <div className={cx("ui-dialog-body", className)} {...props} />;
}

export function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cx("ui-dialog-footer", className)} {...props} />;
}
