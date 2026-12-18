import type { Metadata } from "next";
import { PortalApp } from "@/features/portal/portal-app";
import { firebaseAuthMode } from "@/lib/server/ams-context";
import {
  localPortalBrand,
  portalHosted,
  portalSourceUrl,
} from "@/lib/server/portal-context";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  const brand = await localPortalBrand();
  return brand
    ? {
        title: brand.name,
        description: `Your insurance account with ${brand.name}.`,
        ...(brand.logo ? { icons: { icon: brand.logo } } : {}),
      }
    : { title: "Client portal" };
}
export default async function PortalPage() {
  if (firebaseAuthMode() && !portalHosted()) notFound();
  const brand = await localPortalBrand();
  return (
    <PortalApp
      hosted={firebaseAuthMode()}
      brand={brand ?? undefined}
      sourceUrl={brand ? portalSourceUrl() : undefined}
    />
  );
}
