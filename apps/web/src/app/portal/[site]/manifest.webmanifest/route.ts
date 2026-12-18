import { portalBrand } from "@/lib/server/portal-context";
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  context: { params: Promise<{ site: string }> },
) {
  const { site } = await context.params;
  const brand = await portalBrand(site, request.headers.get("host"));
  if (!brand) return new Response(null, { status: 404 });
  return Response.json(
    {
      id: `/portal/${site}`,
      name: brand.name,
      short_name: brand.shortName,
      start_url: `/portal/${site}`,
      scope: `/portal/${site}`,
      display: "standalone",
      background_color: "#f3f1ec",
      theme_color: "#f3f1ec",
      icons: [
        {
          src: `/portal/${site}/icon`,
          sizes: "512x512",
          type: "image/png",
          purpose: "any",
        },
      ],
    },
    {
      headers: {
        "Content-Type": "application/manifest+json",
        "Cache-Control": "no-store",
      },
    },
  );
}
