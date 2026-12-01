import { ImageResponse } from "next/og";
import { portalBrand } from "@/lib/server/portal-context";
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  context: { params: Promise<{ site: string }> },
) {
  const { site } = await context.params;
  const brand = await portalBrand(site, request.headers.get("host"));
  if (!brand) return new Response(null, { status: 404 });
  const color = {
    saffron: "#f7cc2e",
    ocean: "#b8daf6",
    forest: "#c2e0ca",
    plum: "#dec5e7",
  }[brand.accent];
  return new ImageResponse(
    <div
      style={{
        display: "flex",
        width: "100%",
        height: "100%",
        alignItems: "center",
        justifyContent: "center",
        background: color,
        color: "#16181d",
        fontSize: 170,
        fontWeight: 700,
      }}
    >
      {brand.logo ? (
        <img
          src={brand.logo}
          width={360}
          height={360}
          style={{ objectFit: "contain" }}
        />
      ) : (
        brand.shortName
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => part[0])
          .join("")
      )}
    </div>,
    { width: 512, height: 512, headers: { "Cache-Control": "no-store" } },
  );
}
