import { PortalApp } from "@/features/portal/portal-app";
import { headers } from "next/headers";
export const metadata = { title: "Client portal · OpenAMS" };
export default async function PortalPage() {
  const phonePreview = (await headers()).get("x-openams-phone-preview") === "1";
  return <PortalApp phonePreview={phonePreview} />;
}
