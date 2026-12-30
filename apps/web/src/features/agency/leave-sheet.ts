import { useLayoutEffect, type RefObject } from "react";
import type { Answers } from "@/components/ui/question";

/** Set while a page has unsaved work: asks about it, and goes on once it may be lost. */
export type LeaveSheet = RefObject<((go: () => void) => void) | null>;

/** Goes on, once nothing on the page is unsaved or they said to discard it. */
export function leaveThen(leaveSheet: LeaveSheet, go: () => void) {
  if (leaveSheet.current) leaveSheet.current(go);
  else go();
}

/** Leaving the page and closing the tab would lose this work just as closing its window does. */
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
    leaveSheet.current = (go) => {
      if (locked) return;
      ask({
        discard: () => {
          leaveSheet.current = before;
          leaveThen(leaveSheet, go);
        },
      });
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
