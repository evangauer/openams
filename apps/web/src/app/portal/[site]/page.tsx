import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { PortalApp } from "@/features/portal/portal-app";
import { portalBrand, portalSourceUrl } from "@/lib/server/portal-context";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ site: string }> };
async function load({ params }: Props) {
  const { site } = await params;
  return portalBrand(site, (await headers()).get("host"));
}
export async function generateMetadata(props: Props): Promise<Metadata> {
  const brand = await load(props);
  if (!brand)
    return {
      title: "Portal unavailable",
      robots: { index: false, follow: false },
    };
  const icon = `/portal/${brand.site}/icon`;
  return {
    title: brand.name,
    description: `Your insurance account with ${brand.name}.`,
    applicationName: brand.shortName,
    robots: { index: false, follow: false },
    manifest: `/portal/${brand.site}/manifest.webmanifest`,
    icons: { icon, apple: icon },
    appleWebApp: {
      capable: true,
      title: brand.shortName,
      statusBarStyle: "default",
    },
  };
}
export default async function AgencyPortalPage(props: Props) {
  const brand = await load(props);
  if (!brand) notFound();
  return <PortalApp hosted brand={brand} sourceUrl={portalSourceUrl()} />;
}
