import { NextResponse } from "next/server";
import { connectedAppSettings } from "@/lib/server/connected-apps";

export const dynamic = "force-dynamic";

export async function GET() {
  const settings = await connectedAppSettings();
  if (!settings) return new Response(null, { status: 404 });
  return NextResponse.json({ keys: [settings.signer.jwk] }, { headers: { "Cache-Control": "public, max-age=60" } });
}
