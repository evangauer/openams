import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useId, useRef, useState } from "react";
import { afterDiscard } from "./back";

/** What follows each answer, besides closing the dialog or staying in it. */
export type Answers = { discard?: () => void; keep?: () => void };

/**
 * Asks before something is lost. The browser's own question can't be relied on: once
 * someone has gone back within the page, Safari on a phone no longer shows it and answers
 * no by itself.
 */
export function useQuestion(
  words: string,
  /** For a page, or a dialog that asks before each of its own ways to close. */
  close?: () => void,
  { keep = "Keep editing", discard = "Discard" } = {},
) {
  const id = useId();
  const element = useRef<HTMLDialogElement>(null);
  const [asked, ask] = useState<Answers | null>(null);
  const open = Boolean(asked);
  const go = () => {
    ask(null);
    close?.();
    asked?.discard?.();
  };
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
            {keep}
          </button>
          {close ? (
            <button type="button" onClick={go}>
              {discard}
            </button>
          ) : (
            <Dialog.Close onClick={go}>{discard}</Dialog.Close>
          )}
        </div>
      </dialog>
    ),
  };
}

/**
 * For a window or a page that knows what was changed in it. `leave` goes on at once when
 * nothing would be lost, and asks first when something would.
 */
export function useUnsaved(
  words: string,
  unsaved: boolean,
  /** While it saves, which nothing may interrupt. */
  locked = false,
  labels?: { keep: string; discard: string },
) {
  const { ask, question } = useQuestion(words, () => {}, labels);
  const leave = (then: () => void) => {
    if (locked) return;
    if (unsaved) ask({ discard: afterDiscard(then) });
    else then();
  };
  return { ask, leave, question };
}
