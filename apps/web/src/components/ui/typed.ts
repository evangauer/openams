import { useRef, type FormEvent } from "react";

type Field = {
  value: string;
  isConnected: boolean;
  matches: (selector: string) => boolean;
};
type Leaving = { preventDefault: () => void };
const TEXT = ["text", "textarea", "number", "email", "tel", "url"];

/** Whether typed text would be lost. A field that is gone, locked or back as it was has none. */
export const unsavedText = (before: Map<Field, string>) =>
  [...before].some(
    ([field, value]) =>
      field.isConnected && !field.matches(":disabled") && field.value !== value,
  );

/**
 * Keeps typed text from being lost to a slip. While some is unsaved, a click outside
 * leaves the dialog open, and Escape and the close button ask first.
 */
export function useTyped(on: boolean) {
  const before = useRef(new Map<HTMLInputElement, string>());
  const unsaved = () => on && unsavedText(before.current);
  const ask = (event: Leaving) => {
    if (unsaved() && !window.confirm("Discard what you typed?"))
      event.preventDefault();
  };
  return {
    ask,
    content: {
      onInput: (event: FormEvent) => {
        const field = event.target as HTMLInputElement;
        if (
          TEXT.includes(field.type) &&
          field.getAttribute("role") !== "combobox" &&
          !before.current.has(field)
        )
          before.current.set(field, field.defaultValue);
      },
      onEscapeKeyDown: ask,
      onPointerDownOutside: (event: Leaving) => {
        if (unsaved()) event.preventDefault();
      },
    },
  };
}
