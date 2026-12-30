import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useId, useRef, useState } from "react";

/** What follows each answer, besides closing the dialog or staying in it. */
export type Answers = { discard?: () => void; keep?: () => void };

/**
 * Asks inside a dialog before closing it loses something. The browser's own question can't
 * be relied on: once someone has gone back within the page, Safari on a phone no longer
 * shows it and answers no by itself.
 */
export function useQuestion(
  words: string,
  /** For a dialog that asks before each of its own ways to close. */
  close?: () => void,
) {
  const id = useId();
  const element = useRef<HTMLDialogElement>(null);
  const [asked, ask] = useState<Answers | null>(null);
  const open = Boolean(asked);
  useEffect(() => {
    if (!open) return;
    element.current?.showModal();
    // Heard here first, Escape answers the question and not the dialog around it.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      element.current?.close();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open]);
  return {
    ask,
    question: asked && (
      <dialog
        ref={element}
        className="ui-question"
        role="alertdialog"
        aria-labelledby={id}
        onKeyDown={(event) => event.stopPropagation()}
        onClose={() => {
          ask(null);
          asked.keep?.();
        }}
      >
        <p id={id}>{words}</p>
        <div>
          <button type="button" onClick={() => element.current?.close()}>
            Keep editing
          </button>
          <Dialog.Close
            onClick={(event) => {
              ask(null);
              if (close) {
                event.preventDefault();
                close();
              }
              asked.discard?.();
            }}
          >
            Discard
          </Dialog.Close>
        </div>
      </dialog>
    ),
  };
}
