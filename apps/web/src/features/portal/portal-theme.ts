"use client";
import { createContext } from "react";
import type { PortalBrand } from "@openams/contracts";
/** "workspace" is the agency's own color scheme, used by the staff pages inside OpenAMS. */
export const PortalAccent = createContext<PortalBrand["accent"] | "workspace">(
  "saffron",
);
