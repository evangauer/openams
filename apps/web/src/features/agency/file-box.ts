import type { MouseEvent } from "react";

/**
 * Empties a file box while a file is chosen. A browser says nothing when the same file is
 * chosen again, so one that was corrected would stay as it was read before. Choosing none
 * leaves the file there was.
 */
export function chooseAgain({ currentTarget: box }: MouseEvent<HTMLInputElement>) {
  const kept = new DataTransfer();
  for (const file of box.files ?? []) kept.items.add(file);
  box.value = "";
  box.oncancel = () => {
    box.files = kept.files;
  };
}
