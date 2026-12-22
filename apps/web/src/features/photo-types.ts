"use client";
import { useSyncExternalStore } from "react";

/** A photo as iPhones save it, which Windows and many carriers can't open. */
export const isHeicName = (name: string) => /\.hei[cf]$/i.test(name);
/** iPhones and iPads. An iPad calls itself a Mac, but no Mac has a touch screen. */
export const isAppleMobile = (device: { userAgent: string; maxTouchPoints: number }) =>
  /iPhone|iPad|iPod/.test(device.userAgent) ||
  (/Macintosh/.test(device.userAgent) && device.maxTouchPoints > 1);

/**
 * What a file picker offers, HEIC photos included. An iPhone turns its photos into JPEGs
 * by itself, which everyone can open, as long as the page doesn't ask for HEIC.
 */
export function useFileTypes(types: string) {
  const apple = useSyncExternalStore(
    () => () => {},
    () => isAppleMobile(navigator),
    () => true,
  );
  return apple ? types : `${types},.heic,.heif`;
}
export const DOCUMENT_TYPES = ".pdf,.png,.jpg,.jpeg,.txt,.csv,.eml,.docx,.xlsx";
