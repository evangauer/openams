import { useCallback, useEffect, useRef, type FormEvent } from "react";
import { afterDiscard } from "./back";
import { useQuestion, type Answers } from "./question";

type Field = {
  value: string;
  isConnected: boolean;
  matches: (selector: string) => boolean;
};
type Leaving = { preventDefault: () => void };
type Input = Pick<
  HTMLInputElement,
  "type" | "value" | "defaultValue" | "getAttribute"
>;
const TEXT = ["text", "textarea", "number", "email", "tel", "url"];
/** A field someone types in, not one they choose or search with. */
const isText = (field: Input) =>
  TEXT.includes(field.type) && field.getAttribute("role") !== "combobox";

/** Whether a form has text in it that it didn't open with. */
export const typedIn = ({ elements }: { elements: ArrayLike<unknown> }) =>
  (Array.from(elements) as Input[]).some(
    (field) => isText(field) && field.value !== field.defaultValue,
  );

/** Whether typed text would be lost. A field that is gone, locked or back as it was has none. */
export const unsavedText = (before: Map<Field, string>) =>
  [...before].some(
    ([field, value]) =>
      field.isConnected && !field.matches(":disabled") && field.value !== value,
  );

/** The dialogs that are open, and how each asks about its typed text. */
export const openDialogs = new Set<{
  /** What was typed is on its way, and only the answer says whether it arrived. */
  busy?: boolean;
  unsaved: () => boolean;
  ask: (answers: Answers) => void;
}>();
/** Whether a dialog has typed text in it that has not arrived anywhere. */
export const typing = () =>
  [...openDialogs].some(({ busy, unsaved }) => busy || unsaved());
/**
 * For the client's portal, where the browser's Back changes the page and closes the dialog
 * on it. Typed text holds the change until they say whether it can go.
 */
export function leavePage(go: () => void, stay: () => void) {
  const dialogs = [...openDialogs];
  if (dialogs.some(({ busy }) => busy)) return stay();
  const dialog = dialogs.find(({ unsaved }) => unsaved());
  if (dialog) dialog.ask({ discard: go, keep: stay });
  else go();
}

/**
 * Keeps typed text from being lost to a slip. While some is unsaved, a click outside
 * leaves the dialog open, and Escape and the close button ask first.
 */
export function useTyped(
  on: boolean,
  {
    busy = false,
    carried = false,
  }: {
    busy?: boolean;
    /** It opened with text someone typed in the dialog before it. */
    carried?: boolean;
  } = {},
) {
  const before = useRef(new Map<HTMLInputElement, string>());
  const { ask, question } = useQuestion("Discard what you typed?");
  const unsaved = useCallback(
    () => on && (carried || unsavedText(before.current)),
    [on, carried],
  );
  useEffect(() => {
    const dialog = { busy, unsaved, ask };
    openDialogs.add(dialog);
    // Reloading, closing the tab and leaving the site are the browser's to ask about.
    const warn = (event: BeforeUnloadEvent) => {
      if (busy || unsaved()) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      openDialogs.delete(dialog);
      window.removeEventListener("beforeunload", warn);
    };
  }, [busy, unsaved, ask]);
  const leave = (event: Leaving) => {
    if (busy) return event.preventDefault();
    if (!unsaved()) return;
    event.preventDefault();
    ask({ discard: afterDiscard() });
  };
  return {
    leave,
    question,
    content: {
      onInput: (event: FormEvent) => {
        const field = event.target as HTMLInputElement;
        if (isText(field) && !before.current.has(field))
          before.current.set(field, field.defaultValue);
      },
      onEscapeKeyDown: leave,
      onPointerDownOutside: (event: Leaving) => {
        if (busy || unsaved()) event.preventDefault();
      },
    },
  };
}
