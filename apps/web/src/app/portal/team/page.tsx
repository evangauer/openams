import { PortalApp } from "@/features/portal/portal-app";
import { portalHosted } from "@/lib/server/portal-context";
import { firebaseAuthMode } from "@/lib/server/ams-context";
import { notFound } from "next/navigation";
export const metadata = { title: "Client service · OpenAMS" };
export default function PortalTeamPage() {
  if (firebaseAuthMode() && !portalHosted()) notFound();
  return <PortalApp team hosted={Boolean(portalHosted())} />;
}
