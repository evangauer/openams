"use client";
import { createContext } from "react";
import type { PortalBrand } from "@openams/contracts";
export const PortalAccent = createContext<PortalBrand["accent"]>("saffron");
