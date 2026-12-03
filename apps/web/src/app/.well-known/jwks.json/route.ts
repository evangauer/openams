import { NextResponse } from "next/server";
import { connectedAppSettings } from "@/lib/server/connected-apps";

export function GET() {
  const settings = connectedAppSettings();
  if (!settings) return new Response(null, { status: 404 });
  return NextResponse.json({ keys: [settings.signer.jwk] }, { headers: { "Cache-Control": "public, max-age=60" } });
}
