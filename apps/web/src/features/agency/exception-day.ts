"use client";
import { useEffect, useState } from "react";
import { today } from "./model";

// Re-evaluate the agency calendar for a desk left open across midnight.
export function useAgencyDay(zone?: string) {
  const [day, change] = useState(() => today(zone));
  useEffect(() => {
    const read = () => change(today(zone));
    read();
    const timer = window.setInterval(read, 60000);
    document.addEventListener("visibilitychange", read);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [zone]);
  return day;
}
