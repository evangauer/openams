import { PortalApp } from "@/features/portal/portal-app";
import { headers } from "next/headers";
import { firebaseAuthMode } from "@/lib/server/ams-context";
import { portalHosted } from "@/lib/server/portal-context";
import { notFound } from "next/navigation";
export const metadata = { title: "Client portal · OpenAMS" };
export default async function PortalPage() {
  if (firebaseAuthMode() && !portalHosted()) notFound();
  const phonePreview = (await headers()).get("x-openams-phone-preview") === "1";
  return <PortalApp phonePreview={phonePreview} hosted={firebaseAuthMode()} />;
}
