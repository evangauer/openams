import { ROBOTS_HEADER, ROBOTS_TXT } from "@/lib/robots";

export function GET() {
  return new Response(ROBOTS_TXT, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "X-Robots-Tag": ROBOTS_HEADER,
    },
  });
}
