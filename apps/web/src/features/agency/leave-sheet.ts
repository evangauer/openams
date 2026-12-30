import { useLayoutEffect, type RefObject } from "react";
import type { Answers } from "@/components/ui/question";

/** Asked before the page changes, which closes the window open on it. */
export type LeaveSheet = RefObject<(() => boolean) | null>;

/** The browser's Back and closing the tab would lose a window's work just as closing it does. */
export function useLeaveSheet(
  leaveSheet: LeaveSheet,
  unsaved: boolean,
  /** While it saves, which nothing may interrupt. */
  locked: boolean,
  ask: (answers: Answers) => void,
) {
  useLayoutEffect(() => {
    if (!unsaved && !locked) return;
    const before = leaveSheet.current;
    leaveSheet.current = () => {
      if (!locked) ask({});
      return false;
    };
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      leaveSheet.current = before;
      window.removeEventListener("beforeunload", warn);
    };
  }, [leaveSheet, unsaved, locked, ask]);
}
